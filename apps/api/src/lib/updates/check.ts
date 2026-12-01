// =============================================================================
//  HyperProx — Updates: the daily check
//
//  Once a day (policy `check:`, default 06:30) and on "Check now", every cluster — home and each remote — is
//  read for what is pending on every node and on every guest HyperProx would update. READ-ONLY: package lists
//  are refreshed (`apt update`, which installs nothing) and apt is asked to SIMULATE the upgrade a run would
//  do; nothing is installed, removed, held, unheld or restarted. Everything goes through the same per-cluster
//  executor as a run (pinned remote logins, the script guard, the cluster's own policy), one machine at a time
//  with a pause between, so it never hammers anything.
//
//  A cluster is skipped, and the result says why, when it does not answer, when a backup is running on it, or
//  while an Updates job is active anywhere. A locked HyperProx has no credentials, so a scheduled check that
//  falls then is skipped and logged.
//
//  What it found is kept (data/updates-check.json, no secrets: names and counts) so the Updates page and the
//  Command center show it without touching any machine on page load. When a check finds something NEW since
//  the last message, one `updates.available` message goes to the channels that take Updates events; the same
//  list is not sent again, except as a reminder at most every `check.reminder_days` (default 7) while it stays.
// =============================================================================

import { lookInsideList, lookInsideReason } from './look-inside'
import { hasIgnoreTag } from '../guest-guard'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { UpdatesCheckCluster, UpdatesCheckProgress, UpdatesCheckProgressItem, UpdatesCheckStatus, UpdatesCheckTarget, UpdatesClusterRef, UpdatesInventory } from './types'
import type { UpdatesExecutor } from './executor'
import { type PolicyLoad, type Policy, guestPolicy } from './policy'
import { readInventory } from './inventory'
import { GUEST_REFRESH_SCRIPT } from './commands'
import { dueMinutes } from './scheduler'
import { nextRun } from './cron'
import type { NotifyEventInput } from '../notify/types'
import { stripAddresses, shortReason } from '../redact-addresses'

// --- Stored state --------------------------------------------------------------------

export interface CheckState {
  lastRun: string | null
  clusters: Record<string, UpdatesCheckCluster>
  /** Hashes of what each cluster offered at its last full read (dedupe survives a skipped run). */
  keys: Record<string, string[]>
  /** What the last message covered, and when it went. */
  notified: { at: string | null; keys: string[] }
  /** The last `updates.available` text sent (a hash) and when: the same text is not sent again within a day. */
  lastMsg?: { hash: string; at: string }
  /**
   * An Updates job ended at this time and no check has started since. Kept in the file so that a restart of HyperProx
   * (a deploy, a self-update) cannot lose a check that was owed: the numbers from before the job are never trusted.
   */
  owedSince?: string | null
  /** Set while a check runs. Found set at start-up, HyperProx restarted under a check: it is run again, and says so. */
  inProgress?: string | null
}

export interface CheckStateStore { load(): CheckState; save(s: CheckState): void }

export const emptyState = (): CheckState => ({ lastRun: null, clusters: {}, keys: {}, notified: { at: null, keys: [] } })

export const DEFAULT_CHECK_STATE_PATH = '/opt/hyperprox/data/updates-check.json'

/** A JSON file only the API user can read, written atomically. */
export class FileCheckState implements CheckStateStore {
  constructor(private file = process.env.UPDATES_CHECK_STATE_PATH || DEFAULT_CHECK_STATE_PATH) {}
  load(): CheckState {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return { ...emptyState(), ...j, notified: { ...emptyState().notified, ...(j?.notified ?? {}) } }
    } catch { return emptyState() }
  }
  save(s: CheckState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
}

export class MemoryCheckState implements CheckStateStore {
  state = emptyState()
  load(): CheckState { return structuredClone(this.state) }
  save(s: CheckState): void { this.state = structuredClone(s) }
}

// --- Reading one cluster -------------------------------------------------------------------

