// =============================================================================
//  HyperProx — the Catalogue sync: new, changed and withdrawn templates, noticed without anyone looking
//
//  Once a day (low priority) it asks a node to refresh Proxmox's appliance list (`pveam update`), reads the list, and
//  compares it with what it saw last time. New TurnKey appliances and official base templates need nothing more: the
//  Catalogue's tiles are built from that same list, so a new one appears by itself, with the name, description, home page
//  and version TurnKey publishes, and the general TurnKey panel. A newer version updates the tile. One that is gone is
//  marked "no longer offered" here and never touched on a guest that was made from it. The run writes a short "What's
//  new" note, sends a notification for a big addition, and re-ranks the shortlist of apps that deserve a plug-in.
//  A run that fails raises an alert (and clears it on the next good one): it is never silent.
//
//  `Source` is the seam for future collections (the disabled community source): anything that can list entries in the
//  same shape plugs in beside Proxmox's own list.
// =============================================================================

import { ctTileOf, type AplInfo } from './model'
import { PLUGIN_FIT, POPULAR } from '../turnkey/model'

export interface Seen {
  key: string; package: string; template: string; name: string; version: string; section: 'system' | 'turnkey' | 'mail'
  headline: string; description: string; infopage?: string; arch: string; source: string
  firstSeen: string; removedAt?: string
}
export type Snapshot = Record<string, Seen>
export interface Note { at: string; kind: 'new' | 'updated' | 'removed'; section: Seen['section']; text: string }
export interface SyncState { snapshot: Snapshot | null; notes: Note[]; lastRun: string | null; lastOk: string | null; lastError: string | null; shortlist: string[] }
export const EMPTY_STATE: SyncState = { snapshot: null, notes: [], lastRun: null, lastOk: null, lastError: null, shortlist: [] }
export const NOTE_CAP = 40
export const DAY_MS = 24 * 60 * 60_000
export const BIG_ADDITION = 3

/** A source of entries. Proxmox's own list is the only one today; a community collection would be another. */
export interface Source { id: string; read(): Promise<AplInfo[]> }

const pkgOf = (a: AplInfo) => String(a.package ?? String(a.template ?? '').split('_')[0])

/** Entries of a list, keyed by package and CPU architecture: one entry per appliance, whatever its file version. */
export function entriesOf(list: AplInfo[], source: string, now: string): Snapshot {
  const out: Snapshot = {}
  for (const a of Array.isArray(list) ? list : []) {
    if (a?.type && a.type !== 'lxc') continue
    const t = ctTileOf(a)
    if (!t) continue
    const key = `${source}:${pkgOf(a)}:${t.arch}`
    out[key] = { key, package: pkgOf(a), template: t.template, name: t.name, version: t.version, section: t.section, headline: t.headline.slice(0, 160), description: t.description.slice(0, 400), ...(t.infopage ? { infopage: t.infopage } : {}), arch: t.arch, source, firstSeen: now }
  }
  return out
}

export interface Diff { next: Snapshot; added: Seen[]; updated: Array<{ from: Seen; to: Seen }>; removed: Seen[]; baseline: boolean }

/** Compare. The first run only records a baseline (everything would otherwise be "new"). Removed entries stay in the
 *  snapshot with removedAt, so a withdrawn appliance is remembered and a returning one is not announced twice. */
export function diff(prev: Snapshot | null, cur: Snapshot, now: string, sources: string[]): Diff {
  if (!prev) return { next: cur, added: [], updated: [], removed: [], baseline: true }
  const next: Snapshot = {}
  const added: Seen[] = [], updated: Diff['updated'] = [], removed: Seen[] = []
  for (const [k, c] of Object.entries(cur)) {
    const p = prev[k]
    if (!p) { next[k] = c; added.push(c); continue }
    next[k] = { ...c, firstSeen: p.firstSeen }
    if (p.removedAt) added.push(next[k])
    else if (p.template !== c.template || p.version !== c.version) updated.push({ from: p, to: next[k] })
  }
  for (const [k, p] of Object.entries(prev)) {
    if (cur[k]) continue
    // A source that was not read this time (a failure) is not a withdrawal.
    if (!sources.includes(p.source)) { next[k] = p; continue }
    if (p.removedAt) next[k] = p
    else { next[k] = { ...p, removedAt: now }; removed.push(next[k]) }
  }
  return { next, added, updated, removed, baseline: false }
}

export function notesOf(d: Diff, now: string): Note[] {
  const n: Note[] = []
  const word = (s: Seen) => `${s.name}${s.section === 'turnkey' ? ' (TurnKey)' : ''}`
  for (const s of d.added) n.push({ at: now, kind: 'new', section: s.section, text: `New: ${word(s)}${s.version ? ` ${s.version}` : ''}.` })
  for (const u of d.updated) n.push({ at: now, kind: 'updated', section: u.to.section, text: `Updated: ${word(u.to)} ${u.from.version} to ${u.to.version}.` })
  for (const s of d.removed) n.push({ at: now, kind: 'removed', section: s.section, text: `No longer offered: ${word(s)}. Guests made from it are not touched.` })
  return n
}

