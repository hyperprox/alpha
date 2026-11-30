// =============================================================================
//  HyperProx — Jellyfin plug-in: reading Jellyfin's answers (pure; tested with recorded-shape answers)
// =============================================================================

import type { JellyfinProblem, JellyfinSessionVisual } from '../plugin-visual-types'

const n0 = (v: unknown): number => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : 0 }
const str = (v: unknown, fallback = '—', max = 160): string => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : fallback).slice(0, max)

/** Jellyfin's TranscodeReasons (enum names) in words. */
export const REASON_WORDS: Record<string, string> = {
  ContainerNotSupported: 'the container is not supported', VideoCodecNotSupported: 'the video codec is not supported',
  AudioCodecNotSupported: 'the audio codec is not supported', SubtitleCodecNotSupported: 'the subtitles need burning in',
  AudioIsExternal: 'the audio is a separate file', SecondaryAudioNotSupported: 'the second audio track is not supported',
  VideoProfileNotSupported: 'the video profile is not supported', VideoLevelNotSupported: 'the video level is not supported',
  VideoResolutionNotSupported: 'the resolution is too high for the device', VideoBitDepthNotSupported: 'the colour depth is not supported',
  VideoBitrateNotSupported: 'the video bitrate is too high', AudioBitrateNotSupported: 'the audio bitrate is too high',
  AnamorphicVideoNotSupported: 'the picture shape is not supported', InterlacedVideoNotSupported: 'the video is interlaced',
  AudioChannelsNotSupported: 'the audio has too many channels', AudioProfileNotSupported: 'the audio profile is not supported',
  AudioSampleRateNotSupported: 'the audio sample rate is not supported', AudioBitDepthNotSupported: 'the audio bit depth is not supported',
  ContainerBitrateExceedsLimit: 'the bitrate is over the limit set for this device', RefFramesNotSupported: 'the video reference frames are not supported',
  VideoRangeTypeNotSupported: 'the HDR format is not supported', DirectPlayError: 'direct play failed',
}

export function reasonWords(r: unknown): string[] {
  const list = Array.isArray(r) ? r : typeof r === 'string' ? r.split(',') : []
  return list.map(x => str(x, '', 60).trim()).filter(Boolean).slice(0, 6).map(x => REASON_WORDS[x] ?? x.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())
}

/** Now playing, counts and bandwidth from /Sessions. Sessions with nothing playing are not streams. */
export function jellyfinLive(body: unknown): { sessions: JellyfinSessionVisual[]; counts: { streams: number; transcodes: number; direct: number }; bandwidth: { totalMbps: number } } {
  const all: any[] = (Array.isArray(body) ? body : []).filter(s => s && s.NowPlayingItem)
  const sessions = all.slice(0, 12).map((s): JellyfinSessionVisual => {
    const it = s.NowPlayingItem ?? {}
    const episode = it.Type === 'Episode'
    const method = String(s.PlayState?.PlayMethod ?? 'DirectPlay')
    const mode = method === 'Transcode' ? 'transcode' : method === 'DirectStream' ? 'direct stream' : 'direct play'
    const ticks = n0(it.RunTimeTicks), pos = n0(s.PlayState?.PositionTicks)
    const ti = s.TranscodingInfo
    const bits = mode === 'transcode' && ti ? n0(ti.Bitrate) : n0(it.MediaSources?.[0]?.Bitrate ?? it.Bitrate)
    return {
      title: str(episode ? (it.SeriesName || it.Name) : it.Name, 'Something'),
      episode: episode && it.Name ? str(it.Name) : null,
      number: episode && n0(it.IndexNumber) ? `S${n0(it.ParentIndexNumber)} · E${n0(it.IndexNumber)}` : null,
      year: n0(it.ProductionYear) || null,
      mediaType: str(it.Type, 'unknown', 20).toLowerCase(),
      user: str(s.UserName, 'someone', 60),
      player: str(`${s.Client ?? ''}${s.DeviceName ? ` on ${s.DeviceName}` : ''}`.trim(), '—', 80),
      mode,
      state: s.PlayState?.IsPaused ? 'paused' : 'playing',
      progress: ticks > 0 ? Math.max(0, Math.min(100, Math.round(pos / ticks * 100))) : 0,
      mbps: Math.round(bits / 100_000) / 10,
      reasons: mode === 'transcode' ? reasonWords(ti?.TranscodeReasons) : [],
      hardware: mode === 'transcode' && ti?.HardwareAccelerationType ? str(ti.HardwareAccelerationType, '', 20).toUpperCase() || null : null,
    }
  })
  const transcodes = sessions.filter(s => s.mode === 'transcode').length
  return {
    sessions,
    counts: { streams: all.length, transcodes, direct: sessions.filter(s => s.mode === 'direct play').length },
    bandwidth: { totalMbps: Math.round(sessions.reduce((a, s) => a + s.mbps, 0) * 10) / 10 },
  }
}

/** Libraries from /Library/VirtualFolders. */
export function virtualFolders(body: unknown): Array<{ id: string; name: string; type: string; paths: string[] }> {
  return (Array.isArray(body) ? body : []).map((v: any) => ({
    id: str(v?.ItemId, '', 64), name: str(v?.Name, 'Library', 80),
    type: str(v?.CollectionType, 'mixed', 20), paths: (Array.isArray(v?.Locations) ? v.Locations : []).map((p: unknown) => str(p, '', 300)).filter(Boolean),
  }))
}

