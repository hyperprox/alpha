// =============================================================================
//  HyperProx — Updates: read the apps of a few guests again
//
//  "Update <app>" and "Update all" want fresh versions, but not a fresh read of every guest: that is the whole inventory
//  (apt in every node and guest) and took minutes. The apps of the one or two guests involved are read, from the
//  inventory already kept, and the answer is the same inventory with those guests' apps replaced.
//
//  A guest read within the last few minutes is not read again (`FRESH_FOR_MS`), the apps of a guest are read at the
//  same time, and each app has its own time limit, so one slow app is named instead of holding everything up. A read
//  that is still going is handed to the caller as a background job (ReadJobs): the request answers 202 with progress
//  and the page asks again, the same pattern as the inventory.
// =============================================================================

import type { UpdatesApp, UpdatesGuest, UpdatesInventory } from './types'
import type { AppEnv, ReadProgress } from './apps'
import { readGuestApps } from './apps'
import type { UpdatesExecutor } from './executor'
import type { Policy } from './policy'

/** The whole read of the guests gives up after this long (each app has a shorter limit of its own). */
export const FRESH_READ_MS = 90_000
/** A guest whose apps were read this recently is not read again by a plan. */
export const FRESH_FOR_MS = 5 * 60_000

export class ReadTimeoutError extends Error {
  readonly code = 'read_timeout'
  constructor(ms: number) { super(`Reading the guest took longer than ${Math.round(ms / 1000)} seconds, so nothing was planned and nothing was changed. Try again in a minute.`) }
}

/** What each guest's apps read as, and when (by this process): a plan inside the window reuses them instead of reading again. */
const kept = new Map<number, { at: number; apps: UpdatesApp[] }>()
export const markRead = (vmid: number, apps: UpdatesApp[], at = Date.now()): void => { kept.set(vmid, { at, apps }) }
export const isFresh = (vmid: number, now = Date.now(), within = FRESH_FOR_MS): boolean => { const k = kept.get(vmid); return k !== undefined && now - k.at < within }
export const forgetReads = (): void => kept.clear()

/** The inventory with the apps of any guest read since the inventory was (those are newer than the inventory's own). */
export function overlayFresh(inv: UpdatesInventory): UpdatesInventory {
  const base = Date.parse(inv.refreshedAt ?? '') || 0
  if (![...kept.values()].some(k => k.at > base)) return inv
  return { ...inv, guests: inv.guests.map((g): UpdatesGuest => { const k = kept.get(g.vmid); return k && k.at > base && g.unmanagedReason !== 'excluded' ? { ...g, apps: k.apps } : g }) }
}

export interface FreshOpts {
  timeoutMs?: number
  now?: () => Date
  /** Read a guest even if it was read a moment ago ("Check now", a retry). */
  force?: boolean
  /** Only these apps (`provider:key`) of the guests. */
  only?: string[]
  appTimeoutMs?: number
  onProgress?: (p: ReadProgress) => void
}

export async function withFreshApps(
  inv: UpdatesInventory, env: AppEnv, exec: UpdatesExecutor, policy: Policy, vmids: number[], opts: FreshOpts = {},
): Promise<UpdatesInventory> {
  const ms = opts.timeoutMs ?? FRESH_READ_MS
  const wanted = new Set(vmids)
  const todo = inv.guests.filter(g => wanted.has(g.vmid) && g.running && g.unmanagedReason !== 'excluded' && (opts.force || !isFresh(g.vmid)))
  if (!todo.length) return overlayFresh(inv)
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadTimeoutError(ms)), ms) })
  // Progress is the sum over the guests read at the same time.
  const per = new Map<number, ReadProgress>()
  const tell = (vmid: number, p: ReadProgress) => {
    per.set(vmid, p)
    const all = [...per.values()]
    opts.onProgress?.({ total: all.reduce((n, x) => n + x.total, 0), done: all.reduce((n, x) => n + x.done, 0), name: p.name, slow: all.flatMap(x => x.slow) })
  }
  try {
    const read = await Promise.race([
      Promise.all(todo.map(async g => {
        const r = await readGuestApps(env, exec, policy, { vmid: g.vmid, type: g.type, node: g.node, name: g.name }, g.snapshotCapable,
          { only: opts.only, appTimeoutMs: opts.appTimeoutMs, onProgress: p => tell(g.vmid, p) })
        return [g.vmid, r.apps] as const
      })),
      deadline,
    ])
    const fresh = new Map(read)
    const at = (opts.now ?? (() => new Date()))()
    const old = overlayFresh(inv)
    const merged = (g: UpdatesGuest, apps: UpdatesApp[]): UpdatesApp[] =>
      // A retry of some apps keeps the others as they were.
      opts.only ? [...(g.apps ?? []).filter(a => !opts.only!.includes(`${a.provider}:${a.key}`)), ...apps] : apps
    const guests = old.guests.map((g): UpdatesGuest => { const apps = fresh.get(g.vmid); return apps ? { ...g, apps: merged(g, apps) } : g })
    for (const g of guests) if (fresh.has(g.vmid)) markRead(g.vmid, g.apps ?? [], at.getTime())
    return { ...inv, refreshedAt: at.toISOString(), guests }
  } finally { clearTimeout(timer) }
}

