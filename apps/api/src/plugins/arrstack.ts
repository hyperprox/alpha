// =============================================================================
//  Plug-in — Arr Stack
//
//  Sonarr, Radarr, Prowlarr and qBittorrent (and Lidarr, when you run it; Tunarr's live TV has its own tab) are one
//  pipeline, not separate services,
//  and splitting them across cards meant reading several places to answer one
//  question: is anything stuck between "wanted" and "on disk".
//
//  Each still gets its own endpoint and its own credential — Sonarr's key can
//  never reach Radarr — but they report as one thing, because that is how the
//  stack actually fails: the indexers stop returning results, so the queue dries
//  up, so nothing imports.
//
//  Read-only throughout, with one exception: search can send a release to the
//  download client, and only when a person clicks it.
// =============================================================================

import { plainReason } from '../lib/failure'
import type {
  Plugin, PluginContext, PluginTileData, PluginDetail,
  PluginMetric, PluginStuckImport } from '../lib/plugin-host'
import type { ArrDownloadState, ArrVisual } from '../lib/plugin-visual-types'
import type { CoreEndpointClient } from '../lib/plugin-host'
import { readQbit, readQueue } from '../lib/arr-queue/read'
import { buildPlain, rateWord } from '../lib/arr-queue/plain'
import { plainLines } from '../lib/arr-queue/lines'
import { requestsStuckCount } from '../lib/arr-queue/stuck-hook'
import { bytes as fmtBytes } from '../lib/arr-queue/format'
import { tunarrProvider } from '../lib/arr-tunarr/provider'
import { composeProvider } from '../lib/app-updates/compose-app'
import { ARRSTACK_APP } from '../lib/app-updates/app-sources'

type Tone = 'good' | 'warn' | 'bad'
const EPISODE = /[Ss]\d{1,2}[Ee]\d{1,2}|\b\d{1,2}x\d{2}\b/

function gb(bytes: number): string {
  const v = Number(bytes ?? 0)
  if (!v) return '—'
  return v >= 1e9 ? `${(v / 1e9).toFixed(1)} GB` : `${(v / 1e6).toFixed(0)} MB`
}
function rate(bps: number): string {
  const v = Number(bps ?? 0)
  if (v < 1024) return `${v} B/s`
  if (v < 1048576) return `${(v / 1024).toFixed(0)} KB/s`
  return `${(v / 1048576).toFixed(1)} MB/s`
}

/** Needs a person: a blocked import sits forever and nothing escalates it. */
function importBlocked(items: any[]): any[] {
  return items.filter(i =>
    i.trackedDownloadState === 'importBlocked' ||
    i.trackedDownloadState === 'importFailed' ||
    i.trackedDownloadStatus === 'error' ||
    String(i.trackedDownloadState ?? '').startsWith('importPending'))
}
/** Reported, never as "needs attention" — something usually clears these. */
function downloadStalled(items: any[]): any[] {
  return items.filter(i => !importBlocked([i]).length &&
    (i.trackedDownloadStatus === 'warning' || i.status === 'warning'))
}
function etaOf(secs: any): string {
  const n = Number(secs)
  if (!n || n >= 8_640_000) return '—'
  if (n < 3600) return `${Math.round(n / 60)}m`
  if (n < 86_400) return `${(n / 3600).toFixed(1)}h`
  return `${(n / 86_400).toFixed(1)}d`
}

const ACTIVE_STATES = new Set([
  'downloading', 'forcedDL', 'metaDL', 'stalledDL', 'uploading', 'forcedUP', 'checkingDL',
])

function titleOf(i: any): string {
  return i.title || i.series?.title || i.movie?.title || 'unknown'
}

interface Arr { key: string; label: string; queue: any[]; total: number; health: any[]; error?: string }

async function readArr(ctx: PluginContext, key: string, label: string): Promise<Arr | null> {
  if (key !== 'default' && !ctx.has(key)) return null
  const c = key === 'default' ? ctx : ctx.from(key)
  try {
    // Lidarr's API is v1; Sonarr's and Radarr's is v3.
    const music = key === 'lidarr'
    const v = music ? 'v1' : 'v3'
    // Every page, so the counts are the whole queue and not its first 200 rows (a long pack run is more).
    const readQueue = async () => {
      const rows: any[] = []
      let total = 0
      for (let page = 1; page <= 10; page++) {
        const q = await c.get(music
          ? `/api/v1/queue?page=${page}&pageSize=200&includeUnknownArtistItems=true&includeArtist=true&includeAlbum=true`
          : `/api/v3/queue?page=${page}&pageSize=200&includeUnknownSeriesItems=true&includeUnknownMovieItems=true`)
        const recs: any[] = Array.isArray(q?.records) ? q.records : []
        rows.push(...recs)
        total = Number(q?.totalRecords ?? rows.length)
        if (!recs.length || rows.length >= total) break
      }
      return { rows, total }
    }
    const [q, health] = await Promise.all([
      readQueue(),
      c.get(`/api/${v}/health`).catch(() => []),
    ])
    return { key, label, queue: q.rows, total: Math.max(q.total, q.rows.length),
             health: Array.isArray(health) ? health : [] }
  } catch (e: any) {
    return { key, label, queue: [], total: 0, health: [], error: plainReason(e, label) }
  }
}

