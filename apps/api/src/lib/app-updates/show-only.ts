// =============================================================================
//  HyperProx — Updates: programs HyperProx shows but does not update
//
//  Home Assistant, QNAP firmware, MikroTik RouterOS and ASUS firmware. Each card row says what is installed, what is
//  newest, what changed (when a source for the notes exists), and where to update it. There is deliberately no update
//  button: a router or a NAS that fails halfway cannot be repaired from the network it just took down, and Home Assistant
//  has an updater of its own that backs up first. The card says so in words, on the row.
//
//  Everything here is pure or takes its fetchers as arguments, so every source is tested with a pretend answer.
// =============================================================================

import type { AppReleaseNote, ShownUpdate } from '../plugin-host'
import { compareVersions, isVersion } from './versions'
import { cachedFetch, githubChanges, githubReleasesApi, githubReleasesPage, plainVersion } from './changelog'

export interface Fetchers { json(url: string): Promise<any>; text(url: string): Promise<string> }

const newer = (installed: string | null, latest: string | null): boolean => {
  const a = plainFull(installed), b = plainFull(latest)
  return !!a && !!b && compareVersions(b, a) > 0
}

/** `7.24.5 (stable)` / `2026.11.3` / `15.2` → a comparable version (two-part ones get a `.0`). */
export function plainFull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const m = /(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?/.exec(raw)
  if (!m) return null
  const v = `${m[1]}.${m[2]}.${m[3] ?? '0'}${m[4] ? `.${m[4]}` : ''}`
  return isVersion(v) ? v : null
}

// --- Home Assistant -------------------------------------------------------------------------------------------------

const HA_WHERE = 'Update it in Home Assistant: Settings, System, Updates. It takes a backup first and has its own roll back.'
const HA_WHY = 'Home Assistant has its own updater, which backs up before it updates, so HyperProx leaves it to that.'

export async function homeAssistantUpdates(states: unknown, baseUrl: string | null, f: Fetchers): Promise<ShownUpdate[]> {
  const list: any[] = Array.isArray(states) ? states : []
  const out: ShownUpdate[] = []
  for (const s of list) {
    if (typeof s?.entity_id !== 'string' || !s.entity_id.startsWith('update.')) continue
    const a = s.attributes ?? {}
    const installed = typeof a.installed_version === 'string' ? a.installed_version.slice(0, 40) : null
    const latest = typeof a.latest_version === 'string' ? a.latest_version.slice(0, 40) : null
    const name = String(a.title || a.friendly_name || s.entity_id).replace(/\s+update$/i, '').slice(0, 80)
    const release = typeof a.release_url === 'string' && /^https:\/\//.test(a.release_url) ? a.release_url : null
    const available = s.state === 'on'
    let notes: AppReleaseNote[] = []
    if (available && /home assistant core/i.test(name) && installed && plainFull(installed)) {
      try {
        const c = githubChanges(await cachedFetch(u => f.json(u), githubReleasesApi('home-assistant/core', 100)), plainVersion(installed) ?? installed)
        notes = c.notes
      } catch { /* the row says "No changelog available" with the link */ }
    }
    out.push({
      name, installed, latest, updateAvailable: available, notes, notesUrl: release ?? githubReleasesPage('home-assistant/core'),
      updateUrl: baseUrl ? `${baseUrl.replace(/\/+$/, '')}/config/updates` : null, updateLabel: 'Open Home Assistant updates',
      where: HA_WHERE, why: HA_WHY,
    })
  }
  // Core first, then the rest by name.
  return out.sort((x, y) => Number(/core/i.test(y.name)) - Number(/core/i.test(x.name)) || x.name.localeCompare(y.name))
}

// --- MikroTik RouterOS -----------------------------------------------------------------------------------------------------

export const ROUTEROS_NOTES = 'https://mikrotik.com/download/changelogs'
const ROS_WHERE = 'Update it in WinBox or WebFig: System, Packages, Check for Updates, then Download and Install. Take a backup and a export first; the router restarts and is offline for about a minute.'
const ROS_WHY = 'Router firmware is not updated from here: the update restarts the router that HyperProx and every guest reach the network through, and a failed one cannot be repaired from the network it took down.'

export function rosChannel(versionText: string): 'stable' | 'long-term' | 'testing' | 'development' {
  const m = /\((stable|long-term|testing|development)\)/.exec(versionText)
  return (m?.[1] as any) ?? 'stable'
}

/** The changelog blocks RouterOS publishes per version: `What's new in 7.25.2 (date):` then the lines. */
export function parseRosChangelog(text: string, version: string): AppReleaseNote | null {
  const m = new RegExp(`What's new in ${version.replace(/\./g, '\\.')}(?:\\s*\\([^)]*\\))?:?\\s*\\n([\\s\\S]*?)(?=\\nWhat's new in |$)`).exec(text)
  if (!m) return null
  return { version, url: `https://upgrade.mikrotik.com/routeros/${version}/CHANGELOG`, text: m[1].trim().slice(0, 4000) }
}

