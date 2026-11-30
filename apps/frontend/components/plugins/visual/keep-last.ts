// A failed background read must not throw away the last good one: the pages keep the old reading under the new error.

type Answer = { ok: boolean; reading?: unknown; error?: string; held?: boolean }

/** The next answer, unless it failed and an earlier good reading exists: then keep that reading under the new error. */
export function keepLast<T extends Answer>(prev: T | null, next: T): T {
  if (next.ok || !prev?.reading) return next
  return { ...next, reading: prev.reading }
}

/** How old a reading is, in words. */
export function readAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  return `${Math.round(s / 3600)} h ago`
}
