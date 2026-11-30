// =============================================================================
//  HyperProx — Jellyfin plug-in service: fixes, the library and the safe clear-out
//
//  Jellyfin's own delete is NEVER used: removal goes through the Arr app that owns the item (matched by TMDb or TVDB
//  id, never by title), or, for an extra copy of a film nothing owns, through the same one-file host delete the Plex
//  Library uses (it re-checks every rule on the node). The shared engine (lib/plex-remove/engine.ts) runs the plan:
//  audit before and after each item, read back, one item at a time. Nothing playing right now is removed.
// =============================================================================

import { getSettings, pluginEndpointClient, type CoreEndpointClient } from '../plugin-host'
import { PreviewStore, executePlan, type EngineDeps, type ItemResult, type Plan, type PlanItem } from '../plex-remove/engine'
import { mapToHost, type HostDeleteStep } from '../plex-remove/host-delete'
import { duplicateMovies, ffmpegFailures, libraryRows, neverWatched, scanTask, virtualFolders, type JfRow } from './logic'
import { pbsSetupNodeRunner } from '../pbs/setup-deps'

const SCOPE = 'jellyfin-library'
const GUEST = /^([A-Za-z0-9-]{1,63}):(\d{3,9})$/

export interface JfFixDeps {
  settings(): Promise<Record<string, string>>
  nodeRun(node: string, script: string, ms: number): Promise<{ code: number; output: string }>
  client(): Promise<CoreEndpointClient | null>
}

export const realFixDeps = (): JfFixDeps => ({
  settings: () => getSettings('jellyfin').catch(() => ({} as Record<string, string>)),
  nodeRun: pbsSetupNodeRunner,
  // Loaded when used: the plug-in list imports the Jellyfin plug-in, which imports this file.
  client: async () => { const p = (await import('../../plugins')).findPlugin('jellyfin'); return p ? pluginEndpointClient(p, 'default') : null },
})

/** "node:ctid" from the plug-in's settings, or null. */
export function guestOf(s: Record<string, string>): { node: string; vmid: number } | null {
  const m = GUEST.exec((s.jellyfin_guest ?? '').trim())
  return m ? { node: m[1], vmid: Number(m[2]) } : null
}

let failCache = { at: 0, lines: [] as string[] }
/** The last real ffmpeg failures in Jellyfin's newest transcode log (read in the guest), cached a minute. */
export async function readTranscodeFailures(d: JfFixDeps = realFixDeps()): Promise<string[]> {
  if (Date.now() - failCache.at < 60_000) return failCache.lines
  const g = guestOf(await d.settings())
  let lines: string[] = []
  if (g) {
    const r = await d.nodeRun(g.node, `pct exec ${g.vmid} -- bash -c 'F=$(ls -t /opt/app/config/log/FFmpeg.Transcode-*.log 2>/dev/null | head -1); [ -n "$F" ] && [ $(( $(date +%s) - $(stat -c %Y "$F") )) -lt 86400 ] && tail -c 20000 "$F"'`, 30_000).catch(() => null)
    if (r) lines = ffmpegFailures(r.output)
  }
  failCache = { at: Date.now(), lines }
  return lines
}

/** Fix: stop a stuck scan and start a new one. Read back: the scan is running (or has finished) afterwards. */
export async function rescan(d: JfFixDeps = realFixDeps()): Promise<string> {
  const c = await d.client()
  if (!c || !c.post) throw new Error('Jellyfin is not connected.')
  const t = scanTask(await c.get('/ScheduledTasks'))
  if (t.running && t.id) await c.delete(`/ScheduledTasks/Running/${encodeURIComponent(t.id)}`, 15_000).catch(() => null)
  await c.post('/Library/Refresh', {}, 20_000)
  return 'The stuck scan was stopped and a new scan has started.'
}

/** Fix: restart Jellyfin in its guest, then wait for it to answer. */
export async function restart(d: JfFixDeps = realFixDeps(), wait: (ms: number) => Promise<unknown> = ms => new Promise(r => setTimeout(r, ms))): Promise<string> {
  const g = guestOf(await d.settings())
  if (!g) throw new Error('HyperProx does not know where Jellyfin runs. Fill in "Where it runs" in the plug-in settings (node:container-id).')
  const r = await d.nodeRun(g.node, `pct exec ${g.vmid} -- bash -c 'cd /opt/app && docker compose restart jellyfin'`, 120_000)
  if (r.code !== 0) throw new Error('The restart did not work; check the container from its console.')
  const c = await d.client()
  for (let i = 0; i < 24; i++) {
    await wait(5_000)
    if (c && await c.get('/System/Info').then(() => true, () => false)) return 'Jellyfin was restarted and answers again.'
  }
  throw new Error('Jellyfin was restarted but does not answer yet. Give it a minute, then check the container.')
}

// ── Library ──────────────────────────────────────────────────────────────

