// =============================================================================
//  HyperProx — Updates: apps from plug-in providers
//
//  The third kind of update, next to apt and docker: apps installed some other
//  way, found and updated by plug-in app-update providers (lib/plugin-host.ts).
//
//  This file is the seam between the two. It builds the context a provider is
//  handed for one guest — commands go through the Updates executor, so a
//  provider runs in exactly the guest the planner chose and every test can use
//  the fake cluster — turns what providers report into inventory rows, and runs
//  the two step kinds:
//
//    app-config  a provider's config fix, approved separately by its own id
//    app         baseline → apply (stop, install, start) → verify
//
//  A failed step is never undone behind anyone's back: it fails with the
//  provider's rollback text and the snapshot taken before it, the job pauses,
//  and rolling back is a person's explicit choice.
// =============================================================================

import {
  type AppContext, type AppHttpResult, type AppInstall, type AppUpdateProvider, type AppWsProbe, type RegisteredAppProvider,
  appUpdateProviders, getSettings, pluginOptions,
} from '../plugin-host'
import { PLUGINS } from '../../plugins'
import { fetchJson, httpGet, wsProbe } from '../app-updates/net'
import { getProviderCredentials } from '../credentials'
import { NPMClient } from '../npm-client'
import type { UpdatesApp } from './types'
import type { GuestRef, LineSink, UpdatesExecutor } from './executor'
import { type Policy, appMode } from './policy'
import { compareVersions, isVersion } from '../app-updates/versions'
import { tail } from './commands'
import { annotateNotes, majorOf } from '../app-updates/changelog'

export interface AppProxyHost { domains: string[]; forwardHost: string; forwardPort: number; ssl: boolean; enabled: boolean }

/** Everything app updates need from outside the guest. Production binds it below; tests bind fakes. */
export interface AppEnv {
  providers: RegisteredAppProvider[]
  fetchJson(url: string, body?: unknown): Promise<any>
  http(url: string, opts?: { headers?: Record<string, string>; timeoutMs?: number; insecureTLS?: boolean }): Promise<AppHttpResult>
  wsProbe(url: string, opts?: { origin?: string; timeoutMs?: number; insecureTLS?: boolean }): Promise<AppWsProbe>
  /** A plug-in's non-secret settings. */
  options(pluginId: string): Promise<Record<string, string>>
  proxyHosts(): Promise<AppProxyHost[]>
}

// --- Approval ids ---------------------------------------------------------------------
//
// What a person approves names the exact thing: this install, in this guest, to this version;
// or this exact config change. If any of it differs when the run is planned, the approval
// does not match and nothing is planned.

export const updateApprovalId = (vmid: number, provider: string, key: string, version: string) => `app:${vmid}:${provider}:${key}@${version}`
export const fixApprovalId = (vmid: number, provider: string, key: string, fixId: string) => `fix:${vmid}:${provider}:${key}:${fixId}`

export const APPROVAL_ID = /^(?:nosnap:\d{1,9}|app:\d{1,9}:[a-z0-9-]{1,41}:[a-f0-9]{6,64}@[0-9A-Za-z.+-]{1,64}|fix:\d{1,9}:[a-z0-9-]{1,41}:[a-f0-9]{6,64}:[a-f0-9]{6,64})$/

// --- The context a provider gets ------------------------------------------------------------

const ADDRESSES_SCRIPT = 'hostname -I 2>/dev/null; hostname -f 2>/dev/null; hostname 2>/dev/null; true'

