// =============================================================================
//  HyperProx — Updates: starting a run while the daily check is reading
//
//  A person's run takes precedence over the check: it stops at the next machine, keeping what it read. A run that only
//  updates apps does not touch what the check reads (package lists, pending packages), so it does not stop the check at all,
//  unless the check is reading one of those very guests right now. When the check has not let go within the wait, the
//  answer is "queued", never "try again later": the page asks again by itself and the run starts the moment it can.
// =============================================================================

import { parseTargetId } from './targets'

export interface CheckLike { running: boolean; readingKeys(): string[]; abort(reason: string): void; idle(): Promise<void> }

/** The guests of a selection that is only apps (and their config fixes); null when it holds anything else, or is the whole run. */
export function appOnlyGuests(select: string[] | null | undefined): number[] | null {
  if (!select?.length) return null
  const parsed = select.map(parseTargetId)
  if (!parsed.every(t => t && (t.kind === 'app' || t.kind === 'app-fix'))) return null
  return [...new Set(parsed.map(t => (t as { vmid: number }).vmid))]
}

export async function yieldToCheck(checker: CheckLike, onlyGuests?: number[] | null, waitMs = 60_000): Promise<'go' | 'queued'> {
  if (!checker.running) return 'go'
  if (onlyGuests?.length) {
    const reading = new Set(checker.readingKeys())
    if (!onlyGuests.some(v => reading.has(`guest:${v}`))) return 'go'
  }
  checker.abort('an Updates run was started')
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([checker.idle(), new Promise(r => { timer = setTimeout(r, waitMs) })])
  clearTimeout(timer)
  return checker.running ? 'queued' : 'go'
}
