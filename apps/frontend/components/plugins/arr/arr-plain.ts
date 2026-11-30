// =============================================================================
//  HyperProx — Arr Stack, the queue in plain words: the page's pure helpers
//
//  The shapes the queue route answers under `plain` (lib/arr-queue/plain.ts on the API), and the few words the page
//  builds from them. The summary sentence and every count come from the server, so the dashboard tile, the header and
//  the Advanced tab quote the same reading. No React and no fetching here, so it is tested by plain calls.
// =============================================================================

export type LiveState = 'downloading' | 'waiting' | 'paused' | 'stuck' | 'problem' | 'done'
export type ItemKind = 'show' | 'film' | 'artist'
export type Instance = 'sonarr' | 'radarr' | 'lidarr'
export type Problem = 'failed' | 'blocked' | 'incomplete' | 'sample' | 'stalled' | 'warning'

export interface PlainDownload {
  id: string; state: LiveState; text: string; progress: number; size: number; sizeLeft: number; episodes: number; problem: Problem | null; torrent: boolean
}
export interface PlainChild { key: string; label: string; state: LiveState; text: string; progress: number; sizeLeft: number; downloads: PlainDownload[] }
export interface PlainItem {
  key: string; kind: ItemKind; instance: Instance; title: string; detail: string; order: number; state: LiveState; text: string; line: number | null
  progress: number; sizeLeft: number; etaSec: number | null; problem: Problem | null
  downloadIds: string[]; problemIds: string[]; torrentIds: string[]; children: PlainChild[]
}
export interface NeedItem {
  key: string; kind: ItemKind; instance: Instance; title: string; severity: 'bad' | 'warn'; what: string
  problemIds: string[]; retryIds: string[]; blocked: boolean
}
export interface PlainSummary {
  shows: number; films: number; artists: number; downloading: number; waiting: number; stuck: number; requestsStuck: number; done: number
  sizeLeft: number; speedBps: number | null; text: string; unit: string
}
/** A torrent in qBittorrent that no Arr queue lists. */
export interface UnownedTorrent { hash: string; name: string; progress: number; size: number }
export interface PlainData { summary: PlainSummary; items: PlainItem[]; needs: NeedItem[]; unowned?: UnownedTorrent[] }

// ── "Remove…": three plain ways to give up on a download ────────────────────────────────────────────────

export type RemoveChoice = 'another' | 'stop' | 'just'
export interface RemoveOption { choice: RemoveChoice; label: string; hint: string; go: string }

/** The sheet's options, in order. `instance` words the hint ("episode", "film", "album"). */
export function removeOptions(instance: Instance): RemoveOption[] {
  const thing = instance === 'sonarr' ? 'episode' : instance === 'lidarr' ? 'album' : 'film'
  return [
    { choice: 'another', label: 'Try a different copy', go: 'Remove and try another', hint: `Removes this download, blocks this release and looks for another copy of the ${thing}.` },
    { choice: 'stop', label: 'Remove and stop looking', go: 'Remove and stop looking', hint: `I changed my mind: removes this download, blocks the release and stops monitoring the ${thing}, so nothing is searched for it again. Files already in your library are not deleted.` },
    { choice: 'just', label: 'Just remove the download', go: 'Remove the download', hint: 'Removes it from the download client only. The release is not blocked, so it may be grabbed again.' },
  ]
}

/** The confirm message for one choice, shown before anything is removed. */
export function removeConfirm(choice: RemoveChoice, instance: Instance, count: number): string {
  const what = count === 1 ? 'this download' : `these ${count} downloads`
  const thing = instance === 'sonarr' ? 'episode' : instance === 'lidarr' ? 'album' : 'film'
  const base = `This removes ${what} from the download client and the queue.`
  if (choice === 'another') return `${base} The release is blocked and another copy of the ${thing} is searched for.`
  if (choice === 'stop') return `${base} The release is blocked and the ${thing} is set to not monitored, so it is not searched for again. Files already in your library are not deleted.`
  return `${base} The release is not blocked, so it may be grabbed again. Files already in your library are not deleted.`
}