/** Versions to read the changelog of, newest first: the target, then each earlier patch of it, while newer than installed. */
export function rosCandidates(installed: string, latest: string, max = 8): string[] {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(latest)
  if (!m) return []
  const out: string[] = []
  for (let p = Number(m[3] ?? 0); p >= 0 && out.length < max; p--) {
    const v = p === 0 ? `${m[1]}.${m[2]}` : `${m[1]}.${m[2]}.${p}`
    const cmp = plainFull(v), inst = plainFull(installed)
    if (!cmp || !inst || compareVersions(cmp, inst) <= 0) break
    out.push(v)
  }
  return out
}

export async function routerOsUpdate(versionText: string, name: string, f: Fetchers): Promise<ShownUpdate> {
  const installed = plainFull(versionText)?.replace(/\.0$/, '') ?? null
  const ch = rosChannel(versionText)
  let latest: string | null = null
  try {
    const t = await cachedFetch(u => f.text(u), `https://upgrade.mikrotik.com/routeros/NEWESTa7.${ch === 'development' ? 'development' : ch}`)
    latest = /^(\d+\.\d+(?:\.\d+)?)/.exec(t.trim())?.[1] ?? null
  } catch { /* shown as "not checked" */ }
  const notes: AppReleaseNote[] = []
  if (installed && latest && newer(installed, latest)) {
    for (const v of rosCandidates(installed, latest)) {
      try {
        const n = parseRosChangelog(await cachedFetch(u => f.text(u), `https://upgrade.mikrotik.com/routeros/${v}/CHANGELOG`), v)
        if (n) notes.push(n)
      } catch { /* a version without a changelog file is skipped */ }
    }
  }
  return {
    name: `RouterOS on ${name}`, installed, latest, updateAvailable: newer(installed, latest), notes,
    notesUrl: ROUTEROS_NOTES, updateUrl: null, updateLabel: 'Update in WinBox or WebFig', where: ROS_WHERE, why: ROS_WHY,
  }
}

// --- QNAP and ASUS (the plug-ins already read the vendor's answer) -------------------------------------------------------------

const QNAP_WHY = 'NAS firmware is not updated from here: the NAS holds the backups and the media and restarts to install, and a failed update needs someone at the box.'
const QNAP_WHERE = 'Update it in the NAS: Control Panel, System, Firmware Update. Check the release notes first, and have a recent backup.'

export interface QnapRow { name: string; reading: { firmware: { version: string | null; build: string | null }; update: { available: boolean | null; version: string | null } } | null }

export function qnapUpdates(rows: QnapRow[]): ShownUpdate[] {
  return rows.filter(r => r.reading).map(r => {
    const fw = r.reading!.firmware
    const u = r.reading!.update
    return {
      name: `QNAP firmware on ${r.name}`, installed: [fw.version, fw.build].filter(Boolean).join(' build ') || null, latest: u.version ?? null,
      updateAvailable: u.available === true, notes: [], notesUrl: 'https://www.qnap.com/en/release-notes', updateUrl: null,
      updateLabel: 'Update in the NAS', where: QNAP_WHERE, why: QNAP_WHY,
      ...(u.available === null ? { unknown: 'The NAS did not say whether an update is waiting.' } : {}),
    }
  })
}

const ASUS_WHY = 'Router firmware is not updated from here: the update restarts the router, and a failed one cannot be repaired from the network it took down.'
const ASUS_WHERE = 'Update it in the router: Administration, Firmware Upgrade (or the ASUS Router app).'

export interface AsusRow { name: string; reading: { firmware: { version: string | null; flavour?: string | null }; update: { available: boolean | null; version: string | null } } | null }

export function asusUpdates(rows: AsusRow[]): ShownUpdate[] {
  return rows.filter(r => r.reading).map(r => {
    const fw = r.reading!.firmware
    const merlin = fw.flavour === 'merlin'
    return {
      name: `${merlin ? 'Asuswrt-Merlin' : 'ASUS firmware'} on ${r.name}`, installed: fw.version, latest: r.reading!.update.version ?? null,
      updateAvailable: r.reading!.update.available === true, notes: [],
      notesUrl: merlin ? 'https://www.asuswrt-merlin.net/changelog' : 'https://www.asus.com/support/download-center/', updateUrl: null,
      updateLabel: 'Update in the router', where: ASUS_WHERE, why: ASUS_WHY,
      ...(r.reading!.update.available === null ? { unknown: 'The router did not say whether an update is waiting.' } : {}),
    }
  })
}
