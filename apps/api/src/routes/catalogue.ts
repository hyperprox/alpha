// =============================================================================
//  HyperProx — service catalogue routes
//
//  Two halves. The catalogue itself, and the node logins without which none of
//  it can run — kept together because the first is useless without the second,
//  and separating them is how a feature ends up with a button that always
//  fails.
// =============================================================================

import { sendFailure } from '../lib/failure'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { pickMediaServer, serversFromSettings } from '../lib/arr/media-server'
import { CATALOGUE, CATEGORY_LABELS, findRecipe } from '../lib/catalogue'
import { standardRoutes } from './catalogue-standard'
import {
  getInstallJob, readAdminCredential, previewInstall, applyPreview, removeFailedInstall, getPreview, cleanupCandidates, runningInstalls,
  wizardView, identityView, placementFor, spreadNodes, nextIdOf, checkIdentity, readVmidRule, saveVmidRule, WizardRefusal, finishSeerr, seerrWaiting,
  transcodeHardware, homeAssistantUsb, readNamingSettings, saveNamingSettings, detectFromView, proposeFor, readLiveAddresses, notePartial,
  type InstallJob, type WizardDeps, type WizardInput,
} from '../lib/catalogue-installer'
import { parseCidr } from '../lib/wizard-placement'
import { currentContext } from '../lib/auth'
import { ownerOf } from './ai'
import { nodeCredential, nodeCredentialId, execOnNode } from '../lib/node-exec'
import { saveCredential, removeCredential } from '../lib/ssh-broker'
import { getProviderCredentials } from '../lib/credentials'
import { getSettings } from '../lib/plugin-host'
import { pickerFacts } from '../lib/arr/catalogue'
import { ProxmoxClient } from '../lib/proxmox-client'
import { DetectionCache, type DetectResult, type FingerprintList } from '../lib/catalogue-detect'
import { sharedCandidateCache } from './site-metrics'
import { sharedServiceScan, mergeDetection } from '../lib/service-scan'
import { hasRole, type Role } from '../lib/roles'
import { knownNas, listExports } from '../lib/pbs/nas-list'
import { pbsSetupNodeRunner } from '../lib/pbs/setup-deps'
import { pbsService } from '../lib/pbs'
import { qnapService } from '../lib/qnap'
import { RECIPE_ID as PBS_RECIPE_ID } from '../lib/pbs/catalogue'
import { requestsCache } from '../lib/plugin-requests'

function pve(): ProxmoxClient {
  return new ProxmoxClient(
    process.env.PROXMOX_HOST!,
    Number(process.env.PROXMOX_PORT ?? 8006),
    `${process.env.PROXMOX_USER}!${process.env.PROXMOX_TOKEN_ID}`,
    process.env.PROXMOX_TOKEN_SECRET!,
  )
}

/** Node name to address. Names are not reliably resolvable from a container. */
async function nodeAddresses(): Promise<Record<string, string>> {
  const rows = await pve().fetchNode<any[]>('/cluster/status').catch(() => [])
  const out: Record<string, string> = {}
  for (const r of rows ?? []) if (r?.type === 'node' && r.name && r.ip) out[r.name] = r.ip
  return out
}

/** Is the thing this recipe provides already configured? */
async function alreadySatisfied(recipeId: string): Promise<string | null> {
  // A backup server the PBS plug-in already reads (it keeps its servers as instances, not settings).
  if (recipeId === PBS_RECIPE_ID) return (await pbsService().instances.views().catch(() => []))[0]?.url || null
  const r = findRecipe(recipeId)
  if (!r?.satisfies) return null
  const { kind, id, setting } = r.satisfies
  if (kind === 'credential') {
    const cat = r.category === 'ai' ? 'ai' : 'proxy'
    const v = (await getProviderCredentials(cat, id).catch(() => null))?.[setting]
    return v || null
  }
  const v = (await getSettings(id).catch(() => ({} as Record<string, string>)))[setting]
  return v || null
}