export interface ScanState { running: boolean; progress: number | null; id: string | null }

/** The library-scan task from /ScheduledTasks. */
export function scanTask(body: unknown): ScanState {
  const t = (Array.isArray(body) ? body : []).find((x: any) => x?.Key === 'RefreshLibrary')
  if (!t) return { running: false, progress: null, id: null }
  return { running: t.State === 'Running', progress: t.CurrentProgressPercentage == null ? null : n0(t.CurrentProgressPercentage), id: str(t.Id, '', 64) || null }
}

/** A scan that stays at the same percentage this long is "stuck". */
export const STUCK_MS = 30 * 60_000
const lastScan = { progress: null as number | null, since: null as number | null }

/** Records the reading and says whether a running scan has not moved for STUCK_MS. `reset` is for tests. */
export function scanStuck(s: ScanState, now: number, reset = false): boolean {
  if (reset) { lastScan.progress = null; lastScan.since = null }
  if (!s.running) { lastScan.progress = null; lastScan.since = null; return false }
  if (lastScan.progress !== s.progress || lastScan.since === null) { lastScan.progress = s.progress; lastScan.since = now; return false }
  return now - lastScan.since >= STUCK_MS
}

/** ffmpeg log lines worth a card: the last few that look like a real failure. */
export function ffmpegFailures(logText: string): string[] {
  const out: string[] = []
  for (const line of logText.split('\n')) {
    const l = line.trim()
    if (/Error while (decoding|opening|filtering)|Conversion failed|Cannot load|No such device|Failed to (open|initialise|init)|Impossible to convert|CUDA_ERROR|Device creation failed|vaapi.*(fail|error)/i.test(l)) out.push(l.slice(0, 200))
  }
  return [...new Set(out)].slice(-3)
}

export const GPU_LINK = { label: 'Share a GPU with Jellyfin', href: '/gpu' }

/** The cards, from the facts read now. `update`: a newer release and its version, or null. */
export function buildProblems(f: { scan: ScanState; stuck: boolean; failures: string[]; update: { installed: string; latest: string } | null }): JellyfinProblem[] {
  const out: JellyfinProblem[] = []
  if (f.stuck) out.push({ id: 'scan-stuck', level: 'warning', message: `The library scan has sat at ${f.scan.progress ?? 0}% for over half an hour.`, fix: { id: 'rescan', label: 'Stop it and rescan' } })
  if (f.failures.length) {
    out.push({ id: 'transcode-failing', level: 'warning', message: `Transcoding is failing: ${f.failures[f.failures.length - 1]}`, link: GPU_LINK })
  }
  if (f.update) out.push({ id: 'update', level: 'notice', message: `Jellyfin ${f.update.latest} is out (this is ${f.update.installed}).`, fix: { id: 'update', label: 'Update with changelog' } })
  return out
}

export const unreachableProblem = (): JellyfinProblem => ({ id: 'unreachable', level: 'error', message: 'Jellyfin does not answer.', fix: { id: 'restart', label: 'Restart Jellyfin' } })

// ── Library: rows, never watched, duplicates ──────────────────────────────

export interface JfRow {
  id: string; title: string; year: number | null; kind: 'movie' | 'series'; library: string
  addedAt: number | null; sizeBytes: number | null; path: string | null
  tmdb: number | null; tvdb: number | null; played: boolean
}

export function libraryRows(items: unknown, library: string): JfRow[] {
  return (Array.isArray(items) ? items : []).filter((i: any) => i && (i.Type === 'Movie' || i.Type === 'Series')).map((i: any): JfRow => {
    const added = Date.parse(String(i.DateCreated ?? ''))
    const size = n0(i.MediaSources?.[0]?.Size)
    const tmdb = n0(i.ProviderIds?.Tmdb), tvdb = n0(i.ProviderIds?.Tvdb)
    return {
      id: str(i.Id, '', 64), title: str(i.Name, 'Untitled', 160), year: n0(i.ProductionYear) || null, kind: i.Type === 'Movie' ? 'movie' : 'series', library,
      addedAt: Number.isFinite(added) ? added : null, sizeBytes: size || null, path: typeof i.Path === 'string' ? i.Path.slice(0, 400) : null,
      tmdb: tmdb || null, tvdb: tvdb || null, played: i.UserData?.Played === true || n0(i.UserData?.PlayCount) > 0,
    }
  })
}

/** Never played, and in the library for at least `months`. Oldest first. */
export function neverWatched(rows: JfRow[], now: number, months: number): JfRow[] {
  const cut = now - months * 30 * 86_400_000
  return rows.filter(r => !r.played && r.addedAt !== null && r.addedAt <= cut).sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0))
}

/** Movies that appear more than once (same TMDb id, else same title and year): every copy of each. */
export function duplicateMovies(rows: JfRow[]): JfRow[][] {
  const groups = new Map<string, JfRow[]>()
  for (const r of rows) {
    if (r.kind !== 'movie') continue
    const k = r.tmdb ? `t${r.tmdb}` : `n${r.title.toLowerCase()}|${r.year ?? ''}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  return [...groups.values()].filter(g => g.length > 1)
}