/** What the check found on one machine, from an inventory read through apt's simulation. */
export function targetsOf(inv: UpdatesInventory): UpdatesCheckTarget[] {
  const out: UpdatesCheckTarget[] = []
  for (const n of inv.nodes) {
    if (n.error && !n.pending.length) continue
    // Held by policy (held, required held, kernel on a kernel-pinned node) is not "behind"; kept back for other reasons is.
    const offered = n.pending.filter(p => !n.heldPending?.includes(p.name))
    const held = n.keptBack?.length ?? 0
    if (!offered.length && !held) continue
    out.push({
      kind: 'node', name: n.node, packages: offered.length,
      security: offered.filter(p => p.security).map(p => p.name).sort(),
      kernel: Boolean(n.preview?.kernel || n.kernelPending),
      rebootNeeded: Boolean(n.preview?.rebootAfter || n.rebootRequired),
      held,
    })
  }
  for (const g of inv.guests) {
    if (!g.managed) continue
    const held = g.keptBack?.length ?? 0
    if (!g.pending.length && !held) continue
    out.push({
      kind: g.type, name: g.name || String(g.vmid), vmid: g.vmid, packages: g.pending.length,
      security: g.pending.filter(p => p.security).map(p => p.name).sort(),
      kernel: false, rebootNeeded: g.rebootRequired, held,
    })
  }
  return out
}

/**
 * One-way keys of what is offered: cluster + machine + package, without the version. A package that moves from
 * one pending version to a newer one while it waits is not "new", so it does not send another message.
 */
export function findingKeys(clusterId: string, inv: UpdatesInventory): string[] {
  const keys: string[] = []
  const h = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)
  for (const n of inv.nodes) for (const p of n.pending) keys.push(h(`${clusterId}|node:${n.node}|${p.name}`))
  for (const g of inv.guests) if (g.managed) for (const p of g.pending) keys.push(h(`${clusterId}|guest:${g.vmid}|${p.name}`))
  return [...new Set(keys)].sort()
}

function unreadOf(inv: UpdatesInventory): string[] {
  return [
    ...inv.nodes.filter(n => n.error).map(n => `node ${n.node}: ${shortReason(n.error!)}`),
    ...inv.guests.filter(g => g.error && g.unmanagedReason !== 'excluded').map(g => `${g.type === 'lxc' ? 'container' : 'VM'} ${g.name || g.vmid}: ${shortReason(g.error!)}`),
  ]
}

export { stripAddresses, shortReason }

/** Guests worth refreshing lists in: running, not excluded, apt on, and (VMs) Linux with the agent. */
export interface RefreshHooks {
  /** A guest's lists: starting, finished, or not applicable (left alone, stopped, not Linux with the agent). */
  guest?: (vmid: number, s: 'doing' | 'done' | 'na') => void
  /** Run `work` unless a person skips this machine first. */
  guarded?: <T>(key: string, work: Promise<T>) => Promise<T | undefined>
}

async function refreshGuests(exec: UpdatesExecutor, policy: Policy, gap: () => Promise<void>, stop: () => Promise<string | null>, hooks: RefreshHooks = {}): Promise<void> {
  const guests = (await exec.listGuests()).filter(g => g.running && !g.template).sort((a, b) => a.vmid - b.vmid)
  // Remote access's "never look inside" list (home): a guest on it, or every guest when it cannot be read, is skipped.
  const lookInside = guests.length ? await lookInsideList(exec) : undefined
  for (const g of guests) {
    if (await stop()) return
    const pol = guestPolicy(policy, g.vmid)
    if (pol.excluded || !pol.apt || hasIgnoreTag(g.tags) || lookInsideReason(lookInside, g)) { hooks.guest?.(g.vmid, 'na'); continue }
    if (g.type === 'qemu') {
      const cfg = await exec.guestConfig(g).catch(() => null)
      if (!cfg || /^(win|w2k|wxp|wvista)/.test(String(cfg.ostype ?? '')) || !/^(1|enabled=1)/.test(String(cfg.agent ?? ''))) { hooks.guest?.(g.vmid, 'na'); continue }
    }
    // A guest whose lists did not refresh is still read; it is simply read from older lists.
    hooks.guest?.(g.vmid, 'doing')
    const work = exec.guestExec(g, GUEST_REFRESH_SCRIPT, undefined, 10 * 60_000).catch(() => undefined)
    await (hooks.guarded ? hooks.guarded(`guest:${g.vmid}`, work) : work)
    hooks.guest?.(g.vmid, 'done')
    await gap()
  }
}

// --- The message --------------------------------------------------------------------------

const KIND_WORD: Record<UpdatesCheckTarget['kind'], string> = { node: 'node', lxc: 'container', qemu: 'VM' }

/** "Remote server (remote)" / "Home cluster (home)": the teal and amber, as words. */
export const clusterWords = (c: UpdatesClusterRef) => `${safeName(c.name)} (${c.kind === 'remote' ? 'remote' : 'home'})`

