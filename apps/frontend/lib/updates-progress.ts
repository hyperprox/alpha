// The running check as plain functions, so every line can be tested without a browser: the headline with elapsed time and
// time left, the counts so far, what it is doing in words, and which machines are slow enough to offer "skip".

import type { UpdatesCheckProgress, UpdatesCheckProgressItem } from '@hyperprox/types'

/** A machine that has been busy this long is "taking longer than usual". */
export const SLOW_MS = 90_000

export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
}

const busy = (i: UpdatesCheckProgressItem) => i.state === 'refreshing' || i.state === 'reading' || i.lists === 'doing'
const finished = (i: UpdatesCheckProgressItem) => i.state === 'done' || i.state === 'failed' || i.state === 'skipped'

export interface ProgressSummary {
  total: number
  /** Machines finished in the current phase: lists refreshed, then machines read. */
  n: number
  /** 0..1 over both phases. */
  fraction: number
  headline: string
  /** What it is doing, in plain words. */
  note: string
  soFar: { behind: number; security: number; failed: number }
  /** Counts line: "so far: 3 behind, 2 with security fixes". */
  soFarText: string
  slow: UpdatesCheckProgressItem[]
}

export function summarize(p: UpdatesCheckProgress, now = Date.now()): ProgressSummary {
  const total = p.items.length
  const refreshed = p.items.filter(i => i.lists === 'done' || i.lists === 'na' || finished(i)).length
  const read = p.items.filter(finished).length
  const n = p.phase === 'reading' ? read : refreshed
  const fraction = total ? (refreshed + read) / (2 * total) : 0
  const elapsed = now - Date.parse(p.startedAt)
  const left = fraction >= 0.08 && fraction < 1 && Number.isFinite(elapsed) ? (elapsed * (1 - fraction)) / fraction : null
  const leftText = left === null ? 'working out the time left' : left < 45_000 ? 'under a minute left' : `about ${durationText(Math.round(left / 15_000) * 15_000)} left`
  const headline = `Checking ${n} of ${total} machines · ${durationText(Number.isFinite(elapsed) ? elapsed : 0)} · ${leftText}`
  const done = p.items.filter(i => i.state === 'done')
  const behind = done.filter(i => (i.packages ?? 0) > 0).length
  const security = done.filter(i => i.security && (i.packages ?? 0) > 0).length
  const failed = p.items.filter(i => i.state === 'failed' || i.state === 'skipped').length
  const soFarText = read === 0 ? 'Counts appear as machines are read.' : `So far: ${behind} behind, ${security} with security fixes${failed ? `, ${failed} not read` : ''}.`
  const slow = p.items.filter(i => busy(i) && now - Date.parse(i.since ?? p.startedAt) > SLOW_MS)
  return { total, n, fraction, headline, note: p.note, soFar: { behind, security, failed }, soFarText, slow }
}

export type Mark = 'waiting' | 'checking' | 'done' | 'failed'
export function rowText(i: UpdatesCheckProgressItem): { mark: Mark; text: string } {
  if (i.state === 'failed' || i.state === 'skipped') return { mark: 'failed', text: i.state === 'skipped' ? 'skipped by you' : `could not read: ${i.reason ?? 'no answer'}` }
  if (i.state === 'done') return { mark: 'done', text: i.reason ? i.reason : i.packages ? `${i.packages} update${i.packages === 1 ? '' : 's'}${i.security ? ' (security)' : ''}` : 'up to date' }
  if (i.state === 'refreshing' || i.lists === 'doing') return { mark: 'checking', text: 'refreshing package lists' }
  if (i.state === 'reading') return { mark: 'checking', text: 'reading what is pending' }
  return { mark: 'waiting', text: 'waiting' }
}

/** Rows grouped for display: busy, failed and slow ones stay visible; finished and waiting ones collapse. */
export function groupRows(p: UpdatesCheckProgress, now = Date.now()) {
  const slowKeys = new Set(summarize(p, now).slow.map(i => i.key))
  const visible = p.items.filter(i => busy(i) || i.state === 'failed' || i.state === 'skipped' || slowKeys.has(i.key))
  const vk = new Set(visible.map(i => i.key))
  // "Done" and "waiting" are counted in the current phase, as the headline counts them: while package lists are
  // refreshed a machine whose lists are done is done, not still waiting.
  const doneNow = (i: UpdatesCheckProgressItem) => p.phase === 'reading' ? finished(i) : (i.lists === 'done' || i.lists === 'na' || finished(i))
  return {
    visible, slowKeys,
    done: p.items.filter(i => !vk.has(i.key) && doneNow(i)),
    waiting: p.items.filter(i => !vk.has(i.key) && !doneNow(i)),
  }
}
