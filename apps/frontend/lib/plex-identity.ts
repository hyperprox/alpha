// =============================================================================
//  Plex.tv identity: what the page says (pure, so it is tested without a browser). The API decides every fact
//  (routes/plex-identity.ts); this only words them.
// =============================================================================

export interface IdentityProblem { code: string; message: string }
export interface IdentityJobView {
  mode: 'now' | 'idle'
  phase: 'waiting-idle' | 'restarting' | 'settling' | 'done'
  watching?: number | null
  removed?: string[]
  result?: { fixed: boolean; message: string }
}
export interface IdentityData {
  configured: boolean
  check: { state: 'ok' | 'problem' | 'unknown'; headline: string; problems: IdentityProblem[]; homeAssistantClash: boolean; record: { name: string; platform: string; product: string; provides: string; productVersion: string; presence: boolean } | null } | null
  watching: { count: number; people: Array<{ user: string; title: string }> } | null
  job: IdentityJobView | null
  ha: { entries: Array<{ entryId: string; title: string; state: string; flagged: boolean }>; clash: boolean; canRepair: boolean; message: string; nextStep: string } | null
}

/** Who is watching, in a sentence. People's names only when the API sent them (operators and up). */
export function watchingText(w: IdentityData['watching']): string {
  if (!w) return 'HyperProx could not check who is watching.'
  if (!w.count) return 'Nobody is watching right now.'
  const names = w.people.slice(0, 4).map(p => `${p.user} (${p.title})`).join(', ')
  const more = w.count - Math.min(4, w.people.length)
  return `${w.count} ${w.count === 1 ? 'person is' : 'people are'} watching right now${names ? `: ${names}${more > 0 ? ` and ${more} more` : ''}` : ''}. A restart stops their streams for a minute or two.`
}

/** The running fix, in a sentence; null when there is none to show. */
export function jobText(j: IdentityJobView | null): string | null {
  if (!j) return null
  if (j.phase === 'waiting-idle') return j.watching ? `Waiting until nobody is watching (${j.watching} watching now). Plex is restarted by itself the moment that happens; this gives up after 6 hours.` : 'Waiting until nobody is watching. Plex is restarted by itself the moment that happens; this gives up after 6 hours.'
  if (j.phase === 'restarting') return 'Restarting Plex…'
  if (j.phase === 'settling') return 'Plex is back. Giving it a minute to register with plex.tv, then checking its record…'
  return j.result?.message ?? null
}

/** The Plex card: nothing when Plex is not set up; a one-line all-clear; or the problem and its button. */
export type PlexCard = { kind: 'hidden' } | { kind: 'ok'; text: string } | { kind: 'unknown'; text: string } | { kind: 'problem'; text: string; details: string[] }
export function plexCard(d: IdentityData | null): PlexCard {
  if (!d || !d.configured || !d.check) return { kind: 'hidden' }
  const c = d.check
  if (c.state === 'ok') return { kind: 'ok', text: c.headline }
  if (c.state === 'unknown') return { kind: 'unknown', text: c.headline }
  const r = c.record
  const details = r ? [`plex.tv says: ${r.product || 'no product'} on ${r.platform || 'no platform'}${r.productVersion ? ` ${r.productVersion}` : ''}, provides "${r.provides || 'nothing'}"${r.presence ? '' : ', offline'}.`] : []
  return { kind: 'problem', text: c.headline, details }
}

/** The Home Assistant card: only for someone who may see the house (the API sends `ha` to operators and up). */
export type HomeCard = { kind: 'hidden' } | { kind: 'ok'; text: string } | { kind: 'problem'; text: string; canRepair: boolean; entries: string[]; nextStep: string }
export function homeCard(d: IdentityData | null): HomeCard {
  if (!d || !d.ha || !d.configured) return { kind: 'hidden' }
  if (!d.ha.clash) return d.ha.entries.length || d.ha.message ? { kind: 'ok', text: d.ha.message } : { kind: 'hidden' }
  return { kind: 'problem', text: d.ha.message, canRepair: d.ha.canRepair, entries: d.ha.entries.filter(e => e.flagged).map(e => e.title), nextStep: d.ha.nextStep }
}