export function appContext(env: AppEnv, exec: UpdatesExecutor, guest: GuestRef, options: Record<string, string>, log: LineSink): AppContext {
  let addresses: Promise<Set<string>> | null = null
  const ctx: AppContext = {
    guest: { vmid: guest.vmid, name: guest.name, node: guest.node, type: guest.type },
    run: (script, opts) => exec.guestExec(guest, script, undefined, opts?.timeoutMs ?? 120_000),
    option: key => options[key] || undefined,
    fetchJson: (url, body) => env.fetchJson(url, body),
    http: (url, opts) => env.http(url, opts),
    wsProbe: (url, opts) => env.wsProbe(url, opts),
    async proxiedUrls(ports) {
      addresses ??= ctx.run(ADDRESSES_SCRIPT, { timeoutMs: 30_000 }).then(r => new Set(
        [...r.output.split(/\s+/), guest.name].map(s => s.trim().toLowerCase()).filter(Boolean)))
      const mine = await addresses
      const urls: string[] = []
      for (const h of await env.proxyHosts()) {
        if (!h.enabled || !mine.has(h.forwardHost.toLowerCase())) continue
        if (ports?.length && !ports.includes(h.forwardPort)) continue
        for (const d of h.domains) if (/^[a-z0-9.-]+$/i.test(d) && !d.startsWith('*')) urls.push(`${h.ssl ? 'https' : 'http'}://${d.toLowerCase()}/`)
      }
      return [...new Set(urls)]
    },
    log,
    now: () => exec.now(),
    sleep: ms => exec.sleep(ms),
  }
  return ctx
}

async function contextFor(env: AppEnv, exec: UpdatesExecutor, guest: GuestRef, reg: RegisteredAppProvider, log: LineSink): Promise<AppContext> {
  const options = await env.options(reg.pluginId).catch(() => ({} as Record<string, string>))
  return appContext(env, exec, guest, options, log)
}

// --- Inventory --------------------------------------------------------------------------

export interface GuestAppsResult { apps: UpdatesApp[]; errors: string[] }

/** How a read of one guest's apps goes: which apps, how long each may take, how many at once, and what to tell as it goes. */
export interface ReadGuestOpts {
  /** Only these apps (`provider:key`); the others are not read at all. */
  only?: string[]
  /** One app's read (latest version, release notes, pre-flight) gives up after this long and names the app. */
  appTimeoutMs?: number
  /** Apps of one guest read at the same time. */
  concurrency?: number
  /** Called when the apps found are counted (`done` 0) and each time one finishes. */
  onProgress?: (p: ReadProgress) => void
}
export interface ReadProgress { total: number; done: number; name: string | null; slow: string[] }

