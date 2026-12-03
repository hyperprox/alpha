// =============================================================================
//  HyperProx — "Plex.tv identity": is plex.tv's record of your server really a server?
//
//  plex.tv keeps one device record per Plex client identifier. The server's identifier is its machine id. Anything
//  else that signs in to plex.tv with that same identifier overwrites the record: Home Assistant's built-in Plex
//  integration did exactly that once, and plex.tv then listed the server as a Home Assistant "controller". The Plex
//  website stopped listing the server and showed an empty home screen, while apps that had cached the server's
//  address kept working, so nothing looked wrong for days.
//
//  This file is the reading of plex.tv's answer. It is pure: it is given what plex.tv said and what the server
//  says its machine id is, and it says whether the record is right, in plain words. Everything plex.tv sends is
//  outside text and is cleaned before it is kept or shown.
// =============================================================================

export type ProblemCode = 'missing' | 'not_server' | 'wrong_product' | 'wrong_platform' | 'offline'

export interface IdentityRecord {
  name: string
  product: string
  platform: string
  productVersion: string
  provides: string
  presence: boolean
}

export interface IdentityProblem { code: ProblemCode; message: string }

export interface IdentityCheck {
  /** ok: plex.tv lists a server. problem: it does not. unknown: nothing could be told (Plex or plex.tv did not answer). */
  state: 'ok' | 'problem' | 'unknown'
  /** One plain sentence: what is wrong, or that nothing is. */
  headline: string
  problems: IdentityProblem[]
  record: IdentityRecord | null
  /** plex.tv's record says the platform is Home Assistant: Home Assistant's Plex integration wrote it. */
  homeAssistantClash: boolean
  checkedAt: number
}

/** Platforms a Plex *client* reports. A Plex Media Server reports its operating system (Linux, Windows, MacOSX, FreeBSD, a NAS). */
const CLIENT_PLATFORM = /(^|[^a-z])(home\s*assistant|hass|android|ios|iphone|ipad|tvos|apple\s*tv|roku|webos|tizen|chromecast|chrome|firefox|safari|edge|xbox|playstation|fire\s*tv|samsung|vizio|kodi|plexamp|windows\s*phone|web)([^a-z]|$)/i
const HOME_ASSISTANT = /home\s*[-_]?\s*assistant|(^|[^a-z])hass([^a-z]|$)/i

/** Outside text, made safe to keep and show: one line, no control characters, at most `max` characters. */
export function clean(v: unknown, max = 60): string {
  return (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
}

/** plex.tv's /api/v2/resources answer: a JSON array of devices. Anything else is an empty list. */
export function parseResources(text: string | unknown): unknown[] {
  let j: unknown = text
  if (typeof text === 'string') { try { j = JSON.parse(text) } catch { return [] } }
  return Array.isArray(j) ? j : []
}

function recordOf(r: any): IdentityRecord {
  return {
    name: clean(r?.name, 80), product: clean(r?.product), platform: clean(r?.platform), productVersion: clean(r?.productVersion, 40),
    provides: clean(r?.provides, 80), presence: r?.presence !== false && r?.presence !== 'false' && r?.presence !== 0,
  }
}

const providesServer = (provides: string) => provides.toLowerCase().split(',').map(x => x.trim()).includes('server')

/**
 * Is the entry plex.tv holds for this machine id a server? `resources` is plex.tv's list, `machineId` is what the
 * server itself says (/identity). The server is known to be up (it answered), so a record that says it is offline
 * is a problem too.
 */
export function assessIdentity(resources: unknown[], machineId: string, now: number): IdentityCheck {
  const mine = resources.filter((r: any) => r && typeof r === 'object' && String((r as any).clientIdentifier ?? '') === machineId)
  // plex.tv can list a server and a client under one identifier only by overwriting: the one that provides a server wins.
  const hit: any = mine.find((r: any) => providesServer(clean(r.provides, 80))) ?? mine[0]
  if (!hit) {
    const m = 'Plex.tv has no record of your server under this account, so the Plex website can\'t see it.'
    return { state: 'problem', headline: m, problems: [{ code: 'missing', message: m }], record: null, homeAssistantClash: false, checkedAt: now }
  }
  const record = recordOf(hit)
  const problems: IdentityProblem[] = []
  const clash = HOME_ASSISTANT.test(record.platform)
  if (CLIENT_PLATFORM.test(record.platform)) {
    problems.push({ code: 'wrong_platform', message: `Plex.tv thinks your server is a ${record.platform} remote, so the Plex website can't see it.` })
  }
  if (!providesServer(record.provides)) {
    problems.push({ code: 'not_server', message: `Plex.tv lists your server as "${record.provides || 'nothing'}" instead of a server, so the Plex website can't see it.` })
  }
  if (record.product.toLowerCase() !== 'plex media server') {
    problems.push({ code: 'wrong_product', message: `Plex.tv lists your server as "${record.product || 'an unnamed product'}", not Plex Media Server, so the Plex website can't see it.` })
  }
  if (!record.presence) {
    problems.push({ code: 'offline', message: 'Plex.tv says your server is offline, although it is running. The Plex website and remote streaming may not reach it.' })
  }
  if (!problems.length) return { state: 'ok', headline: 'Plex.tv lists your server correctly.', problems, record, homeAssistantClash: false, checkedAt: now }
  return { state: 'problem', headline: problems[0].message, problems, record, homeAssistantClash: clash, checkedAt: now }
}

export const unknownCheck = (why: string, now: number): IdentityCheck => ({
  state: 'unknown', headline: why, problems: [], record: null, homeAssistantClash: false, checkedAt: now,
})

// --- Home Assistant's side ---------------------------------------------------------------------------------------

export interface HaPlexEntry { entryId: string; title: string; source: string; state: string }

/**
 * Which of Home Assistant's Plex entries caused a clash. Only when plex.tv's record says the platform is Home Assistant;
 * then the entries whose title is the server's name. When none is named like the server but there is exactly one Plex
 * entry, that one. With several and no title match nothing is guessed: nothing is flagged, and the person is told.
 */
export function flaggedEntries(check: IdentityCheck, entries: HaPlexEntry[]): HaPlexEntry[] {
  if (check.state !== 'problem' || !check.homeAssistantClash) return []
  const name = check.record?.name.toLowerCase() ?? ''
  const named = name ? entries.filter(e => e.title.toLowerCase() === name) : []
  if (named.length) return named
  return entries.length === 1 ? entries : []
}

export const HA_NEXT_STEP = 'In Home Assistant: Add integration → Plex → sign in.'

// --- The alert -----------------------------------------------------------------------------------------------------

export interface AlertState { bad: number; firing: boolean }
export const emptyAlertState = (): AlertState => ({ bad: 0, firing: false })
/** Looks in a row that must show a problem before anyone is told: a restart or a plex.tv hiccup is not an incident. */
export const ALERT_AFTER = 2

/** One look's effect on the alert. `unknown` changes nothing: an unreadable look is neither a problem nor an all-clear. */
export function alertStep(s: AlertState, state: IdentityCheck['state']): { next: AlertState; fire: boolean; clear: boolean } {
  if (state === 'unknown') return { next: s, fire: false, clear: false }
  if (state === 'ok') return { next: emptyAlertState(), fire: false, clear: s.firing }
  const bad = s.bad + 1
  const fire = !s.firing && bad >= ALERT_AFTER
  return { next: { bad, firing: s.firing || fire }, fire, clear: false }
}
