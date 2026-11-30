// =============================================================================
//  HyperProx — "Update this app": the pure parts (tested on their own)
//
//  The dialog (components/updates/AppUpdateDialog.tsx) is one flow wherever its button sits: read the plan, show what
//  will happen, confirm, follow the job, and when the update fails, offer the way back. This file decides what each
//  state of that flow says and which buttons it offers, so the words are tested without a browser.
// =============================================================================

import type { UpdatesAppNote, UpdatesCard, UpdatesCardProgram, UpdatesJob, UpdatesStep } from '@hyperprox/types'

export type AppUpdateStage = 'loading' | 'review' | 'starting' | 'running' | 'done' | 'failed' | 'error'

/** The step that updated the app, or null. */
export const appStepOf = (job: Pick<UpdatesJob, 'steps'> | null, vmid: number): UpdatesStep | null =>
  job?.steps.find(s => s.target === String(vmid) && s.action === 'app') ?? null

export type JobView =
  | { stage: 'running'; text: string }
  | { stage: 'awaiting'; text: string }
  | { stage: 'done'; text: string }
  | { stage: 'failed'; text: string; /** a snapshot of the guest was taken, so a roll back can be offered */ canRollback: boolean; rolledBack: boolean }

/** What a job means for this one app: still working, waiting for a confirm, finished, or failed (with the way back). */
export function viewOfJob(job: UpdatesJob | null, vmid: number, appName: string): JobView {
  if (!job) return { stage: 'running', text: `Starting the update of ${appName}…` }
  const app = appStepOf(job, vmid)
  const snap = job.steps.find(s => s.target === String(vmid) && s.action === 'snapshot')
  const snapshotted = snap?.status === 'ok' && !/no snapshot|none/i.test(snap.detail ?? '')
  if (app?.status === 'skipped' && /rolled back/i.test(app.reason ?? '')) return { stage: 'failed', text: `${appName} was rolled back to the snapshot taken before the update.`, canRollback: false, rolledBack: true }
  if (app?.status === 'failed') {
    return { stage: 'failed', text: app.reason ?? `The update of ${appName} failed.`, canRollback: snapshotted && job.status === 'paused', rolledBack: false }
  }
  if (job.status === 'done' && app?.status === 'ok') return { stage: 'done', text: `${appName} is updated and its checks passed.` }
  if (job.status === 'done') return { stage: 'done', text: `The run finished${app ? '' : ', but it did not include this app'}.` }
  if (job.status === 'awaiting-confirm') return { stage: 'awaiting', text: 'The plan is ready and waits for your go-ahead.' }
  if (job.status === 'cancelled') return { stage: 'failed', text: job.pauseReason ?? 'The run was cancelled.', canRollback: false, rolledBack: false }
  if (job.status === 'failed') return { stage: 'failed', text: job.pauseReason ?? 'The run failed.', canRollback: false, rolledBack: false }
  if (job.status === 'paused') return { stage: 'failed', text: job.pauseReason ?? 'The run is paused.', canRollback: false, rolledBack: false }
  const now = job.steps.find(s => s.status === 'running')
  return { stage: 'running', text: now ? `${now.action === 'snapshot' ? 'Taking the snapshot' : now.action === 'app' ? `Updating ${appName}` : 'Working'}…` : `Updating ${appName}…` }
}

/** The button's own words. */
export const updateLabel = (name: string, to: string | null) => (to ? `Update ${name} to ${to}` : `Update ${name}`)

/** The query for the plan. `fix`: config changes the person ticked. */
export function planQuery(r: { vmid: number; provider: string; key?: string; fix?: string[] }): string {
  const q = new URLSearchParams({ vmid: String(r.vmid), provider: r.provider, refresh: '1' })
  if (r.key) q.set('key', r.key)
  if (r.fix?.length) q.set('fix', r.fix.join(','))
  return `/api/updates/apps/plan?${q.toString()}`
}

/** The body that starts the run: exactly what the plan said, bound to its hash. */
export const startBody = (p: { select: string[]; approve: string[]; planHash?: string }) =>
  ({ mode: 'run' as const, select: p.select, approve: p.approve, ...(p.planHash ? { planHash: p.planHash } : {}) })

/** Why the API refused to start, in words. */
export function startRefusal(r: { status: number; code?: string; error?: string }): string {
  if (r.code === 'read_timeout') return r.error ?? TIMED_OUT
  if (r.code === 'job_active') return 'Another update job is running. Wait for it to finish, then try again.'
  if (r.code === 'token_forbidden') return 'Sign in to do this; an API token cannot.'
  if (r.status === 403) return 'Updating an app needs the admin role.'
  if (r.code === 'nothing_to_update') return 'Nothing is left to update: this app is already current, or the policy does not allow it.'
  if (r.status === 0) return r.error ?? 'Could not reach HyperProx. Check your connection, then try again.'
  return r.error && !/[{}<>]|at \w+\.|Error:/.test(r.error) ? r.error : 'Could not start the update. Try again in a minute.'
}

// --- Changelog ---------------------------------------------------------------------------------------------------

export interface ChangelogViewData {
  empty: boolean
  /** Every breaking line, with the version it came from. */
  breaking: Array<{ version: string; line: string }>
  groups: Array<{ version: string; url?: string; text: string; breaking: boolean }>
}

