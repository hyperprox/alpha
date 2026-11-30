// =============================================================================
//  HyperProx — the Catalogue standard: the live wiring
//
//  What check.ts and fix.ts ask for, answered by the real vault, Proxmox, the update policy file, the Prometheus rule
//  file and the plug-ins' auto-connect pass. Kept apart so the rules are tested against fakes.
// =============================================================================

import path from 'node:path'
import type { CatalogueRecipe } from '../catalogue'
import { getProviderCredentials, setCredentials } from '../credentials'
import { isUnlocked } from '../vault/state'
import { homePve } from '../pve-env'
import { auditOrThrow } from '../audit'
import { getSettings } from '../plugin-host'
import { listSites, planPublish, runPublish, realPublishDeps, type PublishLedger } from '../sites'
import { guestPolicy, loadPolicy, policyPath } from '../updates/policy'
import { editorView, editPolicy } from '../updates/policy-edit'
import { autoConnect } from '../auto-connect'
import { machineId } from '../guest-id'
import { wizardStore } from '../catalogue-store'
import { execOnNode, nodeCredential } from '../node-exec'
import type { FixDeps } from './fix'
import type { GuestRef } from './check'
import { ensureRules, readChecks } from './monitor'
import { vaultProviderOf } from './points'
import type { DetectResult } from '../catalogue-detect'

const hostOf = (u: string) => { try { return new URL(u).hostname } catch { return '' } }

async function prometheusReload(): Promise<void> {
  try {
    const { prometheusBase } = await import('../service-health')
    await fetch(`${prometheusBase()}/-/reload`, { method: 'POST', signal: AbortSignal.timeout(10_000) })
  } catch { /* Prometheus is not running here: the file is in place for when it is */ }
}

/** The shell script that adds a public name to Nextcloud's trusted domains, once, inside its container (read back by listing them). */
export function trustDomainScript(vmid: number, domain: string): string {
  if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain)) throw new Error('That is not a domain name.')
  // The domain is checked above to hold only letters, digits, dots and dashes, so it is safe inside these quotes.
  const occ = (args: string) => `pct exec ${vmid} -- bash -c 'cd /opt/app && docker compose exec -T -u www-data nextcloud php occ ${args}'`
  return [
    'set -e',
    `have=$(${occ('config:system:get trusted_domains')} || true)`,
    `if ! printf '%s\\n' "$have" | grep -qxF '${domain}'; then n=$(printf '%s\\n' "$have" | grep -c . || true); ${occ(`config:system:set trusted_domains $n --value=${domain}`).replace('$n', `'"$n"'`)}; fi`,
    `${occ('config:system:get trusted_domains')} | grep -qxF '${domain}' && echo '@@trusted'`,
  ].join('\n')
}

async function trustNextcloudDomain(g: GuestRef, domain: string): Promise<void> {
  const cred = await nodeCredential(g.node).catch(() => null)
  if (!cred) throw new Error(`No node login is stored for ${g.node}, so Nextcloud's trusted domains could not be set.`)
  const status = await homePve().fetchStrict<any[]>('/cluster/status')
  const host = (status ?? []).find(r => r.type === 'node' && r.name === g.node)?.ip
  if (!host) throw new Error(`No address was found for node ${g.node}.`)
  const r = await execOnNode({ host, cred, command: 'bash -s', input: trustDomainScript(g.vmid, domain), timeoutMs: 120_000 })
  if (!/@@trusted/.test(r.output)) throw new Error(`Nextcloud did not list ${domain} as trusted afterwards.`)
}

