// =============================================================================
//  Plug-in — Jellyfin
//
//  Reads Jellyfin's own REST API with an API key from the vault (the Catalogue install makes the key; by hand it is
//  Dashboard, API Keys). Now playing and how each stream is delivered, the libraries, activity, and problem cards with
//  fix buttons (rescan a stuck scan, restart an unreachable server, update with the changelog). The Library and the
//  safe clear-out are in routes/jellyfin.ts; they never use Jellyfin's own delete.
// =============================================================================

import type { Plugin, PluginContext, PluginDetail, PluginMetric, PluginTileData } from '../lib/plugin-host'
import type { JellyfinVisual } from '../lib/plugin-visual-types'
import { buildProblems, jellyfinLive, scanStuck, scanTask, unreachableProblem, virtualFolders } from '../lib/jellyfin/logic'
import { jellyfinProvider, jfCompare, jfVersion } from '../lib/app-updates/jellyfin-app'
import { readTranscodeFailures } from '../lib/jellyfin/service'
import { cachedFetch, githubReleasesApi, githubChanges } from '../lib/app-updates/changelog'

const n0 = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** A bad key is a real error; "no answer" is the unreachable card. */
const isNoAnswer = (e: any): boolean => !/returned HTTP \d+/.test(String(e?.message ?? ''))

const NEEDS = 'Needs attention: Jellyfin does not answer'

async function counts(ctx: PluginContext, id: string): Promise<number> {
  const r = await ctx.get(`/Items?ParentId=${encodeURIComponent(id)}&Recursive=true&Limit=0&IncludeItemTypes=Movie,Series,Episode,Audio,Photo,Video`).catch(() => null)
  return n0(r?.TotalRecordCount)
}

async function newest(): Promise<string | null> {
  try {
    const rels = await cachedFetch(async u => (await fetch(u, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'hyperprox' }, signal: AbortSignal.timeout(10_000) })).json(), githubReleasesApi('jellyfin/jellyfin', 10))
    return jfVersion(githubChanges(rels, '0.0').latest)
  } catch { return null }
}

export async function buildVisual(ctx: PluginContext): Promise<JellyfinVisual> {
  let info: any
  try { info = await ctx.get('/System/Info') } catch (e: any) {
    if (!isNoAnswer(e)) throw e
    return { kind: 'jellyfin', sessions: [], counts: { streams: 0, transcodes: 0, direct: 0 }, bandwidth: { totalMbps: 0 }, libraries: [], recent: [], problems: [unreachableProblem()] }
  }
  const [sessions, folders, tasks, activity, failures, latest] = await Promise.all([
    ctx.get('/Sessions').catch(() => []),
    ctx.get('/Library/VirtualFolders').catch(() => []),
    ctx.get('/ScheduledTasks').catch(() => []),
    ctx.get('/System/ActivityLog/Entries?limit=25&hasUserId=true').catch(() => null),
    readTranscodeFailures().catch(() => [] as string[]),
    newest(),
  ])
  const live = jellyfinLive(sessions)
  const libs = await Promise.all(virtualFolders(folders).map(async f => ({ name: f.name, type: f.type, paths: f.paths, count: f.id ? await counts(ctx, f.id) : 0 })))
  const scan = scanTask(tasks)
  const installed = jfVersion(info?.Version)
  return {
    kind: 'jellyfin', ...live, libraries: libs,
    recent: (Array.isArray(activity?.Items) ? activity.Items : []).slice(0, 12).map((a: any) => {
      const at = Date.parse(String(a?.Date ?? ''))
      const name = String(a?.Name ?? '').slice(0, 160)
      return { at: Number.isFinite(at) ? at : null, user: /^(\S+) (?:is|has|started|stopped)/.exec(name)?.[1] ?? '—', title: name, what: String(a?.Type ?? '').slice(0, 40) }
    }),
    server: { version: String(info?.Version ?? ''), name: String(info?.ServerName ?? '') },
    problems: buildProblems({ scan, stuck: scanStuck(scan, Date.now()), failures, update: installed && latest && jfCompare(latest, installed) > 0 ? { installed, latest } : null }),
  }
}