/** The notes as the dialog draws them: grouped by version (newest first as given), breaking lines collected. */
export function changelogView(notes: UpdatesAppNote[] | undefined): ChangelogViewData {
  const list = notes ?? []
  return {
    empty: list.length === 0,
    breaking: list.flatMap(n => (n.breakingLines ?? []).map(line => ({ version: n.version, line }))),
    groups: list.map(n => ({ version: n.version, url: n.url, text: n.text, breaking: !!n.breaking })),
  }
}

// --- Waiting for idle ----------------------------------------------------------------------------------------------

/** The plan says someone is using the app right now (Plex streams). */
export const isBusy = (plan: { issues: Array<{ busy?: boolean }> } | null): boolean => !!plan?.issues.some(i => i.busy)

export const IDLE_POLL_MS = 60_000
/** Waiting for idle gives up after this long, so a tab left open does not update Plex a day later. */
export const IDLE_GIVE_UP_MS = 6 * 3600_000

export function idleWords(waitedMs: number): string {
  const m = Math.floor(waitedMs / 60_000)
  return `Waiting until nobody is watching (${m < 1 ? 'just started' : `${m} min so far`}). Keep this window open: HyperProx looks again every minute and starts the update when it is idle. Cancel to stop waiting.`
}

// --- The card inside a plug-in -----------------------------------------------------------------------------------

export type ProgramState = 'update' | 'blocked' | 'current' | 'show-update' | 'show-current' | 'unknown'

export function programState(p: UpdatesCardProgram): ProgramState {
  if (p.kind === 'show') return p.unknown ? 'unknown' : p.updateAvailable ? 'show-update' : p.latest || p.installed ? 'show-current' : 'unknown'
  if (p.updateAvailable) return p.blocked ? 'blocked' : 'update'
  return 'current'
}

export function stateWords(p: UpdatesCardProgram): string {
  switch (programState(p)) {
    case 'update': case 'show-update': return 'Update available'
    case 'blocked': return 'Update available, but it cannot be done from here'
    case 'unknown': return 'Not checked'
    default: return 'Up to date'
  }
}

/** "Checked 3 min ago", from the time the guests were read. */
export function checkedWords(iso: string | null, now = Date.now()): string {
  if (!iso) return 'Not checked yet'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'Not checked yet'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'Checked just now'
  if (s < 3600) return `Checked ${Math.floor(s / 60)} min ago`
  if (s < 86400) return `Checked ${Math.floor(s / 3600)} h ago`
  return `Checked ${Math.floor(s / 86400)} d ago`
}

/** How many programs on a card have an update waiting (updatable here or shown only). */
export const waitingCount = (card: UpdatesCard | null): number => (card?.programs ?? []).filter(p => p.updateAvailable).length

export const needsWords = (n: number): string => `${n} update${n === 1 ? '' : 's'} available`

export const cardQuery = (plugin: string, o: { plan?: boolean; refresh?: boolean } = {}): string =>
  `/api/updates/plugin-apps?plugin=${encodeURIComponent(plugin)}${o.plan ? '&plan=1' : ''}${o.refresh ? '&refresh=1' : ''}`

/** The plan body for "Update all": exactly what the plan said, bound to its hash. */
export const startAllBody = (p: { select: string[]; approve: string[]; planHash?: string }) => startBody(p)

/** What a job means for "Update all": which program is running, which failed, how far it got. */
export function viewOfAllJob(job: UpdatesJob | null, names: string[]): { stage: 'running' | 'awaiting' | 'done' | 'failed'; text: string; failedVmid: string | null } {
  if (!job) return { stage: 'running', text: 'Starting…', failedVmid: null }
  const apps = job.steps.filter(s => s.action === 'app')
  const failed = apps.find(s => s.status === 'failed')
  const done = apps.filter(s => s.status === 'ok').length
  if (failed) return { stage: 'failed', text: `${done} of ${apps.length} updated. It stopped at the first failure: ${failed.reason ?? 'an update failed'}. The ones after it were not touched.`, failedVmid: failed.target }
  if (job.status === 'done') return { stage: 'done', text: `All ${names.length} updated and checked.`, failedVmid: null }
  if (job.status === 'awaiting-confirm') return { stage: 'awaiting', text: 'The plan is ready and waits for your go-ahead.', failedVmid: null }
  if (job.status === 'failed' || job.status === 'cancelled') return { stage: 'failed', text: job.pauseReason ?? 'The run did not finish.', failedVmid: null }
  const now = apps.find(s => s.status === 'running')
  return { stage: 'running', text: now ? `Updating (${done} of ${apps.length} done)…` : `Working (${done} of ${apps.length} done)…`, failedVmid: null }
}

// --- Reading the plan ------------------------------------------------------------------------------------------------

/** How long the dialogs wait for a plan before saying so. */
export const PLAN_TIMEOUT_MS = 60_000
export const LOADING_STEPS = ['Reading the versions in the guest', 'Reading what changed', 'Planning the snapshot and the order']
/** Which of the steps it is on, from the seconds so far (the work is one request; this is a progress hint). */
export const loadingStep = (elapsedS: number): number => (elapsedS < 4 ? 0 : elapsedS < 12 ? 1 : 2)
export const TIMED_OUT = 'The plan took longer than 60 seconds to read, so nothing was planned and nothing was changed. Try again; if it keeps happening, open the Updates page and press Check now.'

/** The promise's value, or null when it has not finished in `ms`. */
export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let t: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([p, new Promise<null>(res => { t = setTimeout(() => res(null), ms) })]) } finally { clearTimeout(t) }
}