export function realStandardDeps(by: string, detected: (refresh: boolean) => Promise<DetectResult>): FixDeps {
  const pve = homePve()
  return {
    by, pve,
    async address(g, recipe) {
      try {
        const r = (await detected(false)).apps[recipe.id] ?? []
        const here = r.find(x => x.guest && Number(x.guest.vmid) === g.vmid && (x.publicUrl || x.domains.length))
        return here ? { domains: here.domains, url: here.publicUrl } : null
      } catch { return undefined }
    },
    async vault(recipe, g) {
      if (!isUnlocked()) return null
      const own = await getProviderCredentials('apps', vaultProviderOf(recipe.id, g.vmid)).catch(() => ({} as Record<string, string>))
      if (Object.keys(own ?? {}).length) return true
      // A proxy whose login the Proxy page holds (the recipe fills in that credential).
      if (recipe.satisfies?.kind === 'credential') {
        const held = await getProviderCredentials(recipe.category === 'ai' ? 'ai' : 'proxy', recipe.satisfies.id).catch(() => ({} as Record<string, string>))
        if (Object.keys(held ?? {}).some(k => k !== recipe.satisfies!.setting)) return true
      }
      // A job that handed its login to another page (the Proxy page's HAProxy instance, a plug-in's own settings) says so.
      const jobs = await wizardStore().list('job').catch(() => [])
      const j = jobs.map(r => r.data as any).find(x => x?.recipeId === recipe.id && Number(x?.vmid) === g.vmid && x?.status === 'completed')
      return Boolean(j && (j.adminCredential || j.vaultItem || j.connected))
    },
    async monitored(vmid) {
      if ((await readChecks()).some(c => c.vmid === vmid)) return true
      // A website made by the Websites wizard has its own checks and alerts (Metrics tab).
      return (await listSites().catch(() => [])).some(s => Number(s.vmid) === vmid)
    },
    policy(g, recipe) {
      const load = loadPolicy(policyPath())
      if (!load.loaded) return { state: load.missing ? 'missing' : 'unreadable', detail: load.error ?? 'The update policy could not be read.', canFix: false }
      const gp = guestPolicy(load.policy, g.vmid)
      if (gp.excluded) return { state: 'missing', detail: 'The update policy excludes this guest. Remove the exclusion in Updates, Policy, if that was not on purpose.', canFix: false }
      if (!gp.apt && gp.docker === 'none') return { state: 'missing', detail: 'The policy covers the guest but updates neither its packages nor its containers.', canFix: true }
      if (recipe.needsDocker && gp.docker === 'none') return { state: 'missing', detail: 'Its packages are updated, but the policy does not update its Docker containers.', canFix: true }
      return { state: 'ok', canFix: false, detail: `Under the update policy (packages${gp.docker !== 'none' ? `, containers ${gp.docker}` : ''}).` }
    },
    async pluginConnected(pluginId, g) {
      try {
        const st = await autoConnect().state()
        const mid = machineId(g)
        if (Object.keys(st.connected).some(k => k.startsWith(`${pluginId}/`) && (k.endsWith(`/${mid}`) || (g.ip && k.includes(g.ip))))) return true
        const set = await getSettings(pluginId).catch(() => ({} as Record<string, string>))
        if (g.ip && Object.values(set).some(v => typeof v === 'string' && hostOf(v) === g.ip)) return true
        // A job that connected it by itself says so.
        const jobs = await wizardStore().list('job').catch(() => [])
        return jobs.map(r => r.data as any).some(x => Number(x?.vmid) === g.vmid && x?.connected?.plugin === pluginId)
      } catch { return null }
    },
    audit: (a, r, d) => auditOrThrow(a, r, d),
    async saveLogin(recipe, g, login) {
      if (!isUnlocked()) throw new Error('The vault is locked. Sign in to unlock it and try again.')
      await setCredentials('apps', vaultProviderOf(recipe.id, g.vmid), { admin_user: login.user, admin_password: login.password })
    },
    async policyFix(g, recipe, who) {
      const v = editorView()
      const r = await editPolicy({
        op: { kind: 'guest', vmid: g.vmid, include: true, note: `Catalogue: ${recipe.name}`, ...(recipe.needsDocker ? { docker: 'manual' as const } : {}),
          ...(recipe.install.kind === 'compose' ? { composeDirs: [recipe.install.dir] } : {}) },
        etag: v.etag, by: who,
      })
      return `${r.summary} (the policy file's previous version is kept as ${path.basename(r.backup)}).`
    },
    async connectPlugins() { await autoConnect().run('person') },
    ensureRules: () => ensureRules(prometheusReload),
    async publish(g, recipe, input, who) {
      if (!g.ip) throw new Error('It has no address to point the proxy host at.')
      const deps = realPublishDeps()
      const p = await planPublish(input, deps)
      if (!p.plan) throw new Error(p.errors.join(' ') || 'That name cannot be used.')
      const ledger: PublishLedger = {}
      const save = async () => { await wizardStore().put({ id: `standard:${g.vmid}`, kind: 'setting', owner: 'system', data: { published: structuredClone(ledger), domain: p.plan!.domain, by: who }, expiresAt: null }) }
      const steps: Record<string, { detail?: string; status: string }> = {}
      try {
        const url = await runPublish(p.plan, recipe, g.ip, who, ledger, { step: id => (steps[id] ??= { status: 'running' }), save: () => { void save() } }, deps)
        await save()
        // Nextcloud answers only names it trusts: the new name is added to its trusted domains, then read back.
        if (recipe.id === 'nextcloud') await trustNextcloudDomain(g, p.plan.domain)
        return `https://${p.plan.domain} now reaches it (${url}).${recipe.id === 'nextcloud' ? ' It is listed in Nextcloud\'s trusted domains.' : ''}`
      } catch (e: any) {
        await save().catch(() => {})
        throw new Error(`${e.message} What was made is recorded: ${Object.keys(ledger).join(', ') || 'nothing'}.`)
      }
    },
  }
}

export type { GuestRef, CatalogueRecipe }