async function readAll(ctx: PluginContext) {
  const [sonarr, radarr, lidarr, indexers, transfer, torrents] = await Promise.all([
    readArr(ctx, 'default', 'Sonarr'),
    readArr(ctx, 'radarr', 'Radarr'),
    readArr(ctx, 'lidarr', 'Lidarr'),
    ctx.has('prowlarr') ? ctx.from('prowlarr').get('/api/v1/indexer').catch(() => null) : null,
    ctx.has('qbit') ? ctx.from('qbit').get('/api/v2/transfer/info').catch(() => null) : null,
    ctx.has('qbit') ? ctx.from('qbit').get('/api/v2/torrents/info').catch(() => null) : null,
  ])
  return {
    arrs: [sonarr, radarr, lidarr].filter((x): x is Arr => x !== null),
    indexers: Array.isArray(indexers) ? indexers : null,
    transfer,
    torrents: Array.isArray(torrents) ? torrents : null,
  }
}


/** qBittorrent's state, in the five words the page draws. */
export function downloadState(state: unknown): ArrDownloadState {
  const s = String(state ?? '')
  if (['downloading', 'forcedDL', 'metaDL', 'forcedMetaDL'].includes(s)) return 'downloading'
  if (s === 'stalledDL') return 'stalled'
  if (['uploading', 'forcedUP', 'stalledUP'].includes(s)) return 'seeding'
  if (['queuedDL', 'queuedUP'].includes(s)) return 'queued'
  if (['checkingDL', 'checkingUP', 'checkingResumeData', 'moving', 'allocating'].includes(s)) return 'checking'
  if (/^(paused|stopped)(DL|UP)$/.test(s)) return 'paused'
  return 'other'
}

/**
 * Indexer names Sonarr or Radarr say are failing, from their health messages ("Indexers unavailable due to
 * failures for more than 6 hours: Alpha (Prowlarr), Beta (Prowlarr)").
 */
export function failingFromHealth(health: Array<{ message?: unknown }>): Set<string> {
  const out = new Set<string>()
  for (const h of health) {
    const m = /indexers? .*unavailable.*?:\s*(.+)$/i.exec(String(h.message ?? ''))
    if (!m) continue
    for (const part of m[1].split(',')) {
      const name = part.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase()
      if (name) out.add(name)
    }
  }
  return out
}

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/**
 * The Arr Stack page's numbers. `indexerStatus` is Prowlarr's /api/v1/indexerstatus: an indexer listed there
 * with disabledTill in the future is failing. Pure, so it is tested without the services.
 */
export function buildArrVisual(input: {
  arrs: Array<{ label: string; queue: any[]; total: number; health: any[]; error?: string }>
  indexers: any[] | null; indexerStatus?: any[] | null; transfer: any; torrents: any[] | null; now?: number
  /** Lidarr's library counts (see musicCounts), when Lidarr is set up. */
  music?: NonNullable<ArrVisual['music']> | null
}): ArrVisual {
  const now = input.now ?? Date.now()
  const tor = input.torrents ?? []
  const states = tor.map(t => downloadState(t.state))
  const count = (k: ArrDownloadState) => states.filter(x => x === k).length

  const allHealth = input.arrs.flatMap(a => a.health.map(h => ({ service: a.label, h })))
  const failingNames = failingFromHealth(allHealth.map(x => x.h))
  const failingIds = new Set((input.indexerStatus ?? [])
    .filter(x => x && x.disabledTill && Date.parse(String(x.disabledTill)) > now)
    .map(x => Number(x.indexerId)))
  const indexers = (input.indexers ?? []).map((i: any) => ({
    name: String(i.name ?? '—').slice(0, 60),
    state: (!i.enable ? 'off' : failingIds.has(Number(i.id)) || failingNames.has(String(i.name ?? '').toLowerCase()) ? 'failing' : 'ok') as 'ok' | 'failing' | 'off',
  })).sort((a, b) => ['failing', 'ok', 'off'].indexOf(a.state) - ['failing', 'ok', 'off'].indexOf(b.state) || a.name.localeCompare(b.name))

  // One alert per download, not per episode: a blocked season pack is one thing to fix.
  const blocked = new Map<string, ArrVisual['blocked'][number]>()
  for (const a of input.arrs) {
    for (const i of importBlocked(a.queue)) {
      const key = `${a.label}:${i.downloadId || i.id}`
      if (blocked.has(key)) continue
      blocked.set(key, {
        service: a.label, title: String(titleOf(i)).slice(0, 200),
        reason: String(i.statusMessages?.[0]?.messages?.[0] || i.errorMessage || 'Import blocked').slice(0, 240),
        downloadId: i.downloadId ? String(i.downloadId) : null,
      })
    }
  }

  const order: ArrDownloadState[] = ['stalled', 'downloading', 'checking', 'queued', 'seeding', 'paused', 'other']
  const downloads = tor
    .map((t: any, idx: number) => ({ t, state: states[idx] }))
    .filter(x => ['downloading', 'stalled', 'seeding', 'checking', 'queued'].includes(x.state))
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || num(b.t.dlspeed) - num(a.t.dlspeed))
    .slice(0, 24)
    .map(({ t, state }) => {
      const eta = num(t.eta)
      return {
        name: String(t.name ?? '—').slice(0, 200),
        progress: Math.max(0, Math.min(100, Math.round(num(t.progress) * 1000) / 10)),
        sizeBytes: num(t.size), downBps: num(t.dlspeed), upBps: num(t.upspeed),
        etaSec: eta > 0 && eta < 8_640_000 ? eta : null,
        state, category: t.category ? String(t.category).slice(0, 40) : null,
      }
    })

  return {
    kind: 'arrstack',
    pipeline: {
      indexersOn: indexers.filter(i => i.state !== 'off').length,
      indexersTotal: indexers.length,
      indexersFailing: indexers.filter(i => i.state === 'failing').length,
      queued: input.arrs.reduce((t, a) => t + a.total, 0),
      downloading: count('downloading'), stalled: count('stalled'), seeding: count('seeding'),
      importBlocked: blocked.size,
      downBps: input.transfer ? num(input.transfer.dl_info_speed) : null,
      upBps: input.transfer ? num(input.transfer.up_info_speed) : null,
    },
    blocked: [...blocked.values()],
    downloads,
    indexers,
    health: allHealth.map(({ service, h }) => ({
      service,
      level: (['error', 'warning'].includes(String(h.type)) ? String(h.type) : 'notice') as 'error' | 'warning' | 'notice',
      message: String(h.message ?? '').slice(0, 300),
    })),
    services: input.arrs.map(a => ({ name: a.label, up: !a.error })),
    ...(input.music ? { music: input.music } : {}),
  }
}