export const APP_READ_MS = 20_000
const deadline = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let t: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took longer than ${Math.round(ms / 1000)} seconds`)), ms) })]).finally(() => clearTimeout(t))
}

/** Read-only: every app every provider finds in this guest, with its latest version and pre-flight. The apps are read at the same time, each with its own time limit. */
export async function readGuestApps(env: AppEnv, exec: UpdatesExecutor, policy: Policy, guest: GuestRef, snapshotCapable: boolean, opts: ReadGuestOpts = {}): Promise<GuestAppsResult> {
  const errors: string[] = []
  const ms = opts.appTimeoutMs ?? APP_READ_MS
  const found: Array<{ p: AppUpdateProvider; install: AppInstall; ctx: AppContext }> = []
  for (const reg of env.providers) {
    const p = reg.provider
    const ctx = await contextFor(env, exec, guest, reg, () => {})
    let installs: AppInstall[]
    try { installs = await p.detect(ctx) }
    catch (e: any) { errors.push(`${p.name}: ${e.message}`); continue }
    for (const install of installs) if (!opts.only || opts.only.includes(`${p.id}:${install.key}`)) found.push({ p, install, ctx })
  }
  const prog: ReadProgress = { total: found.length, done: 0, name: null, slow: [] }
  opts.onProgress?.({ ...prog, slow: [] })
  const rows: UpdatesApp[] = new Array(found.length)
  let next = 0
  const worker = async () => {
    while (next < found.length) {
      const i = next++
      const { p, install, ctx } = found[i]
      prog.name = install.name
      rows[i] = await readOneApp(p, install, ctx, guest, policy, snapshotCapable, ms)
      if (rows[i].error?.includes('took longer than')) prog.slow.push(install.name)
      prog.done++
      opts.onProgress?.({ ...prog, slow: [...prog.slow] })
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, found.length)) }, worker))
  return { apps: rows, errors }
}

async function readOneApp(p: AppUpdateProvider, install: AppInstall, ctx: AppContext, guest: GuestRef, policy: Policy, snapshotCapable: boolean, ms: number): Promise<UpdatesApp> {
  const mode = appMode(policy, p.id)
  const row: UpdatesApp = {
    provider: p.id, name: install.name, key: install.key, installed: install.installed, latest: null,
    location: install.location, runAs: install.runAs, service: install.service, running: install.running, how: install.how,
    mode, isSecurity: false, notes: [], issues: [],
    rollback: p.rollback(install, snapshotCapable ? 'hp-upd-* (taken just before the update)' : null),
    approvalId: null,
    ...(p.restore ? { autoRestore: true } : {}),
  }
  // The version kept from the last update, so the app can offer "Roll back to <it>". A read that fails is no rollback offered.
  if (p.previous) row.previous = await deadline(p.previous(install, ctx), Math.min(ms, 10_000), `Reading what was kept of ${install.name}`).catch(() => null)
  let target: string | null = null
  try {
    const rel = await deadline(p.latest(install, ctx), ms, `Reading the newest ${install.name} version`)
    row.latest = rel.latest
    row.notes = annotateNotes(rel.notes.slice(0, 15))
    if (rel.notesUrl) row.notesUrl = rel.notesUrl
    row.isSecurity = rel.isSecurity
    if (rel.securityNote) row.securityNote = rel.securityNote
    if (rel.latest && isVersion(rel.latest) && isVersion(install.installed) && compareVersions(rel.latest, install.installed) > 0) target = rel.latest
  } catch (e: any) { row.error = `latest version could not be read: ${e.message}` }
  try {
    row.issues = (await deadline(p.preflight(install, target, ctx), ms, `Checking ${install.name} in ${guest.name || guest.vmid}`)).map(i => ({
      message: i.message, blocking: i.blocking, ...(i.busy ? { busy: true } : {}), ...(i.idleOnly ? { idleOnly: true } : {}),
      ...(i.fix ? { fix: { ...i.fix, id: fixApprovalId(guest.vmid, p.id, install.key, i.fix.id) } } : {}),
    }))
  } catch (e: any) { row.issues = [{ message: `pre-flight could not run: ${e.message}`, blocking: true }] }
  // A new major version is where the breaking changes are: say so even when no note's wording does.
  if (target && isVersion(install.installed) && majorOf(target) > majorOf(install.installed)) {
    row.issues.push({ message: `${target} is a new major version (${install.installed} is ${majorOf(install.installed)}.x). Read the notes for breaking changes before updating.`, blocking: false })
  }
  if (target && !row.notes.length) row.notesMissing = true
  if (target && mode !== 'off') row.approvalId = updateApprovalId(guest.vmid, p.id, install.key, target)
  return row
}

// --- Step details ----------------------------------------------------------------------------
//
// `app`:        "<provider> <version> <key> — words"
// `app-config`: "<provider> <fixId> <key> — words"
// The first three words are what the runner reads; the rest is for people.

export function appStepDetail(provider: string, version: string, key: string, words: string): string {
  return `${provider} ${version} ${key} — ${words}`
}

export function parseAppDetail(detail: string | null | undefined): { provider: string; arg: string; key: string } | null {
  const m = /^([a-z0-9][a-z0-9-]{0,40}) (\S{1,64}) ([a-f0-9]{6,64})(?: |$)/.exec(detail ?? '')
  return m ? { provider: m[1], arg: m[2], key: m[3] } : null
}

// --- Running a step -----------------------------------------------------------------------------

export type AppOutcome = { status: 'ok'; output?: string } | { status: 'failed'; reason: string; output?: string }

function withRollback(p: AppUpdateProvider, install: AppInstall, snapshot: string | null, message: string): string {
  return `${message}. Nothing was rolled back. ${p.rollback(install, snapshot)}`
}

/**
 * One `app` or `app-config` step. Safe to run twice: an install already at the planned version
 * is verified, not reinstalled, and a fix that is already in place reports so.
 */
export async function runAppStep(
  env: AppEnv, exec: UpdatesExecutor, guest: GuestRef, action: 'app' | 'app-config', detail: string | null,
  snapshot: string | null, log: LineSink,
): Promise<AppOutcome> {
  const d = parseAppDetail(detail)
  if (!d) return { status: 'failed', reason: `unreadable app step "${detail}"` }
  const reg = env.providers.find(r => r.provider.id === d.provider)
  if (!reg) return { status: 'failed', reason: `no plug-in provides app updates for "${d.provider}" any more` }
  const p = reg.provider
  const out: string[] = []
  const say: LineSink = line => { out.push(line); log(line) }
  const ctx = await contextFor(env, exec, guest, reg, say)

  const install = (await p.detect(ctx)).find(i => i.key === d.key)
  if (!install) return { status: 'failed', reason: `${p.name} is no longer found in ${guest.vmid} where it was planned` }
  say(`${p.name} ${install.installed} at ${install.location}`)

  if (action === 'app-config') {
    if (!p.applyFix) return { status: 'failed', reason: `${p.name} offers no config fixes` }
    const baseline = await p.baseline?.(install, ctx)
    const fixed = await p.applyFix(install, d.arg, ctx)
    say(fixed.message)
    if (!fixed.ok) return { status: 'failed', reason: withRollback(p, install, snapshot, `config change failed: ${fixed.message}`), output: tail(fixed.output ?? '') }
    // Read it again: the service restarted with the new config, and the facts verify uses changed.
    const now = (await p.detect(ctx)).find(i => i.key === d.key) ?? install
    const v = await p.verify(now, now.installed, ctx, baseline)
    say(v.message)
    if (!v.ok) return { status: 'failed', reason: withRollback(p, install, snapshot, `config changed, then the check failed: ${v.message}`), output: tail([out.join('\n'), v.output ?? ''].join('\n')) }
    return { status: 'ok', output: tail([out.join('\n'), v.output ?? ''].filter(Boolean).join('\n')) }
  }

  const version = d.arg
  if (!isVersion(version) || !isVersion(install.installed)) return { status: 'failed', reason: `not a version: ${isVersion(version) ? install.installed : version}` }
  const cmp = compareVersions(install.installed, version)
  if (cmp > 0) return { status: 'failed', reason: `${p.name} is already at ${install.installed}, newer than the planned ${version}; refusing to downgrade` }
  if (cmp === 0) {
    // A resumed step whose install finished: check it, do not install again.
    const v = await p.verify(install, version, ctx, null)
    say(v.message)
    return v.ok ? { status: 'ok', output: tail([out.join('\n'), v.output ?? ''].join('\n')) }
      : { status: 'failed', reason: withRollback(p, install, snapshot, `already at ${version}, but the check failed: ${v.message}`), output: tail(v.output ?? '') }
  }

  const blocking = (await p.preflight(install, version, ctx)).filter(i => i.blocking)
  if (blocking.length) {
    return { status: 'failed', reason: `pre-flight stopped it before anything changed: ${blocking.map(i => i.message + (i.fix ? ' (a config fix is offered on the Updates page)' : '')).join('; ')}` }
  }

  const baseline = await p.baseline?.(install, ctx)
  say(`updating ${p.name} ${install.installed} → ${version}`)
  const applied = await p.apply(install, version, ctx)
  say(applied.message)
  if (!applied.ok && applied.restored) return { status: 'failed', reason: applied.message, output: tail([out.join('\n'), applied.output ?? ''].join('\n')) }
  if (!applied.ok) return { status: 'failed', reason: withRollback(p, install, snapshot, `update failed: ${applied.message}`), output: tail([out.join('\n'), applied.output ?? ''].join('\n')) }

  const now = (await p.detect(ctx)).find(i => i.key === d.key) ?? install
  const v = await p.verify(now, version, ctx, baseline)
  say(v.message)
  if (!v.ok && p.restore) {
    // The check failed: HyperProx puts the old version back itself, proves it healthy, and says so.
    say(`The check failed (${v.message}). Putting ${install.installed} back.`)
    const back = await p.restore(now, ctx).catch((e: any) => ({ ok: false, message: String(e?.message ?? e), output: '' }))
    say(back.message)
    const all = tail([out.join('\n'), v.output ?? '', back.output ?? ''].filter(Boolean).join('\n'))
    if (back.ok) return { status: 'failed', reason: `${p.name} ${version} did not pass the check (${v.message}). HyperProx put ${install.installed} back and checked it: ${p.name} is back to how it was, on ${install.installed}.`, output: all }
    return { status: 'failed', reason: withRollback(p, install, snapshot, `updated to ${version}, but the check failed: ${v.message}. HyperProx tried to put ${install.installed} back and could not: ${back.message}`), output: all }
  }
  if (!v.ok) return { status: 'failed', reason: withRollback(p, install, snapshot, `updated to ${version}, but the check failed: ${v.message}`), output: tail([out.join('\n'), v.output ?? ''].join('\n')) }
  return { status: 'ok', output: tail([out.join('\n'), v.output ?? ''].filter(Boolean).join('\n')) }
}

/** A person asked to put an app back on the version HyperProx kept. The same restore the failed check does by itself. */
export async function restoreApp(env: AppEnv, exec: UpdatesExecutor, guest: GuestRef, provider: string, key: string, log: LineSink): Promise<{ ok: boolean; message: string; output?: string; version?: string }> {
  const reg = env.providers.find(r => r.provider.id === provider)
  if (!reg || !reg.provider.restore) return { ok: false, message: 'that app cannot be rolled back by HyperProx' }
  const p = reg.provider
  const restore = p.restore!.bind(p)
  const out: string[] = []
  const ctx = await contextFor(env, exec, guest, reg, line => { out.push(line); log(line) })
  const install = (await p.detect(ctx)).find(i => i.key === key)
  if (!install) return { ok: false, message: `${p.name} is not found in ${guest.vmid} any more` }
  const prev = await p.previous?.(install, ctx).catch(() => null)
  if (!prev) return { ok: false, message: `HyperProx has no earlier version of ${install.name} to go back to` }
  const r = await restore(install, ctx)
  return { ...r, output: tail([...out, r.output ?? ''].filter(Boolean).join('\n')), ...(r.ok && prev.version ? { version: prev.version } : {}) }
}

// --- Production -----------------------------------------------------------------------------------

export function productionAppEnv(): AppEnv {
  return {
    providers: appUpdateProviders(PLUGINS),
    fetchJson,
    http: httpGet,
    wsProbe,
    async options(pluginId) {
      const plugin = PLUGINS.find(p => p.manifest.id === pluginId)
      return plugin ? pluginOptions(plugin.manifest, await getSettings(pluginId)) : {}
    },
    async proxyHosts() {
      const c = await getProviderCredentials('proxy', 'npm')
      if (!c?.url || !c?.email || !c?.password) return []
      return (await new NPMClient(c.url, c.email, c.password).getProxyHosts()).map(h => ({
        domains: h.domain_names, forwardHost: String(h.forward_host), forwardPort: Number(h.forward_port),
        ssl: typeof h.certificate_id === 'number' && h.certificate_id > 0, enabled: Boolean(h.enabled),
      }))
    },
  }
}