/** The request each choice sends (the server turns it into the queue call, and re-reads the queue itself). */
export function removeRequests(choice: RemoveChoice, instance: Instance, downloadIds: string[]): Array<{ action: 'remove-choice'; instance: Instance; downloadIds: string[]; choice: RemoveChoice }> {
  const out: Array<{ action: 'remove-choice'; instance: Instance; downloadIds: string[]; choice: RemoveChoice }> = []
  for (let i = 0; i < downloadIds.length; i += 50) out.push({ action: 'remove-choice', instance, downloadIds: downloadIds.slice(i, i + 50), choice })
  return out
}


/** "Show", "Film", "Artist": what one row is, in a word. */
export const KIND_WORD: Record<ItemKind, string> = { show: 'Show', film: 'Film', artist: 'Artist' }

/**
 * The count on the "Needs you" tab and in the header: everything the server counted (stuck downloads, failed requests,
 * faults in Seerr's links) plus finished downloads this page found that cannot be filed (read by the page on its own).
 */
export function needsCount(p: PlainData | null | undefined, unfiled = 0, other = 0): number {
  return (p?.summary.stuck ?? 0) + unfiled + other
}

/**
 * Faults that live outside the queue: the VPN, an app that is not answering, indexers that fail. The Advanced tab shows
 * them in full; "Needs you" lists them too so the badge and "All good" never contradict it.
 */
export interface OtherNeed { key: string; title: string; what: string }
export function otherNeeds(v: { services: Array<{ name: string; up: boolean }>; indexers: Array<{ name: string; state: string }> } | null | undefined, vpnProblems: number): OtherNeed[] {
  const out: OtherNeed[] = []
  for (const sv of v?.services ?? []) if (!sv.up) out.push({ key: `svc:${sv.name}`, title: `${sv.name} is not answering`, what: 'Its queue and health are missing until it answers again. Check that it is running; Advanced shows the detail.' })
  const failing = (v?.indexers ?? []).filter(i => i.state === 'failing')
  if (failing.length) out.push({ key: 'indexers', title: `${failing.length} ${failing.length === 1 ? 'indexer is' : 'indexers are'} failing`, what: `${failing.map(i => i.name).join(', ')}. Searches that depend on ${failing.length === 1 ? 'it' : 'them'} find nothing. Advanced shows the detail.` })
  if (vpnProblems > 0) out.push({ key: 'vpn', title: `The VPN has ${vpnProblems === 1 ? 'a problem' : `${vpnProblems} problems`}`, what: 'Downloads may be paused or unprotected until it is fixed.' })
  return out
}

/** The summary line, with unfiled finished downloads added to the stuck count the same way the tab does. */
export function summaryLine(p: PlainData | null | undefined, unfiled = 0, other = 0): string {
  if (!p) return 'Reading the queue…'
  unfiled += other
  if (!unfiled) return p.summary.text
  const t = p.summary.text
  const n = p.summary.stuck + unfiled
  return /nothing stuck$/.test(t) ? t.replace(/nothing stuck$/, `${n} stuck`) : /\d+ stuck$/.test(t) ? t.replace(/\d+ stuck$/, `${n} stuck`) : `${t} · ${n} stuck`
}

/** A queue row's state as a dot colour name. */
export function toneOf(s: LiveState): 'good' | 'accent' | 'warn' | 'bad' | 'dim' {
  return s === 'downloading' ? 'accent' : s === 'done' ? 'good' : s === 'problem' ? 'bad' : s === 'stuck' ? 'warn' : 'dim'
}

/** Which of an item's downloads can be searched for in the release list ("Find better copy"): only a real download id. */
export function findableId(it: Pick<PlainItem, 'downloadIds'>): string | null {
  return it.downloadIds.length === 1 && /^d:[\x21-\x7e]{1,200}$/.test(it.downloadIds[0]) ? it.downloadIds[0] : null
}

/** Sizes as the dashboard tile writes them (decimal): "1.9 GB", "791 MB". */
export function sizeWord(bytes: number): string {
  const v = Number(bytes)
  if (!Number.isFinite(v) || v <= 0) return '0 B'
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)} TB`
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} GB`
  if (v >= 1e6) return `${(v / 1e6).toFixed(0)} MB`
  return `${Math.max(1, Math.round(v / 1e3))} KB`
}

/** "1.9 GB left", for a row; empty when nothing is left. */
export const leftWord = (bytes: number): string => (bytes > 0 ? `${sizeWord(bytes)} left` : '')

/** "2 downloads", "1 download". */
export const downloadsWord = (n: number) => `${n} ${n === 1 ? 'download' : 'downloads'}`
