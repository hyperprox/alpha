// =============================================================================
//  HyperProx — "is anything running?", one answer for everything that must not be cut short by a restart
//
//  deploy.sh and the in-app updater must never restart the API under work that dies with it: an install, a copy, a
//  restore, a certificate order. They ask ONE place (the /run/hyperprox-busy markers, lib/long-jobs.ts), and this file
//  fills it for every kind of work that is not already a marker of its own:
//
//    - every kind of job kept in the database (DB_JOB_TABLES): one row per table, counted while it is not finished;
//    - every kind kept only in memory registers a source (registerBusySource) that says what is running, in words.
//
//  A mirror runs once a second while the API is up: a source with something running writes its marker (the marker's
//  process is the API, so a crash leaves nothing behind), and the marker is removed when it is idle. A source that
//  cannot answer counts as busy, never as idle.
//
//  A NEW KIND OF JOB MUST REGISTER HERE (a source, or a row in DB_JOB_TABLES) or take a long-job marker itself:
//  test/busy-registry.test.ts fails when a job table or a restart-recovery module is not covered.
// =============================================================================

import { busyJobs, endLongJob, registerLongJob } from './long-jobs'

/** A job kept in the database: the table, the column that says where it is, and which values mean it is still going. */
/** Either the values that mean it is going (`running`) or the values that mean it is over (`finished`: anything else is going). */
export interface DbJobTable { table: string; column: string; running?: string[]; finished?: string[]; label: string }

export const DB_JOB_TABLES: DbJobTable[] = [
  { table: 'UpdateJob',          column: 'status', finished: ['done', 'failed', 'cancelled'], label: 'an Updates run' },
  { table: 'PluginJob',          column: 'state',  finished: ['done', 'failed', 'cancelled'], label: 'a plug-in job' },
  { table: 'FileCopyJob',        column: 'state',  finished: ['done', 'failed', 'cancelled'], label: 'a file copy' },
  { table: 'PlacementMove',      column: 'status', running: ['running'],                                          label: 'a guest move' },
  { table: 'PlacementPlan',      column: 'status', running: ['running'],                                          label: 'a placement plan' },
  { table: 'ManagedCertificate', column: 'status', running: ['renewing'],                                         label: 'a certificate being issued' },
]

/** Models that look like jobs by name but are not work in progress, with the reason (the registry test reads this). */
export const NOT_JOBS: Record<string, string> = {
  UpdateStep: 'a step of an UpdateJob, counted through it',
  UpdateLock: 'the lock row of an UpdateJob',
  PlacementSettings: 'settings',
}

export type BusySource = () => Promise<string[]> | string[]
const sources = new Map<string, BusySource>()

/** Say what is running, in words, for a kind of work kept in memory. Returns the undo. */
export function registerBusySource(name: string, source: BusySource): () => void {
  if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new Error('Bad busy-source name.')
  sources.set(name, source)
  return () => { if (sources.get(name) === source) sources.delete(name) }
}
export const busySourceNames = (): string[] => [...sources.keys()]

type Db = { $queryRawUnsafe: (q: string) => Promise<unknown> }

/** The database-kept jobs, as a source. The table and column names are constants of this file, never input. */
export function dbJobsSource(db: Db): BusySource {
  return async () => {
    const out: string[] = []
    for (const t of DB_JOB_TABLES) {
      const quoted = (t.running ?? t.finished ?? []).map(s => `'${s}'`).join(',')
      const rows = await db.$queryRawUnsafe(`select count(*)::int as n from "${t.table}" where "${t.column}" ${t.finished ? 'not in' : 'in'} (${quoted})`) as Array<{ n: number }>
      const n = Number(rows?.[0]?.n ?? 0)
      if (n > 0) out.push(n === 1 ? `${t.label} is running` : `${n} × ${t.label} are running`)
    }
    return out
  }
}

/** What is running now, across every source. A source that fails is reported as busy: nobody can tell it is not. */
export async function currentBusy(): Promise<Array<{ source: string; labels: string[] }>> {
  const out: Array<{ source: string; labels: string[] }> = []
  for (const [name, fn] of sources) {
    try { const labels = await fn(); if (labels.length) out.push({ source: name, labels }) }
    catch (e: any) { out.push({ source: name, labels: [`${name}: could not be read (${String(e?.message ?? e).slice(0, 80)}), so it is counted as running`] }) }
  }
  return out
}

const MARK = (name: string) => `src-${name}`

/** One pass: write or remove each source's marker. Exported for tests and for work that wants the marker at once. */
export async function syncBusy(): Promise<void> {
  const now = new Map((await currentBusy()).map(b => [b.source, b.labels]))
  for (const name of sources.keys()) {
    const labels = now.get(name)
    if (labels) registerLongJob({ id: MARK(name), owner: 'busy-sources', label: labels.join('; '), detached: false })
    else endLongJob(MARK(name))
  }
  // A source that was unregistered leaves no marker behind.
  for (const j of busyJobs('busy-sources')) if (!sources.has(j.id.replace(/^src-/, ''))) endLongJob(j.id)
}

let timer: ReturnType<typeof setInterval> | null = null
/** Keep the markers current while the API runs. */
export function startBusyMirror(everyMs = 1000, onError: (e: unknown) => void = () => {}): () => void {
  if (timer) clearInterval(timer)
  const tick = () => { void syncBusy().catch(onError) }
  tick()
  timer = setInterval(tick, everyMs)
  timer.unref?.()
  return () => { if (timer) clearInterval(timer); timer = null }
}

/**
 * Modules that recover from a restart (they mark what was running "interrupted by a restart") must be covered by a
 * busy source or table above, because a restart is exactly what cuts them short. The registry test lists the source files
 * that say so and fails on one that is not named here.
 */
export const RESTART_RECOVERY_COVERED: Record<string, string> = {
  'lib/catalogue-installer.ts': "source 'catalogue-installs' (index.ts)",
  'lib/certs/service.ts':       'DB_JOB_TABLES: ManagedCertificate',
  'lib/updates/runtime.ts':     'DB_JOB_TABLES: UpdateJob',
  'lib/updates/runner.ts':      'DB_JOB_TABLES: UpdateJob',
}