export const jellyfinPlugin: Plugin = {
  appUpdates: [jellyfinProvider],
  manifest: {
    id: 'jellyfin',
    name: 'Jellyfin',
    about: 'Shows who is watching right now, how each stream is delivered (direct play or transcode), your libraries and what nobody watches, with fixes for a stuck scan, a down server and updates.',
    description: 'Who is watching, direct play or transcode, your libraries, and what nobody watches.',
    kind: 'tile',
    icon: '📺',
    baseUrlSetting: 'jellyfin_url',
    // Jellyfin 12 no longer takes X-Emby-Token or ?api_key=; only this Authorization form (proved against a real 12.4).
    auth: { kind: 'header', header: 'Authorization', fromSetting: 'jellyfin_key', prefix: 'MediaBrowser Token=' },
    refreshSeconds: 60,
    requiredAny: [['jellyfin_url', 'jellyfin_key']],
    settings: [
      { key: 'jellyfin_url', label: 'Jellyfin address', type: 'url', required: true, hint: 'Like http://jellyfin.local:8096. A Catalogue install fills this in.' },
      { key: 'jellyfin_key', label: 'API key', type: 'secret', required: true, hint: 'Jellyfin Dashboard, then API Keys, then add one called HyperProx. A Catalogue install makes it for you. Stored in the vault.' },
      { key: 'jellyfin_user', label: 'Administrator name', type: 'text', required: false, section: 'Sign-in (optional)', hint: 'Used by an Arr Stack\'s Seerr to sign in. A Catalogue install fills it in.' },
      { key: 'jellyfin_password', label: 'Administrator password', type: 'secret', required: false },
      { key: 'jellyfin_guest', label: 'Where it runs', type: 'text', required: false, section: 'Fixes', hint: 'node:container-id, like pve1:301. Lets HyperProx restart Jellyfin and read its transcode log. A Catalogue install fills it in.' },
      { key: 'preferred_folders', label: 'Preferred folders for duplicate copies', type: 'text', required: false, section: 'Duplicate copies', hint: 'Folder names or paths, comma-separated. The copy in a preferred folder is suggested to keep. Nothing is removed unless you choose it.' },
      { key: 'delete_node', label: 'Server that holds the media', type: 'text', required: false, hint: 'The Proxmox node that can see the media folders. Needed to remove a duplicate copy that Radarr and Sonarr do not own.' },
      { key: 'delete_roots', label: 'Media folders: Jellyfin path = server path', type: 'text', required: false, hint: 'Comma-separated, like /media/movies=/mnt/storage/movies. Only files under these folders can ever be removed this way.' },
      { key: 'never_min_months', label: '"Never watched" only after … months in Jellyfin', type: 'text', required: false, hint: 'Default 6.' },
    ],
  },

  async load(ctx: PluginContext): Promise<PluginTileData> {
    let sessions: any
    try { sessions = await ctx.get('/Sessions') } catch (e: any) {
      if (!isNoAnswer(e)) throw e
      return { headline: NEEDS, tone: 'bad', rows: [{ label: 'Fix', value: 'Open the plug-in and press Restart Jellyfin' }] }
    }
    const v = jellyfinLive(sessions)
    const rows = v.sessions.slice(0, 6).map(s => ({
      label: s.user, value: `${s.title}${s.episode ? ` — ${s.episode}` : ''} · ${s.state === 'paused' ? 'paused' : s.mode} · ${Math.round(s.progress)}%`,
      tone: (s.state === 'paused' || s.mode === 'transcode' ? 'warn' : 'good') as 'warn' | 'good',
    }))
    if (v.bandwidth.totalMbps) rows.push({ label: 'Bandwidth', value: `${v.bandwidth.totalMbps} Mbps`, tone: 'good' })
    if (!v.counts.streams) return { headline: 'Nobody watching', tone: 'good', rows }
    return { headline: v.counts.transcodes ? `${v.counts.streams} watching · ${v.counts.transcodes} transcoding` : `${v.counts.streams} watching`, tone: v.counts.transcodes > 1 ? 'warn' : 'good', rows }
  },

  async detail(ctx: PluginContext): Promise<PluginDetail> {
    const v = await buildVisual(ctx)
    const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : '—')
    return {
      visual: v,
      stats: [
        { label: 'Watching now', value: String(v.counts.streams) },
        { label: 'Transcoding', value: String(v.counts.transcodes), tone: v.counts.transcodes > 1 ? 'warn' : 'good' },
        { label: 'Direct play', value: String(v.counts.direct) },
        { label: 'Bandwidth', value: `${v.bandwidth.totalMbps} Mbps` },
      ],
      tables: [
        { title: 'Playing now', empty: 'Nobody is watching anything.',
          columns: [{ key: 'user', label: 'Who' }, { key: 'title', label: 'What' }, { key: 'player', label: 'Player' }, { key: 'mode', label: 'Mode' }, { key: 'at', label: 'Progress', align: 'right' }],
          rows: v.sessions.map(s => ({ user: s.user, title: s.episode ? `${s.title} — ${s.episode}` : s.title, player: s.player, mode: s.mode, at: `${Math.round(s.progress)}%` })) },
        { title: 'Libraries', empty: 'No libraries.',
          columns: [{ key: 'name', label: 'Library' }, { key: 'type', label: 'Type' }, { key: 'count', label: 'Items', align: 'right' }],
          rows: v.libraries.map(l => ({ name: l.name, type: l.type, count: l.count })) },
        { title: 'Recent activity', empty: 'No activity recorded yet.',
          columns: [{ key: 'when', label: 'When' }, { key: 'title', label: 'What' }],
          rows: v.recent.map(r => ({ when: when(r.at), title: r.title })) },
      ],
    }
  },

  async metrics(ctx: PluginContext): Promise<PluginMetric[]> {
    const v = jellyfinLive(await ctx.get('/Sessions'))
    const g = (value: number, labels: Record<string, string>, name = 'jellyfin_streams', help = 'Jellyfin streams in progress.'): PluginMetric => ({ name, help, type: 'gauge', value, labels })
    return [g(v.counts.streams, { decision: 'all' }), g(v.counts.transcodes, { decision: 'transcode' }), g(v.counts.direct, { decision: 'direct_play' }),
      g(Math.round(v.bandwidth.totalMbps * 1000), { scope: 'total' }, 'jellyfin_bandwidth_kbps', 'Bandwidth used by Jellyfin streams.')]
  },
}