/**
 * Lidarr's library in four numbers: artists, albums and tracks it has files for, how much disk they use, and how many
 * monitored albums are still missing. `artists` is /api/v1/artist (each carries its own statistics); `missing` is the
 * first page of /api/v1/wanted/missing, whose totalRecords is the count. Pure, so it is tested without Lidarr.
 */
export function musicCounts(artists: unknown, missing: unknown): NonNullable<ArrVisual['music']> {
  const list: any[] = Array.isArray(artists) ? artists : []
  const st = (a: any) => a?.statistics ?? {}
  const total = (m: unknown) => { const n = Number((m as any)?.totalRecords); return Number.isFinite(n) && n >= 0 ? n : null }
  return {
    artists: list.length,
    albums: list.reduce((t, a) => t + (num(st(a).albumCount)), 0),
    tracks: list.reduce((t, a) => t + (num(st(a).trackFileCount)), 0),
    sizeBytes: list.reduce((t, a) => t + (num(st(a).sizeOnDisk)), 0),
    missingAlbums: total(missing),
  }
}

let musicMemo: { at: number; v: NonNullable<ArrVisual['music']> } | null = null
/** The Overview's music numbers. A whole artist list is a big read, so it is kept two minutes; a failure leaves them out. */
async function readMusic(ctx: PluginContext): Promise<NonNullable<ArrVisual['music']> | null> {
  if (!ctx.has('lidarr')) return null
  if (musicMemo && Date.now() - musicMemo.at < 120_000) return musicMemo.v
  const c = ctx.from('lidarr')
  try {
    const [artists, missing] = await Promise.all([
      c.get('/api/v1/artist', { timeoutMs: 20_000 }),
      c.get('/api/v1/wanted/missing?page=1&pageSize=1&monitored=true', { timeoutMs: 20_000 }).catch(() => null),
    ])
    const v = musicCounts(artists, missing)
    musicMemo = { at: Date.now(), v }
    return v
  } catch { return null }
}

// ---------------------------------------------------------------------------
//  Rescuing imports that cannot resolve themselves
//
//  Twice in one week a season pack arrived complete and correct and could not
//  be filed, because the release group numbered episodes in a way the parser
//  does not read: "Crossing Jordan - 601 - Retribution" and "MacGyver (2016) -
//  S01 E01 - The Rising". Both were fixed by hand the same way — read the
//  numbers out of the filename, look up the matching episode, import against it
//  explicitly. Doing that twice is a lesson; doing it a third time by hand is a
//  choice.
//
//  Nothing here guesses. A file is mapped only when the pattern is unambiguous
//  AND the episode it names exists in the library AND no other file in the same
//  release claims it. Anything else is reported unmapped rather than filed
//  somewhere plausible, because a wrongly filed episode is harder to notice
//  than a missing one.
// ---------------------------------------------------------------------------