/** What the install routes reach outside themselves for; tests pass fakes. */
export interface CatalogueRouteDeps {
  /** Who is asking, named exactly as the wizard names a plan's owner. */
  whoami(req: FastifyRequest): string
  job(id: string): InstallJob | undefined
  /** Stand-ins for what the wizard reaches (Proxmox, node logins, ping, the rule store). */
  wizard: Partial<WizardDeps>
  /** Where each catalogue app is already running (lib/catalogue-detect.ts), cached five minutes. */
  detected(refresh: boolean): Promise<DetectResult>
}

/**
 * The fingerprints the catalogue asks for, in an order where a generic page (Homepage's "/") comes after the
 * apps with an API of their own. Website recipes are not listed here: they live in the Websites section, whose
 * "Add an existing site" finds running WordPress and static sites by looking inside the container.
 */
export function catalogueFingerprints(): FingerprintList {
  const generic = new Set(['homepage'])
  const list = CATALOGUE.filter(r => r.category !== 'web' && r.detect?.length).map(r => [r.id, r.detect!] as [string, NonNullable<typeof r.detect>])
  return [...list.filter(([id]) => !generic.has(id)), ...list.filter(([id]) => generic.has(id))]
}

let detection: DetectionCache | null = null
/** The same "already here" answer, for the Homepage plug-in's inventory. */
export const catalogueDetected = (refresh: boolean) => realDetected(refresh)
/**
 * "Already here": the proxy-host fingerprints, merged with the shared service scan the Plug-ins page's Scan and
 * the setup wizard use (lib/service-scan.ts), so the three cannot disagree about what runs.
 */
const realDetected = async (refresh: boolean) => {
  const [fp, scan] = await Promise.all([
    (detection ??= new DetectionCache(r => sharedCandidateCache().get(r), undefined, undefined, catalogueFingerprints(), {})).result(refresh),
    sharedServiceScan().result(refresh),
  ])
  return mergeDetection(fp, scan)
}

/** The catalogue's own list: every recipe except websites, which have their own section (/sites). */
export const isCatalogueListed = (r: { category: string }) => r.category !== 'web'