/** Appliances worth a full plug-in next, from what the Catalogue offers now: most requested first, then the usual
 *  favourites, then the rest alphabetically. Only appliances without a plug-in. */
export function rankShortlist(snapshot: Snapshot | null, votes: Map<string, number>, n = 10): string[] {
  const pkgs = [...new Set(Object.values(snapshot ?? {}).filter(s => s.section === 'turnkey' && !s.removedAt).map(s => s.package.replace(/^turnkey-/, '')))].filter(p => !PLUGIN_FIT[p])
  const rank = (p: string) => { const i = POPULAR.indexOf(p); return i < 0 ? 999 : i }
  return pkgs.sort((a, b) => (votes.get(b) ?? 0) - (votes.get(a) ?? 0) || rank(a) - rank(b) || a.localeCompare(b)).slice(0, n)
}

export interface SyncDeps {
  load(): Promise<SyncState>
  save(s: SyncState): Promise<void>
  /** Ask a node to refresh Proxmox's list (pveam update). A failure is reported, and the list is still read. */
  refresh(): Promise<void>
  sources(): Source[]
  votes(): Promise<Map<string, number>>
  publish(e: { type: string; severity: 'info' | 'warning'; title: string; lines?: string[]; link?: string; where?: string; fingerprint?: string; resolved?: boolean }): Promise<void>
  now(): Date
  log?(m: string, level?: 'warn' | 'error'): void
}

export async function runSync(d: SyncDeps): Promise<{ ok: boolean; notes: Note[]; error?: string }> {
  const state = await d.load()
  const now = d.now().toISOString()
  const warns: string[] = []
  try {
    await d.refresh().catch(e => { warns.push(`pveam update did not run (${String(e?.message ?? e).slice(0, 120)}); the list Proxmox already has was read`) })
    let cur: Snapshot = {}
    const read: string[] = []
    for (const s of d.sources()) { cur = { ...cur, ...entriesOf(await s.read(), s.id, now) }; read.push(s.id) }
    if (!Object.keys(cur).length) throw new Error('Proxmox returned an empty appliance list')
    const df = diff(state.snapshot, cur, now, read)
    const notes = notesOf(df, now)
    const votes = await d.votes().catch(() => new Map<string, number>())
    await d.save({ snapshot: df.next, notes: [...notes, ...state.notes].slice(0, NOTE_CAP), lastRun: now, lastOk: now, lastError: warns.length ? warns.join('; ') : null, shortlist: rankShortlist(df.next, votes) })
    if (df.added.length >= BIG_ADDITION) {
      await d.publish({ type: 'catalogue.new', severity: 'info', title: `${df.added.length} new templates in the Catalogue`, lines: df.added.slice(0, 8).map(s => s.name), link: '/catalogue#turnkey', where: 'Catalogue' }).catch(() => undefined)
    }
    if (state.lastError || warns.length) {
      await d.publish(warns.length
        ? { type: 'catalogue.sync', severity: 'warning', title: 'Catalogue sync ran with a problem', lines: warns, where: 'Catalogue', fingerprint: 'catalogue.sync' }
        : { type: 'catalogue.sync', severity: 'info', title: 'Catalogue sync is working again', where: 'Catalogue', fingerprint: 'catalogue.sync', resolved: true }).catch(() => undefined)
    }
    return { ok: true, notes }
  } catch (e: any) {
    const error = String(e?.message ?? e).slice(0, 200)
    await d.save({ ...state, lastRun: now, lastError: error }).catch(() => undefined)
    await d.publish({ type: 'catalogue.sync', severity: 'warning', title: 'The Catalogue could not check for new templates', lines: [error], where: 'Catalogue', fingerprint: 'catalogue.sync' }).catch(() => undefined)
    d.log?.(`[catalogue-sync] ${error}`, 'warn')
    return { ok: false, notes: [], error }
  }
}

/** Runs the sync when a day has passed since the last run. Checked every hour; the first look is ten minutes after start. */
export function startSchedule(d: SyncDeps, opts: { checkMs?: number; firstMs?: number } = {}): { stop(): void; tick(): Promise<void> } {
  const tick = async () => {
    const s = await d.load().catch(() => null)
    if (!s) return
    if (s.lastRun && d.now().getTime() - Date.parse(s.lastRun) < DAY_MS) return
    await runSync(d)
  }
  const first = setTimeout(() => void tick(), opts.firstMs ?? 10 * 60_000)
  const every = setInterval(() => void tick(), opts.checkMs ?? 60 * 60_000)
  first.unref?.(); every.unref?.()
  return { stop: () => { clearTimeout(first); clearInterval(every) }, tick }
}