/** Ordered most-explicit first. The first that matches wins. */
const EPISODE_PATTERNS: Array<{ name: string; rx: RegExp }> = [
  // S01E01, S01 E01, S01.E01, s1e1
  { name: 'SxxExx',      rx: /\bS(\d{1,2})[ ._-]?E(\d{1,3})\b/i },
  // 6x01
  { name: 'NxNN',        rx: /\b(\d{1,2})x(\d{2})\b/ },
  // "Season 6 Episode 1"
  { name: 'Season/Ep',   rx: /\bSeason[ ._-]?(\d{1,2})\b.*?\bEpisode[ ._-]?(\d{1,3})\b/i },
  // " - 601 - ", the bare three-digit form. Anchored on separators either side
  // so a title like "33 Bullets" or a year cannot be read as an episode number.
  { name: 'dash-NNN',    rx: / - (\d)(\d{2}) - / },
]

export function readEpisode(name: string): { season: number; episode: number; via: string } | null {
  for (const p of EPISODE_PATTERNS) {
    const m = name.match(p.rx)
    if (!m) continue
    const season = parseInt(m[1], 10)
    const episode = parseInt(m[2], 10)
    if (!Number.isFinite(season) || !Number.isFinite(episode)) continue
    // Season 0 is specials; those are genuinely ambiguous in packs and are left
    // for a person. A season beyond 50 is a misread, not a television show.
    if (season < 1 || season > 50 || episode < 1 || episode > 999) continue
    return { season, episode, via: p.name }
  }
  return null
}

const VIDEO = /\.(mkv|mp4|avi|m4v|ts)$/i

/** Group a Sonarr queue into one entry per download rather than per episode. */
function byDownload(queue: any[]): Map<string, any[]> {
  const out = new Map<string, any[]>()
  for (const i of queue) {
    const k = i.downloadId || String(i.id)
    if (!out.has(k)) out.set(k, [])
    out.get(k)!.push(i)
  }
  return out
}

/**
 * Work out what could be filed, without filing it.
 *
 * Shared by the scan and the run so the count a person is shown is produced by
 * the same code that later acts — a preview that is computed differently from
 * the action it previews is a preview of nothing.
 */
async function planRescue(ctx: PluginContext, seriesId: number, folder: string) {
  const [files, eps] = await Promise.all([
    ctx.get(`/api/v3/manualimport?folder=${encodeURIComponent(folder)}&filterExistingFiles=false`,
            { timeoutMs: 60_000 }).catch(() => [] as any[]),
    ctx.get(`/api/v3/episode?seriesId=${seriesId}`, { timeoutMs: 30_000 }).catch(() => [] as any[]),
  ])

  const known = new Map<string, any>()
  for (const e of (Array.isArray(eps) ? eps : [])) known.set(`${e.seasonNumber}x${e.episodeNumber}`, e)

  const claimed = new Map<string, string>()   // episode key -> first filename
  const mapped: any[] = []
  const unmapped: string[] = []

  for (const f of (Array.isArray(files) ? files : [])) {
    const name = String(f.name || '')
    if (!VIDEO.test(String(f.path || name))) continue

    const read = readEpisode(name)
    if (!read) { unmapped.push(`${name} — no season/episode in the name`); continue }

    const key = `${read.season}x${read.episode}`
    const ep = known.get(key)
    if (!ep) { unmapped.push(`${name} — S${read.season}E${read.episode} is not in this series`); continue }
    if (claimed.has(key)) {
      unmapped.push(`${name} — S${read.season}E${read.episode} already claimed by ${claimed.get(key)}`)
      continue
    }
    claimed.set(key, name)

    mapped.push({
      path: f.path, seriesId, episodeIds: [ep.id],
      quality: f.quality, languages: f.languages,
      releaseGroup: f.releaseGroup || '', indexerFlags: 0, releaseType: 'singleEpisode',
    })
  }

  return { mapped, unmapped, total: mapped.length + unmapped.length }
}