export function buildCatalogueRoutes(overrides: Partial<CatalogueRouteDeps> = {}): FastifyPluginAsync {
  const deps: CatalogueRouteDeps = {
    whoami: () => ownerOf(currentContext()),
    job: getInstallJob,
    wizard: {},
    detected: realDetected,
    ...overrides,
  }
  return async (fastify) => {

  // The Catalogue standard: the seven points for an installed app, and "Set this up" for each missing one.
  await fastify.register(standardRoutes(deps.detected), { prefix: '/standard' })

  // GET / — what can be installed, and what is already here
  fastify.get('/', async (_req, reply) => {
    const [addrs, nodes] = await Promise.all([
      nodeAddresses(),
      pve().getNodes().catch(() => [] as any[]),
    ])

    const online = ((nodes as any[] | null) ?? []).filter(n => n?.status === 'online')
    const logins = await Promise.all(online.map(async (n: any) => ({
      node: n.node,
      address: addrs[n.node] ?? null,
      hasLogin: Boolean(await nodeCredential(n.node).catch(() => null)),
    })))

    const view = (r: typeof CATALOGUE[number]) => alreadySatisfied(r.id).then(installedAt => ({
      id: r.id, name: r.name, summary: r.summary, category: r.category, categoryLabel: CATEGORY_LABELS[r.category],
      port: r.port, needsDocker: r.needsDocker, defaults: r.defaults, minimum: r.minimum,
      needsGpu: Boolean(r.needsGpu), firstRunKind: r.firstRun.kind, healthPath: r.healthPath,
      firstLogin: r.firstLogin ?? null, notes: r.notes ?? [],
      satisfies: r.satisfies ?? null,
      options: r.options ?? [],
      stack: r.stack ?? null,
      sizes: r.sizes ?? null,
      pointNetwork: Boolean(r.pointNetwork),
      ssoApp: r.ssoApp ?? null,
      // The words people search for, and whether the wizard offers a public name; a virtual machine says so.
      keywords: r.keywords ?? [],
      publishable: Boolean(r.publishable),
      vm: r.install.kind === 'vm',
      // A recipe whose integration already has an address is not offered as a
      // fix for a problem the user does not have.
      installedAt,
      detectable: Boolean(r.detect?.length),
      builtIn: r.builtIn ?? null,
      info: r.info ?? null,
    }))
    const [recipes, websites] = await Promise.all([
      Promise.all(CATALOGUE.filter(isCatalogueListed).map(view)),
      // The website recipes, for the Websites section's New website wizard (not listed in the catalogue).
      Promise.all(CATALOGUE.filter(r => !isCatalogueListed(r)).map(view)),
    ])

    return reply.send({
      success: true,
      data: {
        recipes,
        websites,
        nodes: logins,
        // Everything here runs through pct exec, so this is the gate.
        canInstall: logins.some(l => l.hasLogin),
      },
    })
  })

  // GET /detected — where each catalogue app is already running (admin: it names guests and addresses)
  // What people have asked for (open plugin-request issues on GitHub), cached; the Catalogue shows the votes.
  fastify.get('/plugin-requests', async () => ({ success: true, data: await requestsCache.get() }))

  fastify.get<{ Querystring: { refresh?: string } }>('/detected', async (req, reply) => {
    const role = (req.session?.role ?? 'viewer') as Role
    if (!hasRole(role, 'admin')) return reply.status(403).send({ ok: false, code: 'forbidden', error: 'This needs the admin role', required: 'admin' })
    try {
      const r = await deps.detected(req.query.refresh === '1')
      return reply.send({ success: true, data: r })
    } catch (e: any) {
      return sendFailure(req, reply, e, 'Could not look for running apps.', { status: 502 })
    }
  })

  // There is no one-call install route. Every install goes through the wizard: preview, then apply.

  // ── The install wizard ───────────────────────────────────────────────────

  const num = (x: unknown): number | undefined => {
    const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN
    return Number.isFinite(n) ? n : undefined
  }
  const refusal = (reply: any, e: unknown) => {
    if (e instanceof WizardRefusal) {
      const status = { 'not-found': 404, expired: 410, used: 409, changed: 409 }[e.code]
      return reply.status(status).send({ success: false, code: e.code, error: e.message, problems: e.problems })
    }
    return reply.status(500).send({ success: false, error: (e as Error).message })
  }

  // GET /wizard/pbs/nas — the NAS HyperProx knows, for a backup server's datastore (admin, like every wizard route).
  // With ?node=&host=, that NAS's NFS exports as the node sees them (showmount, read-only).
  fastify.get<{ Querystring: { node?: string; host?: string } }>('/wizard/pbs/nas', async (req, reply) => {
    // Reading a NAS's exports runs a command on a node: a person only, never an API token (like the probes).
    if ((req as any).apiToken) return reply.status(403).send({ success: false, code: 'token_forbidden', error: 'API tokens cannot look at NAS exports.' })
    try {
      if (req.query.host) {
        // Asked from the node given, or the first online node with a saved login; the preview asks again from the
        // node the container goes on.
        let node = req.query.node
        if (node && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node)) return reply.status(400).send({ success: false, error: 'Not a node name.' })
        if (!node) {
          for (const n of ((await pve().getNodes().catch(() => [])) as any[]).filter(x => x?.status === 'online')) {
            if (await nodeCredential(n.node).catch(() => null)) { node = n.node; break }
          }
        }
        if (!node) return reply.status(409).send({ success: false, error: 'No online node has a saved login to ask the NAS from.' })
        return reply.send({ success: true, data: { node, ...(await listExports(node, req.query.host, deps.wizard.nodeRun ?? pbsSetupNodeRunner)) } })
      }
      const list = await knownNas({
        qnap: async () => (await qnapService().instances.views()).map(v => ({ name: v.name, url: v.url })),
        storages: async () => (await pve().fetchStrict<any[]>('/storage')) ?? [],
      })
      return reply.send({ success: true, data: list })
    } catch (e: any) {
      return sendFailure(req, reply, e, 'Could not list the NAS.', { status: 502 })
    }
  })

  // GET /wizard/placement — every node with its room, and where this recipe would go best
  fastify.get<{ Querystring: { recipeId?: string; cores?: string; memoryMb?: string; diskGb?: string; storage?: string } }>(
    '/wizard/placement', async (req, reply) => {
      const recipe = findRecipe(String(req.query.recipeId ?? ''))
      if (!recipe) return reply.status(404).send({ success: false, error: 'No such recipe' })
      const need = {
        cores: num(req.query.cores) ?? recipe.defaults.cores,
        memoryMb: num(req.query.memoryMb) ?? recipe.defaults.memoryMb,
        diskGb: num(req.query.diskGb) ?? recipe.defaults.diskGb,
        storage: req.query.storage || undefined,
      }
      try {
        const { view, deps: d } = await wizardView(deps.wizard)
        const rule = await d.readRule()
        const placed = placementFor(recipe, { ...need, avoidNodes: await spreadNodes(recipe, view) }, view)
        const saved = await d.readNaming()
        const detection = detectFromView(view)
        return reply.send({ success: true, data: {
          need, ...placed, partial: view.partial, rule,
          nextVmid: nextIdOf(view),
          naming: { settings: saved, detection: { verdict: detection.verdict, matching: detection.matching, considered: detection.considered, total: detection.total } },
        } })
      } catch (e) { return refusal(reply, e) }
    })

  // POST /wizard/identity — the ID to suggest, the ID rule both ways, and whether a static address is free
  // Called as the person types, so it reuses one cluster read for ~10 s per person, and pings only when
  // the person presses "Check address" (ping: true).
  fastify.post<{ Body: { node?: string; bridge?: string; vmid?: number; ip?: string; gateway?: string; ping?: boolean } }>(
    '/wizard/identity', async (req, reply) => {
      const b = req.body ?? {}
      if (!b.node) return reply.status(400).send({ success: false, error: 'node is required' })
      try {
        const staticIp = Boolean(b.ip && b.ip !== 'dhcp' && parseCidr(b.ip))
        const { view, live, deps: d } = await identityView(deps.whoami(req), staticIp, deps.wizard)
        const rule = await d.readRule()
        const vmid = num(b.vmid)
        const data = await checkIdentity({ node: b.node, bridge: b.bridge, vmid, ip: b.ip, gateway: b.gateway }, view, rule, live,
          b.ping === true ? d.ping : undefined)
        return reply.send({ success: true, data })
      } catch (e) { return refusal(reply, e) }
    })

  // POST /wizard/propose — the ID and address to offer on a node: from the naming settings, the numbering the
  // guests already follow, or the node's own subnet; DHCP only when nothing can be picked, and then with a warning.
  // Candidates are pinged (and ARP looked at) from the node, so this is a button press, not an as-you-type call.
  fastify.post<{ Body: { node?: string } }>('/wizard/propose', async (req, reply) => {
    const node = String(req.body?.node ?? '')
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node)) return reply.status(400).send({ success: false, error: 'node is required' })
    try {
      const { view, deps: d } = await wizardView(deps.wizard)
      if (!view.nodes.some(n => n.node === node)) return reply.status(404).send({ success: false, error: `${node} is not a node in this cluster.` })
      const live = await readLiveAddresses(d.client, view.guests)
      notePartial(view, live)
      const data = await proposeFor(node, view, live, await d.readNaming(), d.ping)
      return reply.send({ success: true, data })
    } catch (e) { return refusal(reply, e) }
  })

  // GET/PUT /wizard/naming — Settings → Naming & addresses. Saving is confirmed on the page (roles.ts).
  fastify.get('/wizard/naming', async (_req, reply) => {
    // A saved row that no longer passes its checks is shown as a problem, so it can be fixed by saving again.
    try { return reply.send({ success: true, data: { settings: await readNamingSettings(deps.wizard) } }) }
    catch (e: any) { return reply.send({ success: true, data: { settings: null, problem: String(e?.message ?? 'The naming settings could not be read.') } }) }
  })
  fastify.put<{ Body: { settings?: unknown } }>('/wizard/naming', async (req, reply) => {
    try {
      const r = await saveNamingSettings(req.body?.settings, deps.whoami(req), deps.wizard)
      if (!r.settings) return reply.status(400).send({ success: false, error: 'The settings cannot be saved as they are.', problems: r.errors })
      return reply.send({ success: true, data: { settings: r.settings } })
    } catch (e) { return refusal(reply, e) }
  })
  // POST /wizard/naming/detect — fill the settings from the guests the cluster has, with how many already follow it.
  fastify.post('/wizard/naming/detect', async (_req, reply) => {
    try {
      const { view } = await wizardView(deps.wizard)
      const d = detectFromView(view)
      return reply.send({ success: true, data: { ...d, nodes: view.nodes.map(n => ({ node: n.node, address: n.address ?? null, bridges: n.bridges })) } })
    } catch (e) { return refusal(reply, e) }
  })

  // GET/PUT /wizard/settings — the container ID rule
  fastify.get('/wizard/settings', async (_req, reply) => {
    try { return reply.send({ success: true, data: { vmidRule: await readVmidRule(deps.wizard) } }) }
    catch (e) { return refusal(reply, e) }
  })
  fastify.put<{ Body: { vmidRule?: unknown } }>('/wizard/settings', async (req, reply) => {
    try { return reply.send({ success: true, data: { vmidRule: await saveVmidRule(req.body?.vmidRule, deps.wizard) } }) }
    catch (e: any) { return reply.status(400).send({ success: false, error: e.message }) }
  })

  // POST /wizard/preview — check the whole plan against the cluster and hold it server-side
  fastify.post<{ Body: Partial<WizardInput> }>('/wizard/preview', async (req, reply) => {
    const owner = deps.whoami(req)
    if (!owner) return reply.status(401).send({ success: false, error: 'Sign in to install.' })
    const b: any = req.body ?? {}
    const input: WizardInput = {
      recipeId: String(b.recipeId ?? ''), node: String(b.node ?? ''), vmid: num(b.vmid) as number,
      hostname: String(b.hostname ?? '').trim().toLowerCase(),
      cores: num(b.cores) as number, memoryMb: num(b.memoryMb) as number, swapMb: num(b.swapMb) ?? 0, diskGb: num(b.diskGb) as number,
      storage: String(b.storage ?? ''), bridge: String(b.bridge ?? ''), ip: String(b.ip ?? 'dhcp').trim() || 'dhcp',
      ...(b.gateway ? { gateway: String(b.gateway).trim() } : {}), ...(b.dns ? { dns: String(b.dns).trim() } : {}),
      ...(b.vlan !== undefined && b.vlan !== null && b.vlan !== '' ? { vlan: Number(b.vlan) } : {}),
      // What the person typed to go against the naming settings (DHCP, or an address outside the range).
      ...(typeof b.namingConfirm === 'string' && b.namingConfirm.trim() ? { namingConfirm: b.namingConfirm.trim().slice(0, 64) } : {}),
      // The unknowns the person ticked for, as keys; anything else is dropped.
      ...(Array.isArray(b.addressAck) ? { addressAck: [...new Set((b.addressAck as unknown[])
        .filter((k): k is string => typeof k === 'string' && /^(live:\d{1,9}|cluster-status)$/.test(k)))].slice(0, 500) } : {}),
      // Checked against the recipe's own options in the preview; keys it does not have are dropped there.
      ...(b.options && typeof b.options === 'object' && !Array.isArray(b.options) ? { options: b.options } : {}),
      // A website's public name: zone, name and proxy, checked into the exact DNS record and proxy host by the preview.
      ...(b.publish && typeof b.publish === 'object' && !Array.isArray(b.publish)
        ? { publish: { zone: String(b.publish.zone ?? ''), name: String(b.publish.name ?? ''), instanceId: String(b.publish.instanceId ?? '') } } : {}),
      // An Arr Stack's VPN login (straight to the vault, never kept in the plan) and its public names.
      ...(b.arrVpn && typeof b.arrVpn === 'object' && !Array.isArray(b.arrVpn) ? { arrVpn: b.arrVpn } : {}),
      ...(b.arrNames && typeof b.arrNames === 'object' && !Array.isArray(b.arrNames) && b.arrNames.names && typeof b.arrNames.names === 'object'
        ? { arrNames: { zone: String(b.arrNames.zone ?? ''), instanceId: String(b.arrNames.instanceId ?? ''),
            names: Object.fromEntries(Object.entries(b.arrNames.names as Record<string, unknown>).filter(([k, v]) => /^[a-z]{3,16}$/.test(k) && typeof v === 'string').slice(0, 12)) as Record<string, string> } } : {}),
      // HAProxy's optional step, as the plug-in's button sends it; its guests and name are checked by the preview.
      ...(b.balance && typeof b.balance === 'object' && !Array.isArray(b.balance) ? { balance: b.balance } : {}),
      // Ghost's SMTP password: straight to the vault by the preview, never kept in the plan.
      ...(typeof b.ghostSmtpPassword === 'string' && b.ghostSmtpPassword ? { ghostSmtpPassword: b.ghostSmtpPassword } : {}),
      // The Catalogue standard's switches (backup, monitoring, update policy, plug-in); only booleans are read.
      ...(b.standard && typeof b.standard === 'object' && !Array.isArray(b.standard) ? { standard: b.standard } : {}),
    }
    if (!findRecipe(input.recipeId)) return reply.status(404).send({ success: false, error: 'No such recipe' })
    try {
      const r = await previewInstall(input, owner, deps.wizard)
      if (!r.preview) return reply.status(422).send({ success: false, error: 'The plan cannot be used as it is.', problems: r.errors, warnings: r.warnings, unknowns: r.unknowns ?? [] })
      const p = r.preview
      return reply.send({ success: true, data: { previewId: p.id, plan: p.plan, checks: p.checks, warnings: p.warnings, expiresAt: p.expiresAt, standard: r.standard ?? [] } })
    } catch (e) { return refusal(reply, e) }
  })

  // GET /wizard/preview/:id — the held plan, for a review screen that was reloaded
  fastify.get<{ Params: { id: string } }>('/wizard/preview/:id', async (req, reply) => {
    const p = await getPreview(req.params.id, deps.whoami(req))
    if (!p) return reply.status(404).send({ success: false, error: 'No such preview' })
    return reply.send({ success: true, data: { previewId: p.id, plan: p.plan, checks: p.checks, warnings: p.warnings, expiresAt: p.expiresAt, used: p.used } })
  })

  // POST /wizard/apply — create and install exactly what a preview holds. The id is the only input.
  fastify.post<{ Body: { previewId?: string } }>('/wizard/apply', async (req, reply) => {
    const owner = deps.whoami(req)
    if (!owner) return reply.status(401).send({ success: false, error: 'Sign in to install.' })
    const id = req.body?.previewId
    if (!id || typeof id !== 'string') return reply.status(400).send({ success: false, error: 'previewId is required' })
    const extra = Object.keys(req.body ?? {}).filter(k => k !== 'previewId')
    if (extra.length) return reply.status(400).send({ success: false, error: `Apply takes only previewId, not ${extra.join(', ')}.` })
    try {
      const job = await applyPreview(id, owner, deps.wizard)
      return reply.send({ success: true, data: { jobId: job.jobId, steps: job.steps } })
    } catch (e) { return refusal(reply, e) }
  })

  // GET /wizard/arr — what the Arr Stack's picker shows: its apps, VPN providers, whether a Plex server is known for
  // Seerr, whether the Arr Stack plug-in already reads a stack, and the NFS storages the cluster already mounts.
  fastify.get('/wizard/arr', async (_req, reply) => {
    const [plex, jelly, arr, storages] = await Promise.all([
      getSettings('plex').catch(() => ({} as Record<string, string>)),
      getSettings('jellyfin').catch(() => ({} as Record<string, string>)),
      getSettings('arrstack').catch(() => ({} as Record<string, string>)),
      pve().fetchStrict<any[]>('/storage').catch(() => [] as any[]),
    ])
    const nas = (storages ?? []).filter((x: any) => x?.type === 'nfs' && typeof x.server === 'string' && typeof x.export === 'string')
      .map((x: any) => ({ storage: String(x.storage), server: String(x.server), export: String(x.export) }))
    const known = serversFromSettings(plex, jelly)
    return reply.send({ success: true, data: {
      ...pickerFacts(),
      // The server Seerr would sign in with if the owner chooses nothing (Plex first), and which ones HyperProx knows.
      mediaServer: (() => { const m = pickMediaServer('', known.plex, known.jellyfin); return m ? { kind: m.kind, url: m.url } : null })(),
      mediaServers: { plex: Boolean(known.plex), jellyfin: Boolean(known.jellyfin), jellyfinLogin: Boolean(known.jellyfin?.user) },
      pluginConfigured: Boolean(arr.sonarr_url),
      nas,
    } })
  })

  // GET /wizard/transcode — what the Unmanic and Tdarr pickers show: the NAS exports the cluster already mounts, and
  // the Unmanic a worker would join (the plug-in's first address, when it has one).
  fastify.get('/wizard/transcode', async (_req, reply) => {
    const [unmanic, storages] = await Promise.all([
      getSettings('unmanic').catch(() => ({} as Record<string, string>)),
      pve().fetchStrict<any[]>('/storage').catch(() => [] as any[]),
    ])
    const nas = (storages ?? []).filter((x: any) => x?.type === 'nfs' && typeof x.server === 'string' && typeof x.export === 'string')
      .map((x: any) => ({ storage: String(x.storage), server: String(x.server), export: String(x.export) }))
    return reply.send({ success: true, data: { nas, unmanicUrl: unmanic.url || null } })
  })

  // GET /wizard/homeassistant/usb?node= — the USB devices plugged into that node (read-only), for passing a stick in.
  fastify.get<{ Querystring: { node?: string } }>('/wizard/homeassistant/usb', async (req, reply) => {
    if ((req as any).apiToken) return reply.status(403).send({ success: false, code: 'token_forbidden', error: 'API tokens cannot look at a node\'s USB devices.' })
    const node = String(req.query.node ?? '')
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node)) return reply.status(400).send({ success: false, error: 'node is required' })
    try { return reply.send({ success: true, data: await homeAssistantUsb(node, deps.wizard) }) }
    catch (e: any) { return sendFailure(req, reply, e, 'Could not look at that node.', { status: 502 }) }
  })

  // GET /wizard/transcode/hardware?node= — what that node can give a transcoder, from a read-only look at it
  fastify.get<{ Querystring: { node?: string } }>('/wizard/transcode/hardware', async (req, reply) => {
    const node = String(req.query?.node ?? '')
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(node)) return reply.status(400).send({ success: false, error: 'A node name is required.' })
    const nodes = await pve().getNodes().catch(() => [] as any[])
    if (!((nodes as any[]) ?? []).some((n: any) => n?.node === node)) return reply.status(404).send({ success: false, error: 'No such node.' })
    try { return reply.send({ success: true, data: await transcodeHardware(node, deps.wizard) }) }
    catch (e: any) { return sendFailure(req, reply, e, 'Could not look at the node.', { status: 502 }) }
  })

  // GET /wizard/arr/seerr — the caller's Arr Stacks whose Seerr waits for a Plex server
  fastify.get('/wizard/arr/seerr', async (req, reply) => {
    const jobs = seerrWaiting(deps.whoami(req)).map(j => ({ jobId: j.jobId, vmid: j.vmid, node: j.node, ip: j.ip, startedAt: j.startedAt }))
    return reply.send({ success: true, data: { jobs } })
  })

  // POST /wizard/jobs/:jobId/finish-seerr — start that Seerr and connect it now (admin, in-page confirmation)
  fastify.post<{ Params: { jobId: string } }>('/wizard/jobs/:jobId/finish-seerr', async (req, reply) => {
    try {
      const detail = await finishSeerr(req.params.jobId, deps.whoami(req), deps.wizard)
      return reply.send({ success: true, data: { detail } })
    } catch (e) { return refusal(reply, e) }
  })

  // GET /wizard/jobs — the caller's failed or interrupted installs that left a container to clean up
  fastify.get('/wizard/jobs', async (req, reply) => {
    const jobs = cleanupCandidates(deps.whoami(req)).map(j => ({
      jobId: j.jobId, recipeId: j.recipeId, status: j.status, vmid: j.vmid, node: j.node, error: j.error, startedAt: j.startedAt,
    }))
    return reply.send({ success: true, data: { jobs } })
  })

  // GET /wizard/running — the caller's installs that are running now (read again after a reload, so a started install is never lost from view)
  fastify.get('/wizard/running', async (req, reply) => {
    const jobs = runningInstalls(deps.whoami(req)).map(j => ({
      jobId: j.jobId, recipeId: j.recipeId, startedAt: j.startedAt, vmid: j.vmid, node: j.node,
      steps: j.steps.map(s => ({ id: s.id, label: s.label, status: s.status })),
    }))
    return reply.send({ success: true, data: { jobs } })
  })

  // POST /wizard/jobs/:jobId/cleanup — remove the container a failed install made, and only that
  fastify.post<{ Params: { jobId: string } }>('/wizard/jobs/:jobId/cleanup', async (req, reply) => {
    try {
      const detail = await removeFailedInstall(req.params.jobId, deps.whoami(req), deps.wizard)
      return reply.send({ success: true, data: { detail } })
    } catch (e) { return refusal(reply, e) }
  })

  // GET /jobs/:jobId — progress, including the live install log
  fastify.get<{ Params: { jobId: string } }>('/jobs/:jobId', async (req, reply) => {
    // Another user's job reads as no job at all, as the wizard's do.
    const job = deps.job(req.params.jobId)
    const who = deps.whoami(req)
    if (!job || !who || job.owner !== who) return reply.status(404).send({ success: false, error: 'No such install job' })
    // The generated admin login is read from the vault, only while the job is fresh and the vault
    // is unlocked. The job itself holds a reference, never the value.
    const { adminCredential: _ref, owner: _owner, ...rest } = job
    const admin = await readAdminCredential(job)
    return reply.send({ success: true, data: { ...rest, ...(admin ? { adminCredential: { ...admin, savedInVault: true } } : {}) } })
  })

  // ── Node logins ──────────────────────────────────────────────────────────

  /**
   * PUT /nodes/:node — store an SSH login for a node, after proving it works.
   *
   * Tested before it is saved, deliberately. A credential that is stored and
   * only discovered to be wrong twenty minutes into an install is worse than no
   * credential at all, because by then a container exists and the failure looks
   * like the recipe's fault.
   */
  fastify.put<{
    Params: { node: string }
    Body:   { username: string; password?: string; privateKey?: string; passphrase?: string }
  }>('/nodes/:node', async (req, reply) => {
    const { node } = req.params
    const { username, password, privateKey, passphrase } = req.body ?? {}
    if (!username) return reply.status(400).send({ success: false, error: 'username is required' })
    if (!password && !privateKey) {
      return reply.status(400).send({ success: false, error: 'a password or a private key is required' })
    }

    const addr = (await nodeAddresses())[node]
    if (!addr) return reply.status(404).send({ success: false, error: `No address found for node ${node}` })

    // Nodes are always reached on 22; the field exists for guests on odd ports.
    const cred = { username, password, privateKey, passphrase, port: 22 }
    try {
      // pveversion is read-only and exists on every Proxmox host, so a success
      // proves both that the login works and that this is actually a node.
      const probe = await execOnNode({ host: addr, cred, command: 'pveversion', timeoutMs: 20_000 })
      if (probe.code !== 0) {
        return reply.status(400).send({
          success: false,
          error: `Signed in, but pveversion exited ${probe.code}. Is ${node} a Proxmox host?`,
        })
      }
      await saveCredential(`node-${node}`, cred)
      return reply.send({ success: true, data: { node, version: probe.output.trim().split('\n')[0] } })
    } catch (e: any) {
      return sendFailure(req, reply, e, 'Could not reach the node with that login.', { status: 502 })
    }
  })

  fastify.delete<{ Params: { node: string } }>('/nodes/:node', async (req, reply) => {
    await removeCredential(`node-${req.params.node}`)
    return reply.send({ success: true })
  })

  /** POST /nodes/:node/test — re-prove a stored login without changing it. */
  fastify.post<{ Params: { node: string } }>('/nodes/:node/test', async (req, reply) => {
    const { node } = req.params
    const cred = await nodeCredential(node).catch(() => null)
    if (!cred) return reply.status(404).send({ success: false, error: `No login stored for ${node}` })
    const addr = (await nodeAddresses())[node]
    if (!addr) return reply.status(404).send({ success: false, error: `No address found for ${node}` })
    try {
      const probe = await execOnNode({ host: addr, cred, command: 'pveversion', timeoutMs: 20_000 })
      return reply.send({
        success: probe.code === 0,
        data: { node, code: probe.code, output: probe.output.trim().split('\n')[0] },
      })
    } catch (e: any) {
      return sendFailure(req, reply, e, 'Could not reach the node with that login.', { status: 502 })
    }
  })
  }
}

export const catalogueRoutes: FastifyPluginAsync = buildCatalogueRoutes()

export { nodeCredentialId }
