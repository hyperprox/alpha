// =============================================================================
//  HyperProx — Storage space: the words (pure; the page is components/storage/SpaceView.tsx)
// =============================================================================

export interface SourceRead { ok: boolean; at: number; error?: string }

/** "about 12 min", "about 3 h", "under a minute": how long until something finishes. */
export function etaText(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 'a while'
  if (seconds < 90) return 'under 2 min'
  const m = Math.round(seconds / 60)
  if (m < 90) return `about ${m} min`
  const h = seconds / 3600
  return h < 36 ? `about ${Math.round(h)} h` : `about ${Math.round(h / 24)} days`
}

/** "read 12:03:21", with seconds, so a figure never looks fresher than it is. */
export function readTime(ms: number | null | undefined): string {
  if (!ms) return 'not read'
  return `read ${new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
}

export function ageText(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return 'unknown'
  const d = Math.max(0, now - ms)
  if (d < 3600_000) return `${Math.max(1, Math.round(d / 60_000))} min ago`
  if (d < 48 * 3600_000) return `${Math.round(d / 3600_000)} h ago`
  return `${Math.round(d / 86_400_000)} days ago`
}

export interface PurgeLike { draining: boolean; pendingBytes: number; etaSeconds: number | null; progress: number | null; stalled: boolean }

/** The line that explains why the used figure is still falling. */
export function purgeLine(p: PurgeLike, fmt: (n: number) => string): string {
  if (p.stalled) return `About ${fmt(p.pendingBytes)} is waiting to be released, but nothing has moved for 10 minutes.`
  if (!p.draining) return 'Nothing is waiting to be released.'
  return `About ${fmt(p.pendingBytes)} is still being released, ${p.etaSeconds !== null ? `${etaText(p.etaSeconds)} left` : 'time left unknown'}. The used figure drops as it goes.`
}

export function cleanText(days: number | null): string {
  if (days === null) return 'clean-up not set'
  return days <= 0 ? 'never cleaned automatically' : `cleans itself after ${days} day${days === 1 ? '' : 's'}`
}

export const SECTION_IDS = ['purge', 'bins', 'folders', 'pools', 'activity'] as const
export type SectionId = typeof SECTION_IDS[number]
export const sectionDomId = (s: string) => `space-${s}`

/** A pool's share bar colour word from Ceph's own levels. */
export const levelTone = (l: string): 'good' | 'warn' | 'crit' => (l === 'crit' ? 'crit' : l === 'warn' || l === 'near' ? 'warn' : 'good')