/** A name from outside HyperProx, made safe for a message: no addresses, no markup, short. */
export function safeName(s: string): string {
  return stripAddresses(String(s).replace(/[`*_~|<>[\]()]/g, '')).replace(/\s+/g, ' ').trim().slice(0, 48) || '?'
}

function targetWords(t: UpdatesCheckTarget): string {
  const flags = [t.kernel ? 'kernel update' : '', t.rebootNeeded ? 'reboot needed' : ''].filter(Boolean)
  const pk = t.packages ? `${t.packages} package${t.packages === 1 ? '' : 's'}` : 'nothing to apply'
  return `${KIND_WORD[t.kind]} ${safeName(t.name)} ${pk}${flags.length ? ` (${flags.join(', ')})` : ''}`
}

const SKIP_WORDS: Array<[RegExp, string]> = [
  [/backup/i, 'a backup was running'],
  [/job/i, 'an Updates job was running'],
  [/locked/i, 'HyperProx was locked'],
]
function skipWords(reason?: string): string {
  for (const [re, w] of SKIP_WORDS) if (re.test(reason ?? '')) return w
  return 'it did not answer'
}

/**
 * The `updates.available` message: security fixes first (package names only), then per cluster the machines
 * with updates as counts and kernel/reboot flags, then held packages and clusters that were not read. No
 * versions, addresses, tokens or command output: names and counts only.
 */
export function buildMessage(results: UpdatesCheckCluster[], reminder: boolean): Omit<NotifyEventInput, 'fingerprint'> {
  const incomplete = results.some(r => r.notice)
  const urgent = results.some(r => r.targets.some(t => t.packages > 0 && (t.security.length > 0 || t.kernel || t.rebootNeeded)))
  const lines: string[] = []
  const plain: string[] = []
  const withSec = results.flatMap(r => r.targets.filter(t => t.security.length).map(t => ({ r, t })))
  if (withSec.length) {
    const parts = withSec.map(({ r, t }) => {
      const names = t.security.slice(0, 8).map(safeName)
      return `${clusterWords(r.cluster)} ${KIND_WORD[t.kind]} ${safeName(t.name)}: ${names.join(', ')}${t.security.length > 8 ? ` and ${t.security.length - 8} more` : ''}`
    })
    lines.push(`Security fixes: ${parts.join('; ')}.`)
  }
  for (const r of results) {
    plain.push(safeName(r.cluster.name))
    if (r.result === 'skipped') { lines.push(`${clusterWords(r.cluster)}: not checked this time (${skipWords(r.reason)}).`); continue }
    if (r.notice) lines.push(`${clusterWords(r.cluster)}: no guest was looked inside, because Remote access's list of guests to leave alone could not be read. A quiet result here does not mean nothing needs updating.`)
    const offered = r.targets.filter(t => t.packages > 0)
    const held = r.targets.reduce((a, t) => a + t.held, 0)
    if (!offered.length && !held) continue
    const nodes = offered.filter(t => t.kind === 'node')
    const guests = offered.filter(t => t.kind !== 'node')
    const parts = nodes.map(targetWords)
    if (guests.length > 4) parts.push(`${guests.length} guests with updates (${guests.reduce((a, t) => a + t.packages, 0)} packages)`)
    else parts.push(...guests.map(targetWords))
    for (const t of offered) plain.push(safeName(t.name))
    if (held) parts.push(`${held} held or kept back, not offered`)
    lines.push(`${clusterWords(r.cluster)}: ${parts.join('; ')}.`)
  }
  return {
    type: 'updates.available',
    // A warning only when it matters soon: security fixes, or a kernel or reboot. Otherwise info, which a channel
    // receives when it is set to "everything".
    severity: urgent || incomplete ? 'warning' : 'info',
    title: !lines.some(l => !/no guest was looked inside/.test(l)) ? 'Updates check could not read the guests' : reminder ? 'Updates still waiting (weekly reminder)' : withSec.length ? 'Security updates available' : 'Updates available',
    lines,
    link: '/updates',
    linkLabel: 'Open Updates',
    where: 'Updates page',
    plain,
  }
}

// --- The checker ------------------------------------------------------------------------------

export interface CheckClusterHandle {
  ref: UpdatesClusterRef
  exec: UpdatesExecutor
  loadPolicy: () => PolicyLoad
  /** Read the inventory as a run would for this cluster (remote: no self, etc.); the check adds simulation. */
  remote: boolean
}

export interface CheckDeps {
  clusters: () => CheckClusterHandle[]
  /** The policy file's own load: the `check:` section is read from its top level. */
  loadPolicy: () => PolicyLoad
  /** Any Updates job active anywhere (the shared lock). */
  activeJob: () => Promise<{ id: string; status?: string } | null>
  isUnlocked: () => boolean
  state: CheckStateStore
  publish?: (e: NotifyEventInput) => Promise<void>
  log?: (msg: string, level?: 'warn' | 'error') => void
  now?: () => Date
  /** Pause between machines (default 3 s) and between clusters (default 10 s). */
  gapMs?: number
  clusterGapMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Marks a running check as busy work (the long-job registry), so a deploy waits for it. Production only. */
  markBusy?: (on: boolean) => void
  /** Resolves when start-up has finished restoring the unlock state (production), so a check never starts in the "locked" window before it. */
  settled?: () => Promise<void>
  /** Longest one cluster may take to answer its status read. */
  reachMs?: number
  /** Longest one cluster's check may take (default 20 min); the rest is reported "not checked". */
  clusterCapMs?: number
  /** Quiet time after an Updates job ends before the check looks again (default 30 s; repeated ends restart it). */
  afterJobMs?: number
}

/** The reason stored on a cluster the check skipped because a job was running. */
export const JOB_SKIP = 'an Updates job is running'
/** The reason stored on a cluster the check skipped because HyperProx was locked (owed: it runs after unlock). */
export const LOCKED_SKIP = 'HyperProx is locked, so it has no credentials to read with'

const sleepReal = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

export class UpdatesChecker {
  private timer: ReturnType<typeof setInterval> | null = null
  private last: Date
  private current: Promise<UpdatesCheckStatus> | null = null
  private abortReason: string | null = null
  /** A check was skipped because a job was running and no check has finished since. */
  private owed = false
  /** When the check after a job may run (ms); null when none is waiting. */
  private recheckAt: number | null = null
  private jobEndedAt: number | null = null
  /** The running check, machine by machine (null when none runs). */
  private progress: UpdatesCheckProgress | null = null
  /** Machines a person chose to finish without, waiting on their slow step. */
  private skips = new Map<string, () => void>()
  private skipped = new Set<string>()
  /** A check was skipped because HyperProx was locked: it is owed shortly after unlock (debounced). */
  private owedLocked = false
  /** The running check was stopped early by a job or a person's run, so it is owed once that is over. */
  private stoppedForJob = false
  private lastStartedAt = 0
  /** HyperProx restarted while a check ran; cleared when the next check finishes. */
  private resumed = false

  constructor(private deps: CheckDeps) {
    this.last = this.now()
    // A check owed when HyperProx last stopped is still owed now.
    try { const st = this.deps.state.load(); if (st.owedSince) this.owed = true; if (st.inProgress) { this.owed = true; this.resumed = true } } catch { /* no state yet */ }
  }

  private now(): Date { return this.deps.now ? this.deps.now() : new Date() }
  private sleep(ms: number): Promise<void> { return ms > 0 ? (this.deps.sleep ?? sleepReal)(ms) : Promise.resolve() }
  get running(): boolean { return this.current !== null }

  /** Resolves when the running check (if any) has finished. */
  idle(): Promise<void> { return this.current ? this.current.then(() => undefined, () => undefined) : Promise.resolve() }

  /**
   * A job that is really running, anywhere. A plan waiting for a person to confirm it (awaiting-confirm) is not a
   * running job: it holds the one-job lock, but it touches nothing, so it neither stops nor skips the check.
   */
  private async busyJob(): Promise<{ id: string } | null> {
    const j = await this.deps.activeJob()
    return j && j.status !== 'awaiting-confirm' ? j : null
  }

  /** A plan is waiting for a person's OK: an owed re-run holds off, so it cannot be reading when Go ahead is pressed. */
  private async waitingPlan(): Promise<boolean> {
    return (await this.deps.activeJob())?.status === 'awaiting-confirm'
  }

  /** Finish the running check without this machine (`node:<name>` / `guest:<vmid>`). False when it is not being read. */
  skip(key: string): boolean {
    const it = this.progress?.items.find(i => i.key === key)
    if (!it || !['refreshing', 'reading'].includes(it.state)) return false
    this.skipped.add(key)
    this.skips.get(key)?.()
    return true
  }

  private skipSignal(key: string): Promise<void> {
    return new Promise(res => { if (this.skipped.has(key)) res(); else this.skips.set(key, res) })
  }

  private setItem(key: string, patch: Partial<UpdatesCheckProgressItem>): void {
    const it = this.progress?.items.find(i => i.key === key)
    if (it) Object.assign(it, patch, patch.state ? { since: this.now().toISOString() } : {})
  }

  /** The machines the running check is refreshing or reading this moment (`guest:<vmid>` / `node:<name>`). */
  readingKeys(): string[] { return (this.progress?.items ?? []).filter(i => i.state === 'refreshing' || i.state === 'reading').map(i => i.key) }

  /** Stop the running check at the next machine (an Updates job is starting). What was read is kept. */
  abort(reason: string): void { if (this.current) this.abortReason = reason }

  /** Why the check is off although enabled: a policy file that exists and was rejected. */
  private blocked(load: PolicyLoad): string | null {
    return !load.loaded && !load.missing ? `The policy file was rejected, so the daily check is off until it loads (${load.error ?? 'unknown error'}).` : null
  }
  status(): UpdatesCheckStatus {
    const s = this.deps.state.load()
    const load = this.deps.loadPolicy()
    const pol = load.policy.check
    const blocked = this.blocked(load)
    let next: string | null = null
    if (pol.enabled && !blocked) { try { next = nextRun(pol.cron, this.now())?.toISOString() ?? null } catch { next = null } }
    const order = this.deps.clusters().map(c => c.ref.id)
    const clusters = Object.values(s.clusters)
      .filter(c => order.includes(c.cluster.id))
      .sort((a, b) => order.indexOf(a.cluster.id) - order.indexOf(b.cluster.id))
    const out: UpdatesCheckStatus = { running: this.running, progress: this.running ? this.progress : null, lastRun: s.lastRun, nextRun: next, clusters: this.recheck ? clusters.map(c => ({ ...c, recheck: true })) : clusters, lastNotified: s.notified.at, blocked }
    if (this.recheck) out.recheck = true
    if (this.resumed) out.resumed = true
    return out
  }

  /** A check is coming because a job ended (not while the job is still running). */
  private get recheck(): boolean { return this.recheckAt !== null || this.owed }

  /** An Updates job reached done, failed or cancelled: look again shortly, once, unless a check has started since. */
  jobEnded(): void {
    const t = this.now().getTime()
    this.jobEndedAt = t
    this.recheckAt = t + (this.deps.afterJobMs ?? 30_000)
    // Written down now, not when the check finishes: a restart in between must not lose it.
    try { const st = this.deps.state.load(); st.owedSince = this.now().toISOString(); this.deps.state.save(st) } catch (e: any) { this.deps.log?.(`[updates] could not record the owed check: ${e?.message ?? e}`, 'warn') }
  }

  /** The stored result for one cluster, for the Command center. No machine is touched. */
  summary(id: string): UpdatesCheckCluster | null {
    const c = this.deps.state.load().clusters[id] ?? null
    return c && this.recheck ? { ...c, recheck: true } : c
  }

  /** One check of every cluster. A second call while one runs gets the same run. */
  run(trigger: 'schedule' | 'manual'): Promise<UpdatesCheckStatus> {
    if (this.current) return this.current
    // A running check counts as busy work: a deploy waits for it (deploy.sh reads the long-job registry), and a restart
    // that still cuts it short finds `inProgress` in the state file and runs the check again by itself.
    let marked = false
    try { this.deps.markBusy?.(true); marked = !!this.deps.markBusy } catch (e: any) { this.deps.log?.(`[updates] could not mark the check as busy work: ${e?.message ?? e}`, 'warn') }
    this.setInProgress(this.now().toISOString())
    this.current = (this.deps.settled ? this.deps.settled().catch(() => undefined).then(() => this.runOnce(trigger)) : this.runOnce(trigger)).finally(() => {
      this.current = null; this.progress = null; this.skips.clear(); this.skipped.clear()
      this.resumed = false
      this.setInProgress(null)
      if (marked) try { this.deps.markBusy?.(false) } catch { /* already gone */ }
    })
    return this.current
  }

  private setInProgress(at: string | null): void {
    try { const st = this.deps.state.load(); if ((st.inProgress ?? null) === at) return; st.inProgress = at; this.deps.state.save(st) } catch (e: any) { this.deps.log?.(`[updates] could not record the running check: ${e?.message ?? e}`, 'warn') }
  }

  private async runOnce(trigger: 'schedule' | 'manual'): Promise<UpdatesCheckStatus> {
    this.abortReason = null
    this.stoppedForJob = false
    this.lastStartedAt = this.now().getTime()
    const startedAt = this.lastStartedAt
    const state = this.deps.state.load()
    const at = this.now().toISOString()
    const fileMissing = !!this.deps.loadPolicy().missing
    const gap = () => this.sleep(this.deps.gapMs ?? 3000)
    const fresh: UpdatesCheckCluster[] = []
    const handles = this.deps.clusters()
    for (let i = 0; i < handles.length; i++) {
      const h = handles[i]
      if (i) await this.sleep(this.deps.clusterGapMs ?? 10_000)
      const prev = state.clusters[h.ref.id]
      const skip = (reason: string): UpdatesCheckCluster => ({
        cluster: { ...h.ref }, at, result: 'skipped', reason, lastOkAt: prev?.result === 'skipped' ? prev.lastOkAt ?? null : prev?.at ?? null,
        targets: prev?.targets ?? [], unread: [], available: prev?.available ?? 0, packages: prev?.packages ?? 0, security: prev?.security ?? 0,
      })
      let r: UpdatesCheckCluster
      try {
        if (!this.deps.isUnlocked()) r = skip(LOCKED_SKIP)
        else if (await this.busyJob()) r = skip(JOB_SKIP)
        else r = await this.checkCluster(h, at, gap, skip, state, fileMissing)
      } catch (e: any) { r = skip(`not reachable: ${shortReason(e?.message ?? String(e))}`) }
      state.clusters[h.ref.id] = r
      fresh.push(r)
      this.deps.log?.(`[updates] check ${h.ref.name}: ${r.result}${r.reason ? ` (${r.reason})` : ''}, ${r.available} with updates`)
    }
    // Clusters that were removed leave the state.
    for (const id of Object.keys(state.clusters)) if (!handles.some(h => h.ref.id === id)) { delete state.clusters[id]; delete state.keys[id] }
    state.lastRun = at
    this.owed = this.stoppedForJob || fresh.some(r => r.result === 'skipped' && r.reason === JOB_SKIP)
    this.owedLocked = fresh.some(r => r.result === 'skipped' && r.reason === LOCKED_SKIP)
    await this.notify(state, fresh)
    // The owed check is paid by a run that started after the job ended and read everything; a job that ended while this
    // one ran (or one that stopped it early) leaves it owed.
    const owedSince = this.deps.state.load().owedSince
    const paid = !this.stoppedForJob && !fresh.some(r => r.result === 'skipped')
    state.owedSince = owedSince && !(paid && Date.parse(owedSince) <= startedAt) ? owedSince : null
    this.deps.state.save(state)
    this.deps.log?.(`[updates] ${trigger} check finished`)
    this.resumed = false
    return this.status()
  }

  private async checkCluster(h: CheckClusterHandle, at: string, gap: () => Promise<void>,
                             skip: (reason: string) => UpdatesCheckCluster, state: CheckState, fileMissing: boolean): Promise<UpdatesCheckCluster> {
    const exec = h.exec
    const load = h.loadPolicy()
    // A file that exists but was rejected: its exclusions and settings are unknown, so nothing is read.
    if (!load.loaded && !load.missing) return skip('policy file rejected: fix config/updates.yaml first')
    const started = this.now().getTime()
    const cap = this.deps.clusterCapMs ?? 20 * 60_000
    let stopped: string | null = null
    // Asked before every machine: a job that started, a person's run asking the check to stop, or the time cap.
    const stop = async (): Promise<string | null> => {
      if (stopped) return stopped
      if (this.abortReason) { stopped = this.abortReason; this.stoppedForJob = true }
      else if (await this.busyJob()) { stopped = 'an Updates job started'; this.stoppedForJob = true }
      else if (this.now().getTime() - started > cap) stopped = `the ${Math.round(cap / 60_000)}-minute limit for one cluster was reached`
      return stopped
    }
    const reach = await Promise.race([
      exec.clusterStatus().then(s => ({ s })),
      new Promise<{ s: null }>(res => setTimeout(() => res({ s: null }), this.deps.reachMs ?? 30_000).unref?.()),
    ])
    if (!reach.s) return skip('not reachable: no answer within 30 s')
    if (exec.backupTasks) {
      const running = (await exec.backupTasks().catch(() => [])).some(t => t.ok === null)
      if (running) return skip('a backup is running on it')
    }
    const policy = load.policy
    // The machines of this check, in the order they are read, so the page can show each one.
    const listed = fileMissing ? [] : (await exec.listGuests().catch(() => [])).filter(g => !g.template).sort((a, b) => a.vmid - b.vmid)
    const now0 = this.now().toISOString()
    this.progress = {
      cluster: { ...h.ref }, startedAt: now0, phase: 'refreshing',
      note: 'Refreshing package lists (apt update). Read-only: nothing is installed.',
      items: [
        ...reach.s.nodes.map(n => ({ key: `node:${n.name}`, kind: 'node' as const, name: n.name, state: 'waiting' as const, lists: n.online ? 'todo' as const : 'na' as const, since: now0 })),
        ...listed.map(g => ({ key: `guest:${g.vmid}`, kind: 'guest' as const, name: g.name || String(g.vmid), state: 'waiting' as const, lists: 'todo' as const, since: now0 })),
      ],
    }
    const guarded = async <T>(key: string, work: Promise<T>): Promise<T | undefined> => {
      this.setItem(key, { state: 'refreshing' })
      return Promise.race([work, this.skipSignal(key).then(() => undefined)])
    }
    for (const n of reach.s.nodes.filter(x => x.online)) {
      if (await stop()) break
      this.setItem(`node:${n.name}`, { lists: 'doing' })
      await guarded(`node:${n.name}`, exec.nodeAptRefresh(n.name).catch(e => this.deps.log?.(`[updates] check: apt update on ${n.name} failed: ${e.message}`, 'warn')))
      this.setItem(`node:${n.name}`, { lists: 'done', state: 'waiting' })
      await gap()
    }
    // Without a policy file nothing says which guests to leave alone, so no guest is touched or read.
    if (!fileMissing) await refreshGuests(exec, policy, gap, stop, {
      guest: (vmid, s) => this.setItem(`guest:${vmid}`, s === 'doing' ? { lists: 'doing' } : s === 'done' ? { lists: 'done', state: 'waiting' } : { lists: 'na' }),
      guarded,
    })
    if (this.progress) { this.progress.phase = 'reading'; this.progress.note = 'Working out what each machine has pending (read-only, using the refreshed lists).' }
    const inv = (await readInventory(exec, policy, {
      nodePreview: 'apt-simulation', nodeBatch: 1, guestBatch: 1, gap,
      noSelf: h.remote, rebootPending: new Set(), noGuests: fileMissing, stopCheck: stop,
      onItem: e => this.setItem(e.key, { state: e.state, packages: e.packages, security: e.security, reason: e.reason ? shortReason(e.reason) : undefined }),
      skipSignal: key => this.skipSignal(key),
    })).inventory
    const targets = targetsOf(inv)
    const unread = unreadOf(inv)
    const offered = targets.filter(t => t.packages > 0)
    state.keys[h.ref.id] = findingKeys(h.ref.id, inv)
    const out: UpdatesCheckCluster = {
      cluster: { ...h.ref }, at, result: unread.length || stopped ? 'partial' : 'ok', lastOkAt: at,
      targets, unread, available: offered.length,
      packages: offered.reduce((a, t) => a + t.packages, 0),
      security: offered.reduce((a, t) => a + t.security.length, 0),
    }
    if (inv.notice) {
      // The list of guests to leave alone could not be read: no guest was looked inside. That is a failed read, not "nothing to update".
      out.notice = inv.notice
      out.result = 'partial'
      this.deps.log?.(`[updates] check ${h.ref.name}: ${inv.notice}`, 'warn')
    }
    if (stopped) out.reason = `stopped early: ${stopped}; the machines not read are listed`
    if (fileMissing) out.note = 'No policy file: nodes only. Guests are not looked inside until config/updates.yaml exists (it says which to leave alone).'
    return out
  }

  /** New findings since the last message: send. Same findings: nothing, or a reminder once `reminder_days` passed. */
  private async notify(state: CheckState, results: UpdatesCheckCluster[]): Promise<void> {
    const current = [...new Set(Object.values(state.keys).flat())]
    const told = new Set(state.notified.keys)
    const isNew = current.some(k => !told.has(k))
    const days = this.deps.loadPolicy().policy.check.reminderDays
    const last = state.notified.at ? Date.parse(state.notified.at) : 0
    const due = current.length > 0 && this.now().getTime() - last >= days * 86_400_000
    // A read that could not see the guests is reported every time it happens, whatever the findings: it must not look like a quiet day.
    const incomplete = results.filter(r => r.notice)
    const sendFindings = current.length > 0 && (isNew || due)
    if (!current.length) state.notified.keys = []
    else if (!sendFindings) state.notified.keys = state.notified.keys.filter(k => current.includes(k))
    if (!sendFindings && !incomplete.length) return
    const withNews = sendFindings
      ? results.filter(r => r.result === 'skipped' || r.notice || r.targets.some(t => t.packages > 0 || t.held > 0))
      : incomplete
    const msg = buildMessage(withNews, !isNew)
    if (!msg.lines?.length) return
    if (this.deps.publish) {
      const hash = createHash('sha256').update(`${msg.title}\n${(msg.lines ?? []).join('\n')}`).digest('hex')
      const repeat = state.lastMsg?.hash === hash && this.now().getTime() - Date.parse(state.lastMsg.at) < 86_400_000
      if (!repeat) {
        try { await this.deps.publish({ ...msg, fingerprint: 'updates.available' }) }
        catch (e: any) { this.deps.log?.(`[updates] could not send the check message: ${e?.name ?? 'error'}`, 'warn'); return }
        state.lastMsg = { hash, at: this.now().toISOString() }
      }
    }
    if (sendFindings) state.notified = { at: this.now().toISOString(), keys: current }
  }

  // --- schedule -------------------------------------------------------------------------------

  start(intervalMs = 30_000): void {
    if (this.timer) return
    this.timer = setInterval(() => { this.tick().catch(e => this.deps.log?.(`[updates] check scheduler: ${e.message}`, 'error')) }, intervalMs)
    this.timer.unref?.()
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null }

  /**
   * The check owed after a job: runs once when the debounce has passed, never while locked, while another job or
   * a check runs, and not at all when a check already started after the job ended. A check that was skipped for a
   * running job is owed too, even if the end of that job was never announced (a restart, a recovered job).
   */
  private async recheckTick(now: Date): Promise<'ran' | 'busy' | 'locked' | null> {
    if (this.recheckAt === null && this.owed && !this.running && this.deps.isUnlocked() && !(await this.busyJob())) this.recheckAt = now.getTime()
    // Skipped because HyperProx was locked: owed, run shortly after unlock (the debounce restarts if it locks again).
    if (this.owedLocked && !this.deps.isUnlocked()) this.recheckAt = null
    else if (this.recheckAt === null && this.owedLocked && !this.running && this.deps.isUnlocked()) this.recheckAt = now.getTime() + (this.deps.afterJobMs ?? 30_000)
    if (this.recheckAt === null || now.getTime() < this.recheckAt) return null
    if (!this.deps.isUnlocked()) { this.deps.log?.('[updates] check after the update waits: HyperProx is locked'); return 'locked' }
    if (this.running || await this.busyJob() || await this.waitingPlan()) return 'busy'
    const ended = this.jobEndedAt
    this.recheckAt = null
    this.jobEndedAt = null
    if (ended !== null && this.lastStartedAt >= ended && !this.owed && !this.owedLocked) return null
    this.deps.log?.('[updates] checking again now that an update finished')
    await this.run('schedule')
    return 'ran'
  }

  /** One scheduler tick: runs the check once when its time fell since the last tick. */
  async tick(): Promise<'off' | 'idle' | 'locked' | 'busy' | 'ran' | 'error'> {
    const now = this.now()
    const since = this.last
    this.last = now
    const load = this.deps.loadPolicy()
    const pol = load.policy.check
    if (!pol.enabled) { this.owed = false; this.owedLocked = false; this.recheckAt = null; return 'off' }
    const blocked = this.blocked(load)
    if (blocked) { this.deps.log?.(`[updates] ${blocked}`); return 'off' }
    const again = await this.recheckTick(now)
    if (again === 'ran') return 'ran'
    let due: Date[]
    try { due = dueMinutes(pol.cron, since, now) } catch (e: any) { this.deps.log?.(`[updates] check schedule not understood: ${e.message}`, 'warn'); return 'error' }
    if (!due.length) return again ?? 'idle'
    if (!this.deps.isUnlocked()) { this.owedLocked = true; this.deps.log?.('[updates] daily check skipped: HyperProx is locked, so it has no credentials to read with; it runs shortly after unlock'); return 'locked' }
    if (this.running) return 'busy'
    await this.run('schedule')
    return 'ran'
  }
}
