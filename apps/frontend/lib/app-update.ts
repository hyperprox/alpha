// =============================================================================
//  HyperProx — "Update this app": the pure parts (tested on their own)
//
//  The dialog (components/updates/AppUpdateDialog.tsx) is one flow wherever its button sits: read the plan, show what
//  will happen, confirm, follow the job, and when the update fails, offer the way back. This file decides what each
//  state of that flow says and which buttons it offers, so the words are tested without a browser.
// =============================================================================

import type { UpdatesJob, UpdatesStep } from '@hyperprox/types'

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
  if (r.code === 'job_active') return 'Another update job is running. Wait for it to finish, then try again.'
  if (r.code === 'token_forbidden') return 'Sign in to do this; an API token cannot.'
  if (r.status === 403) return 'Updating an app needs the admin role.'
  if (r.code === 'nothing_to_update') return 'Nothing is left to update: this app is already current, or the policy does not allow it.'
  if (r.status === 0) return r.error ?? 'Could not reach HyperProx. Check your connection, then try again.'
  return r.error && !/[{}<>]|at \w+\.|Error:/.test(r.error) ? r.error : 'Could not start the update. Try again in a minute.'
}
