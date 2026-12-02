// The lines of the "Updates finished" message that come from the items of a run (a guest, a node, one app), so an
// app update reads the same as a package update: how many items, what was updated, and for each that failed what and why.

import type { UpdatesItemOutcome } from '@hyperprox/types'

/** The first sentences of a reason, short enough for a chat message (at most `max` characters). */
export function shortReason(reason: string | null | undefined, max = 300): string {
  const text = String(reason ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return 'no reason was recorded'
  const out: string[] = []
  let len = 0
  for (const s of text.split(/(?<=\.)\s+(?=[A-Z])/)) {
    if (out.length >= 2 || (out.length && len + s.length > max)) break
    out.push(s); len += s.length + 1
  }
  const joined = out.join(' ')
  return (joined.length > max ? `${joined.slice(0, max - 3)}...` : joined).replace(/\.$/, '')
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/**
 * "1 of 3 items updated, 1 failed, 1 skipped." then "Updated: …" (or "Nothing was updated.") and one
 * "Failed: <item>: <why>." line per failed item. Items counted, not steps.
 */
export function itemLines(items: UpdatesItemOutcome[]): string[] {
  const ok = items.filter(i => i.status === 'ok')
  const failed = items.filter(i => i.status === 'failed')
  const skipped = items.filter(i => i.status === 'skipped')
  const parts = [`${ok.length} of ${plural(items.length, 'item')} updated`, ...(failed.length ? [`${failed.length} failed`] : []), ...(skipped.length ? [`${skipped.length} skipped`] : [])]
  return [
    `${parts.join(', ')}.`,
    ok.length ? `Updated: ${ok.map(i => i.label).join('; ')}.` : 'Nothing was updated.',
    ...failed.map(i => `Failed: ${i.label}: ${shortReason(i.reason)}.`),
  ]
}