export interface LibraryView {
  libraries: Array<{ name: string; type: string; count: number }>
  neverWatched: Array<Pick<JfRow, 'id' | 'title' | 'year' | 'kind' | 'library' | 'addedAt' | 'sizeBytes'>>
  duplicates: Array<Array<Pick<JfRow, 'id' | 'title' | 'year' | 'library' | 'sizeBytes' | 'path'>>>
  totalBytes: number
}

const FIELDS = 'Path,ProviderIds,DateCreated,MediaSources,ProductionYear'

/** Everything the Library tab shows, read from Jellyfin as the administrator. Capped, so a huge library stays fast. */
export async function readLibrary(d: JfFixDeps = realFixDeps(), now = Date.now()): Promise<LibraryView> {
  const c = await d.client(); const s = await d.settings()
  if (!c) throw new Error('Jellyfin is not connected.')
  const users: any[] = await c.get('/Users')
  const admin = users.find(u => u?.Policy?.IsAdministrator) ?? users[0]
  if (!admin?.Id) throw new Error('Jellyfin lists no user to read play marks as.')
  const rows: JfRow[] = []
  const libs: LibraryView['libraries'] = []
  for (const f of virtualFolders(await c.get('/Library/VirtualFolders'))) {
    if (!['movies', 'tvshows'].includes(f.type)) { libs.push({ name: f.name, type: f.type, count: 0 }); continue }
    const body = await c.get(`/Items?ParentId=${encodeURIComponent(f.id)}&UserId=${encodeURIComponent(admin.Id)}&Recursive=true&IncludeItemTypes=Movie,Series&Fields=${FIELDS}&Limit=5000`, 60_000)
    const r = libraryRows(body?.Items, f.name)
    libs.push({ name: f.name, type: f.type, count: n(body?.TotalRecordCount) || r.length }); rows.push(...r)
  }
  const months = Math.max(1, Number(s.never_min_months) || 6)
  const pick = (r: JfRow) => ({ id: r.id, title: r.title, year: r.year, kind: r.kind, library: r.library, addedAt: r.addedAt, sizeBytes: r.sizeBytes })
  return {
    libraries: libs,
    neverWatched: neverWatched(rows, now, months).slice(0, 200).map(pick),
    duplicates: duplicateMovies(rows).slice(0, 100).map(g => g.map(r => ({ id: r.id, title: r.title, year: r.year, library: r.library, sizeBytes: r.sizeBytes, path: r.path }))),
    totalBytes: rows.reduce((a, r) => a + (r.sizeBytes ?? 0), 0),
  }
}
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

// ── Removal ──────────────────────────────────────────────────────────────

export class RemoveRefused extends Error { constructor(m: string, readonly status = 400) { super(m) } }

export interface RemoveDeps extends JfFixDeps {
  sonarr(): Promise<CoreEndpointClient | null>
  radarr(): Promise<CoreEndpointClient | null>
  audit(action: string, details: Record<string, unknown>): Promise<void>
  hostDelete?: EngineDeps['hostDelete']
  now(): number
}

const store = new PreviewStore(() => Date.now())
export const previews = store

/** What removing these ids would delete: nothing is changed. A copy to keep is named for a duplicate. */
export async function previewRemoval(owner: string, ids: unknown, d: RemoveDeps): Promise<Plan> {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(x => typeof x !== 'string' || !/^[0-9a-f-]{8,64}$/i.test(x))) throw new RemoveRefused('Pick between 1 and 100 items.')
  const c = await d.client(); const s = await d.settings()
  if (!c) throw new RemoveRefused('Jellyfin is not connected.', 409)
  const users: any[] = await c.get('/Users')
  const admin = users.find(u => u?.Policy?.IsAdministrator) ?? users[0]
  const body = await c.get(`/Items?Ids=${ids.join(',')}&UserId=${encodeURIComponent(admin?.Id ?? '')}&Recursive=true&Fields=${FIELDS}`, 30_000)
  const rows = libraryRows(body?.Items, '')
  const streaming = await streamingIds(c)
  const [sonarr, radarr] = await Promise.all([d.sonarr(), d.radarr()])
  const items: PlanItem[] = []; const skipped: Plan['skipped'] = []
  for (const r of rows) {
    const base = { id: r.id, title: r.title + (r.year ? ` (${r.year})` : ''), files: r.path ? [{ path: r.path, sizeBytes: r.sizeBytes }] : [], sizeBytes: r.sizeBytes ?? 0, warnings: [] as string[], keptBy: null, plex: { keys: [], section: null, folder: null } }
    const blocked = streaming.has(r.id) ? 'Someone is watching this right now, so it is left alone.' : null
    if (r.kind === 'movie' && r.tmdb && radarr) {
      const hit = (await radarr.get(`/api/v3/movie?tmdbId=${r.tmdb}`, 30_000).catch(() => []))?.[0]
      if (hit?.id) { items.push({ ...base, via: 'radarr', step: { kind: 'arr-movie', arrId: hit.id, path: hit.path ?? null }, note: 'Radarr deletes the files and excludes the film from import lists, so it is not downloaded again.', blocked }); continue }
    }
    if (r.kind === 'series' && r.tvdb && sonarr) {
      const hit = (await sonarr.get(`/api/v3/series?tvdbId=${r.tvdb}`, 30_000).catch(() => []))?.[0]
      if (hit?.id) { items.push({ ...base, via: 'sonarr', step: { kind: 'arr-series', arrId: hit.id, path: hit.path ?? null }, note: 'Sonarr deletes the files and excludes the show from import lists, so it is not downloaded again.', blocked }); continue }
    }
    skipped.push({ id: r.id, reason: `${r.title} is not managed by ${r.kind === 'movie' ? 'Radarr' : 'Sonarr'} (no matching ${r.kind === 'movie' ? 'TMDb' : 'TVDB'} id there). HyperProx never deletes through Jellyfin. For an extra copy of a film, use the duplicates list.` })
  }
  void s
  return store.put(owner, items, skipped, SCOPE)
}