export const arrstackPlugin: Plugin = {
  manifest: {
    id:   'arrstack',
    name: 'Arr Stack',
    about: 'Shows your Sonarr, Radarr, Prowlarr, qBittorrent and Lidarr download queue live, explains why items are stuck, and lets you retry, replace or clear them in one click. It also searches every indexer, lists what people have requested in Seerr and keeps an eye on your Gluetun VPN and lets you pick its server or provider.',
    description: 'The whole pipeline — Sonarr, Radarr, Prowlarr, qBittorrent and (optionally) Lidarr — as one view, with search across every indexer and the requests people make in Seerr.',
    kind: 'device',
    icon: '📺',
    // The whole page every 30 s; the grouped queue every few seconds through /api/plugins/arrstack/queue.
    refreshSeconds: 30,
    baseUrlSetting: 'sonarr_url',
    auth: { kind: 'header', header: 'X-Api-Key', fromSetting: 'sonarr_key' },
    endpoints: [
      { key: 'radarr',   label: 'Radarr',   baseUrlSetting: 'radarr_url',
        auth: { kind: 'header', header: 'X-Api-Key', fromSetting: 'radarr_key' } },
      // Seerr (formerly Jellyseerr and Overseerr): its requests and settings are read for the Requests tab and the folder sorter.
      { key: 'seerr',    label: 'Seerr (formerly Jellyseerr and Overseerr)',    baseUrlSetting: 'seerr_url',
        auth: { kind: 'header', header: 'X-Api-Key', fromSetting: 'seerr_key' } },
      // Music. Lidarr's API is v1 (/api/v1/...), not v3.
      { key: 'lidarr',   label: 'Lidarr',   baseUrlSetting: 'lidarr_url',
        auth: { kind: 'header', header: 'X-Api-Key', fromSetting: 'lidarr_key' } },
      // Tunarr (live TV channels) has no key by default.
      { key: 'tunarr',   label: 'Tunarr', baseUrlSetting: 'tunarr_url', auth: { kind: 'none' } },
      { key: 'prowlarr', label: 'Prowlarr', baseUrlSetting: 'prowlarr_url',
        auth: { kind: 'header', header: 'X-Api-Key', fromSetting: 'prowlarr_key' } },
      // qBittorrent's WebUI is normally set to skip auth for the local subnet.
      { key: 'qbit',     label: 'qBittorrent', baseUrlSetting: 'qbit_url', auth: { kind: 'none' } },
    ],
    settings: [
      { key: 'sonarr_url',   label: 'Sonarr address',   type: 'url',    required: true,  hint: 'http://192.168.1.30:8989' },
      { key: 'sonarr_key',   label: 'Sonarr API key',   type: 'secret', required: true,  hint: 'Settings → General → API Key.' },
      { key: 'radarr_url',   label: 'Radarr address',   type: 'url',    required: false, hint: 'Leave blank if you do not run Radarr.' },
      { key: 'radarr_key',   label: 'Radarr API key',   type: 'secret', required: false },
      { key: 'lidarr_url',   label: 'Lidarr address',   type: 'url',    required: false,
        hint: 'Optional, for music: http://example-host:8686. Leave blank if you do not run Lidarr; add it from the Catalogue and this fills itself in.' },
      { key: 'lidarr_key',   label: 'Lidarr API key',   type: 'secret', required: false, hint: 'Settings → General → API Key. Use "Test Lidarr" after saving to check it.' },
      { key: 'seerr_url',    label: 'Seerr address (formerly Jellyseerr and Overseerr)', type: 'url', required: false,
        hint: 'Optional. Shows people\'s requests on the Requests tab, and lets the folder sorter see which folders they arrive in.' },
      { key: 'seerr_key',    label: 'Seerr API key (formerly Jellyseerr and Overseerr)',    type: 'secret', required: false, hint: 'Seerr → Settings → General → API Key.' },
      { key: 'tunarr_url',   label: 'Tunarr address', type: 'url', required: false, webAddress: true,
        hint: 'Optional, for live TV: http://example-host:8000. Tunarr has no API key. Shows channels, the guide and who is streaming on the Live TV tab. A Tunarr protected with a basic-auth login is not supported yet.' },
      { key: 'prowlarr_url', label: 'Prowlarr address', type: 'url',    required: false, hint: 'Enables Search across every indexer.' },
      { key: 'prowlarr_key', label: 'Prowlarr API key', type: 'secret', required: false },
      { key: 'qbit_url',     label: 'qBittorrent WebUI', type: 'url',   required: false,
        hint: 'http://192.168.1.30:8080 — needs "Bypass authentication for clients on localhost/subnet".' },
    ],
  },

  async load(ctx: PluginContext): Promise<PluginTileData> {
    // The same reading the page's queue route makes (lib/arr-queue/read.ts and plain.ts), so the tile, the page
    // header and the Advanced tab quote the same numbers: shows, films and artists, not rows or torrents.
    const client = (key: string): CoreEndpointClient | null => {
      if (key !== 'default' && !ctx.has(key)) return null
      const c = key === 'default' ? ctx : ctx.from(key)
      return { get: (p: string, t?: number) => c.get(p, t ? { timeoutMs: t } : undefined) } as unknown as CoreEndpointClient
    }
    const [q, qbit, indexers] = await Promise.all([
      readQueue({ sonarr: client('default'), radarr: client('radarr'), lidarr: client('lidarr'), now: Date.now() }),
      ctx.has('qbit') ? readQbit(client('qbit')) : null,
      ctx.has('prowlarr') ? ctx.from('prowlarr').get('/api/v1/indexer').catch(() => null) : null,
    ])
    const plain = buildPlain(q, qbit, requestsStuckCount())
    const sm = plain.summary
    const down = (['sonarr', 'radarr', 'lidarr'] as const).filter(k => q.services[k].configured && !q.services[k].ok)
    const configured = (['sonarr', 'radarr', 'lidarr'] as const).filter(k => q.services[k].configured)

    const rows: Array<{ label: string; value: string; tone?: Tone }> = []
    if (plain.needs.length) {
      const names = plain.needs.slice(0, 3).map(n => n.title).join(', ')
      rows.push({ label: 'Needs you', value: `${plain.needs.length} ${plain.needs.length === 1 ? 'item' : 'items'}: ${names}${plain.needs.length > 3 ? ` and ${plain.needs.length - 3} more` : ''}`, tone: plain.needs.some(n => n.severity === 'bad') ? 'bad' : 'warn' })
    } else if (sm.requestsStuck) {
      rows.push({ label: 'Needs you', value: `${sm.requestsStuck} ${sm.requestsStuck === 1 ? 'request' : 'requests'}`, tone: 'warn' })
    }
    if (qbit?.transfer) rows.push({ label: 'Speed', value: `↓ ${rateWord(num(qbit.transfer.dl_info_speed))} · ↑ ${rateWord(num(qbit.transfer.up_info_speed))}` })
    if (sm.sizeLeft) rows.push({ label: 'Left to fetch', value: fmtBytes(sm.sizeLeft) })
    if (Array.isArray(indexers)) {
      const on = indexers.filter((i: any) => i.enable).length
      const off = indexers.length - on
      rows.push({ label: 'Indexers', value: off ? `${on} on · ${off} off` : `${on} searching`, tone: on ? (off ? 'warn' : 'good') : 'bad' })
    }
    for (const k of down) rows.push({ label: k === 'sonarr' ? 'Sonarr' : k === 'radarr' ? 'Radarr' : 'Lidarr', value: 'unreachable', tone: 'bad' })
    rows.push({ label: 'Counted as', value: `${q.services.lidarr.configured ? 'shows, films and artists' : 'shows and films'}, not episodes or torrents` })

    return {
      headline: down.length === configured.length && configured.length ? 'Not reachable' : sm.text,
      tone: down.length || plain.needs.some(n => n.severity === 'bad') ? 'bad' : sm.stuck ? 'warn' : 'good',
      rows,
    }
  },

  async detail(ctx: PluginContext): Promise<PluginDetail> {
    const [{ arrs, indexers, transfer, torrents }, indexerStatus, music] = await Promise.all([
      readAll(ctx),
      // Which indexers Prowlarr has backed off from. Read-only; a missing answer only loses the red dots.
      ctx.has('prowlarr') ? ctx.from('prowlarr').get('/api/v1/indexerstatus').catch(() => null) : null,
      readMusic(ctx),
    ])
    const pct = (i: any) => {
      const total = Number(i.size ?? 0), left = Number(i.sizeleft ?? 0)
      return total ? `${(((total - left) / total) * 100).toFixed(0)}%` : '—'
    }
    const tor = torrents ?? []
    const now = Date.now() / 1000

    // The queue in plain sentences for the AI operator: not drawn on the page, and a failed read only loses them.
    const readings = await (async () => {
      const c = (key: string): CoreEndpointClient | null => {
        if (key !== 'default' && !ctx.has(key)) return null
        const x = key === 'default' ? ctx : ctx.from(key)
        return { get: (path: string, t?: number) => x.get(path, t ? { timeoutMs: t } : undefined) } as unknown as CoreEndpointClient
      }
      const [q, qbit] = await Promise.all([
        readQueue({ sonarr: c('default'), radarr: c('radarr'), lidarr: c('lidarr'), now: Date.now() }),
        ctx.has('qbit') ? readQbit(c('qbit')) : null,
      ])
      return plainLines(buildPlain(q, qbit, requestsStuckCount()))
    })().catch(() => [] as string[])

    return {
      readings,
      // Library numbers only while Lidarr answers: a cached reading of one that has gone quiet would look current.
      visual: buildArrVisual({ arrs, indexers, indexerStatus: Array.isArray(indexerStatus) ? indexerStatus : null, transfer, torrents,
        music: arrs.some(a => a.label === 'Lidarr' && !a.error) ? music : null }),
      stats: [
        { label: 'In queue', value: String(arrs.reduce((t, a) => t + a.total, 0)) },
        { label: 'Blocked imports', value: String(arrs.reduce((t, a) => t + importBlocked(a.queue).length, 0)),
          tone: arrs.some(a => importBlocked(a.queue).length) ? 'bad' : 'good' },
        { label: 'Stalled', value: String(arrs.reduce((t, a) => t + downloadStalled(a.queue).length, 0)),
          tone: arrs.some(a => downloadStalled(a.queue).length) ? 'warn' : 'good' },
        ...(transfer ? [
          { label: 'Download', value: rate(transfer.dl_info_speed) },
          { label: 'Upload',   value: rate(transfer.up_info_speed) },
        ] : []),
        ...(indexers ? [{ label: 'Indexers', value: `${indexers.filter((i: any) => i.enable).length} of ${indexers.length}`,
          tone: (indexers.some((i: any) => !i.enable) ? 'warn' : 'good') as Tone }] : []),
      ],
      tables: [
        {
          title: 'Needs you — imports that will not resolve themselves',
          empty: 'No blocked imports.',
          columns: [
            { key: 'service', label: 'Service' }, { key: 'title', label: 'Title' },
            { key: 'state', label: 'State' }, { key: 'message', label: 'Why' },
          ],
          rows: arrs.flatMap(a => importBlocked(a.queue).map(i => ({
            service: a.label, title: titleOf(i),
            state: i.trackedDownloadState || i.status || '—',
            message: (i.statusMessages?.[0]?.messages?.[0]) || i.errorMessage || '—',
          }))),
        },
        {
          title: 'Queue',
          empty: 'The queues are empty.',
          total: arrs.reduce((t, a) => t + a.total, 0),
          columns: [
            { key: 'service', label: 'Service' }, { key: 'title', label: 'Title' },
            { key: 'kind', label: 'Kind' },
            { key: 'progress', label: 'Done', align: 'right' }, { key: 'status', label: 'Status' },
          ],
          rows: arrs.flatMap(a => a.queue.slice(0, 150).map(i => ({
            service: a.label, title: titleOf(i),
            // Which of these is a pack is the whole point of the queue for this
            // library, so it is a column rather than something to squint at.
            kind: a.label === 'Lidarr' ? 'album' : EPISODE.test(titleOf(i)) ? 'episode' : 'pack',
            progress: pct(i), status: i.status ?? '—',
          }))),
        },
        {
          title: 'Active downloads',
          empty: 'Nothing is transferring.',
          total: tor.length,
          columns: [
            { key: 'name',     label: 'Torrent' },
            { key: 'state',    label: 'State' },
            { key: 'progress', label: 'Done',     align: 'right' },
            { key: 'size',     label: 'Size',     align: 'right' },
            { key: 'dl',       label: 'Down',     align: 'right' },
            { key: 'up',       label: 'Up',       align: 'right' },
            { key: 'eta',      label: 'ETA',      align: 'right' },
            { key: 'category', label: 'Category' },
          ],
          rows: tor
            .filter((t: any) => ACTIVE_STATES.has(t.state))
            .sort((a: any, b: any) => Number(b.dlspeed ?? 0) - Number(a.dlspeed ?? 0))
            .slice(0, 60)
            .map((t: any) => ({
              name: t.name,
              state: t.state,
              progress: `${(Number(t.progress ?? 0) * 100).toFixed(1)}%`,
              size: gb(t.size),
              dl: rate(t.dlspeed),
              up: rate(t.upspeed),
              eta: etaOf(t.eta),
              // A release grabbed by hand in Prowlarr lands under `prowlarr`, so the
              // category is how you tell it apart from anything the *arr apps asked for.
              category: t.category || '—',
            })),
        },
        {
          title: 'Torrents by state',
          empty: 'No torrents.',
          columns: [
            { key: 'state', label: 'State' },
            { key: 'count', label: 'Torrents', align: 'right' },
            { key: 'size',  label: 'Size',     align: 'right' },
          ],
          rows: (() => {
            const by = new Map<string, { count: number; size: number }>()
            for (const t of tor) {
              const e = by.get(t.state) ?? { count: 0, size: 0 }
              e.count += 1; e.size += Number(t.size ?? 0)
              by.set(t.state, e)
            }
            return [...by.entries()]
              .sort((a, b) => b[1].count - a[1].count)
              .map(([state, v]) => ({ state, count: v.count, size: gb(v.size) }))
          })(),
        },
        {
          title: 'No progress in over an hour',
          empty: 'Everything active is moving.',
          columns: [
            { key: 'name', label: 'Torrent' }, { key: 'state', label: 'State' },
            { key: 'progress', label: 'Done', align: 'right' }, { key: 'peers', label: 'Peers', align: 'right' },
          ],
          rows: tor
            .filter((t: any) => t.progress < 1 && now - Number(t.last_activity ?? now) > 3600)
            .sort((a: any, b: any) => Number(a.last_activity) - Number(b.last_activity))
            .slice(0, 25)
            .map((t: any) => ({
              name: t.name, state: t.state,
              progress: `${(Number(t.progress) * 100).toFixed(1)}%`,
              peers: `${t.num_leechs ?? 0}/${t.num_seeds ?? 0}`,
            })),
        },
        {
          title: 'Indexers',
          empty: 'Prowlarr is not configured.',
          columns: [
            { key: 'name', label: 'Name' }, { key: 'state', label: 'State' },
            { key: 'privacy', label: 'Privacy' },
          ],
          rows: (indexers ?? [])
            .sort((a: any, b: any) => Number(b.enable) - Number(a.enable) || a.name.localeCompare(b.name))
            .map((i: any) => ({ name: i.name, state: i.enable ? 'enabled' : 'disabled', privacy: i.privacy ?? '—' })),
        },
        {
          title: 'Health',
          empty: 'No health warnings.',
          columns: [
            { key: 'service', label: 'Service' }, { key: 'type', label: 'Type' }, { key: 'message', label: 'Message' },
          ],
          rows: arrs.flatMap(a => a.health.map(h => ({
            service: a.label, type: h.type ?? '—', message: h.message ?? '—',
          }))),
        },
      ],
    }
  },

  /**
   * Find complete downloads the library will not file.
   *
   * Scoped to Sonarr: Radarr's equivalent failure is a different shape (a movie
   * folder, not an episode map) and pretending one function covers both would
   * produce a button that silently does nothing half the time.
   */
  async rescueScan(ctx: PluginContext): Promise<PluginStuckImport[]> {
    const queue = await ctx.get('/api/v3/queue?pageSize=200&includeUnknownSeriesItems=true&includeSeries=true',
                                { timeoutMs: 30_000 }).catch(() => null) as any
    const items = importBlocked(queue?.records ?? [])
    const out: PluginStuckImport[] = []

    for (const [downloadId, group] of byDownload(items)) {
      const first = group[0]
      const folder = first.outputPath
      const seriesId = first.seriesId
      if (!folder || !seriesId) continue

      const plan = await planRescue(ctx, seriesId, folder).catch(() => null)
      if (!plan || !plan.total) continue

      const reasons = [...new Set(group.flatMap((g: any) =>
        (g.statusMessages ?? []).flatMap((m: any) => m.messages ?? [])))] as string[]

      out.push({
        id: downloadId,
        title: String(first.title ?? '').slice(0, 160),
        series: String(first.series?.title ?? 'unknown'),
        path: folder,
        reason: reasons[0] ? String(reasons[0]).slice(0, 140) : 'import blocked',
        files: plan.total,
        mappable: plan.mapped.length,
        unmappable: plan.unmapped.slice(0, 10),
      })
    }
    return out
  },

  async rescueRun(ctx: PluginContext, id: string): Promise<string> {
    const queue = await ctx.get('/api/v3/queue?pageSize=200&includeUnknownSeriesItems=true&includeSeries=true',
                                { timeoutMs: 30_000 }) as any
    const group = importBlocked(queue?.records ?? []).filter((i: any) => (i.downloadId || String(i.id)) === id)
    if (!group.length) throw new Error('That download is no longer blocked — it may have resolved on its own.')

    const { outputPath: folder, seriesId } = group[0]
    if (!folder || !seriesId) throw new Error('This download has no folder or series recorded, so nothing can be mapped.')

    const plan = await planRescue(ctx, seriesId, folder)
    if (!plan.mapped.length) {
      throw new Error(`Nothing could be mapped from ${plan.total} file(s). The names carry no season and episode this understands.`)
    }

    await ctx.post('/api/v3/command',
      { name: 'ManualImport', importMode: 'copy', files: plan.mapped },
      { timeoutMs: 60_000 })

    // Deliberately reports the shortfall rather than only the success. A rescue
    // that files most of a season looks identical to a complete one unless it
    // says otherwise.
    const short = plan.unmapped.length
      ? ` ${plan.unmapped.length} file(s) were left alone because their names could not be read.`
      : ''
    return `Importing ${plan.mapped.length} of ${plan.total} file(s) by filename.${short}`
  },

  async metrics(ctx: PluginContext): Promise<PluginMetric[]> {
    const { arrs, indexers, transfer, torrents } = await readAll(ctx)
    const out: PluginMetric[] = []
    for (const a of arrs) {
      const labels = { service: a.label.toLowerCase() }
      out.push({ name: 'arr_queue', help: 'Items in the download queue.', type: 'gauge', value: a.total, labels })
      out.push({ name: 'arr_import_blocked', help: 'Queue items needing a person.', type: 'gauge',
                 value: importBlocked(a.queue).length, labels })
      out.push({ name: 'arr_download_stalled', help: 'Downloads flagged as stalled.', type: 'gauge',
                 value: downloadStalled(a.queue).length, labels })
      out.push({ name: 'arr_up', help: 'Whether the service answered.', type: 'gauge',
                 value: a.error ? 0 : 1, labels })
    }
    if (transfer) {
      out.push({ name: 'torrent_bytes_per_second', help: 'qBittorrent transfer rate.', type: 'gauge',
                 value: Number(transfer.dl_info_speed ?? 0), labels: { direction: 'down' } })
      out.push({ name: 'torrent_bytes_per_second', help: 'qBittorrent transfer rate.', type: 'gauge',
                 value: Number(transfer.up_info_speed ?? 0), labels: { direction: 'up' } })
    }
    if (torrents) {
      out.push({ name: 'torrents', help: 'Torrents by state.', type: 'gauge',
                 value: torrents.length, labels: { state: 'all' } })
      out.push({ name: 'torrents', help: 'Torrents by state.', type: 'gauge',
                 value: torrents.filter((t: any) => t.state === 'stalledDL').length, labels: { state: 'stalled' } })
    }
    if (indexers) {
      out.push({ name: 'indexers', help: 'Indexers configured in Prowlarr.', type: 'gauge',
                 value: indexers.filter((i: any) => i.enable).length, labels: { state: 'enabled' } })
      out.push({ name: 'indexers', help: 'Indexers configured in Prowlarr.', type: 'gauge',
                 value: indexers.filter((i: any) => !i.enable).length, labels: { state: 'disabled' } })
    }
    return out
  },

  // Tunarr, when it runs in a guest's Docker: the Updates page shows when it is behind (lib/arr-tunarr/provider.ts).
  appUpdates: [composeProvider(ARRSTACK_APP), tunarrProvider],
}