// --- Reads that carry on in the background ----------------------------------------------------------------------------

export type ReadState<T> = { state: 'running'; progress: ReadProgress | null } | { state: 'done'; value: T } | { state: 'failed'; error: unknown }

interface Job<T> { promise: Promise<T>; progress: ReadProgress | null; result?: { ok: true; value: T } | { ok: false; error: unknown }; doneAt?: number }

/**
 * Background reads by key. `start` begins one (or joins the one under way); `wait` gives its answer if it comes within
 * `ms`, or says it is still running with its progress. A finished read is kept for `keepMs` so a page asking again (or
 * two tabs) gets the same answer.
 */
export class ReadJobs<T> {
  private jobs = new Map<string, Job<T>>()
  constructor(private keepMs = 60_000, private now: () => number = () => Date.now()) {}

  has(key: string): boolean { this.gc(); return this.jobs.has(key) }

  start(key: string, work: (progress: (p: ReadProgress) => void) => Promise<T>): void {
    this.gc()
    const cur = this.jobs.get(key)
    if (cur && !cur.result) return
    const job: Job<T> = { promise: undefined as unknown as Promise<T>, progress: null }
    job.promise = work(p => { job.progress = p }).then(
      value => { job.result = { ok: true, value }; job.doneAt = this.now(); return value },
      error => { job.result = { ok: false, error }; job.doneAt = this.now(); throw error })
    job.promise.catch(() => undefined)
    this.jobs.set(key, job)
  }

  async wait(key: string, ms: number): Promise<ReadState<T> | null> {
    const job = this.jobs.get(key)
    if (!job) return null
    if (!job.result) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([job.promise.catch(() => undefined), new Promise<void>(res => { timer = setTimeout(res, ms) })])
      if (timer) clearTimeout(timer)
    }
    if (!job.result) return { state: 'running', progress: job.progress }
    return job.result.ok ? { state: 'done', value: job.result.value } : { state: 'failed', error: job.result.error }
  }

  private gc() { for (const [k, j] of this.jobs) if (j.doneAt !== undefined && this.now() - j.doneAt > this.keepMs) this.jobs.delete(k) }
}

// --- Guests the policy excludes ---------------------------------------------------------------------------------------

const EXCLUDED_TTL_MS = 10 * 60_000
const EXCLUDED_READ_MS = 15_000
const excluded = new Map<string, { at: number; apps: UpdatesApp[]; reading: Promise<void> | null }>()
export const forgetExcluded = (): void => excluded.clear()

/**
 * The programs of an excluded guest, for a card that shows them (read-only, never planned). What was read in the last
 * ten minutes is answered at once. Older, it is answered from the old read while a new one runs in the background (15 s
 * at most). Never read before: waited for up to `waitMs` (a plan passes 0), then the next ask has it. A request never
 * waits long for a guest the policy says to leave alone.
 */
export async function excludedApps(key: string, read: () => Promise<UpdatesApp[]>, waitMs = 2_500, now = Date.now()): Promise<UpdatesApp[]> {
  let hit = excluded.get(key)
  if ((!hit || now - hit.at >= EXCLUDED_TTL_MS) && !hit?.reading) {
    const entry: { at: number; apps: UpdatesApp[]; reading: Promise<void> | null } = { at: hit?.at ?? 0, apps: hit?.apps ?? [], reading: null }
    let timer: ReturnType<typeof setTimeout> | undefined
    entry.reading = Promise.race([read(), new Promise<UpdatesApp[]>((_, rej) => { timer = setTimeout(() => rej(new Error('too slow')), EXCLUDED_READ_MS) })])
      .then(apps => { entry.apps = apps }, () => undefined)
      .finally(() => { clearTimeout(timer); entry.at = Date.now(); entry.reading = null })
    excluded.set(key, entry)
    hit = entry
  }
  if (hit?.reading && !hit.apps.length && waitMs > 0) {
    let t: ReturnType<typeof setTimeout> | undefined
    await Promise.race([hit.reading, new Promise<void>(res => { t = setTimeout(res, waitMs) })])
    if (t) clearTimeout(t)
  }
  return hit?.apps ?? []
}

/** What was read of an excluded guest, if anything; reads nothing (a plan never touches an excluded guest). */
export const peekExcluded = (key: string): UpdatesApp[] => excluded.get(key)?.apps ?? []