/** Preview removing one extra copy of a film by its file (never the copy to keep): the host delete, re-checked on the node. */
export async function previewCopyRemoval(owner: string, copyId: string, keepId: string, d: RemoveDeps): Promise<Plan> {
  const c = await d.client(); const s = await d.settings()
  if (!c) throw new RemoveRefused('Jellyfin is not connected.', 409)
  if (!s.delete_node || !s.delete_roots) throw new RemoveRefused('Removing a copy by path needs "Server that holds the media" and "Media folders" in the plug-in settings.')
  const users: any[] = await c.get('/Users')
  const admin = users.find(u => u?.Policy?.IsAdministrator) ?? users[0]
  const body = await c.get(`/Items?Ids=${copyId},${keepId}&UserId=${encodeURIComponent(admin?.Id ?? '')}&Fields=${FIELDS}`, 30_000)
  const rows = libraryRows(body?.Items, '')
  const copy = rows.find(r => r.id === copyId), keep = rows.find(r => r.id === keepId)
  if (!copy?.path || !keep?.path || copy.id === keep.id) throw new RemoveRefused('Both copies must exist in Jellyfin.')
  const a = mapToHost(copy.path, s.delete_roots), b = mapToHost(keep.path, s.delete_roots)
  if (!a || !b || a.root !== b.root) throw new RemoveRefused('Both copies must be under a media folder listed in the plug-in settings.')
  const step: HostDeleteStep = { node: s.delete_node, root: a.root, hostPath: a.host, keepHostPath: b.host }
  const streaming = await streamingIds(c)
  const item: PlanItem = {
    id: copy.id, title: `${copy.title}${copy.year ? ` (${copy.year})` : ''}: the extra copy`, via: 'host', step: { kind: 'host-file', ...step },
    files: [{ path: copy.path, sizeBytes: copy.sizeBytes }], sizeBytes: copy.sizeBytes ?? 0, note: `Deletes this one file on ${s.delete_node}; the copy at ${keep.path} stays.`, warnings: [], keptBy: null,
    blocked: streaming.has(copy.id) || streaming.has(keep.id) ? 'Someone is watching this right now, so it is left alone.' : null, plex: { keys: [], section: null, folder: null },
  }
  return store.put(owner, [item], [], SCOPE)
}

async function streamingIds(c: CoreEndpointClient): Promise<Set<string>> {
  const out = new Set<string>()
  for (const s of await c.get('/Sessions', 10_000).catch(() => [])) for (const k of [s?.NowPlayingItem?.Id, s?.NowPlayingItem?.SeriesId]) if (k) out.add(String(k))
  return out
}

/** Remove a held plan (the route has already demanded the in-page confirmation). Streaming is read again just before. */
export async function remove(owner: string, planId: unknown, by: string, d: RemoveDeps): Promise<{ results: ItemResult[] }> {
  const plan = store.take(planId, owner, SCOPE)
  const c = await d.client()
  const live = c ? await streamingIds(c).catch(() => null) : null
  if (live === null) throw new RemoveRefused('Jellyfin could not say what is playing, so nothing was removed. Try again.', 409)
  // Items whose id is streaming now are blocked in place; the engine skips blocked items.
  for (const it of plan.items) if (live.has(it.id)) it.blocked = 'Someone is watching this right now, so it is left alone.'
  const r = await executePlan(plan, {
    plex: async () => null, sonarr: d.sonarr, radarr: d.radarr, hostDelete: d.hostDelete,
    audit: (a, details) => d.audit(a.replace('plex.media.', 'jellyfin.media.'), details),
  }, by)
  return { results: r.results }
}
