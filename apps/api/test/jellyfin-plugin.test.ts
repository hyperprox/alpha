import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildProblems, duplicateMovies, ffmpegFailures, jellyfinLive, libraryRows, neverWatched, reasonWords, scanStuck, scanTask, STUCK_MS, virtualFolders,
} from '../src/lib/jellyfin/logic'
import { jfCompare, jfVersion, parseDetect, upgradeScript, jellyfinProvider } from '../src/lib/app-updates/jellyfin-app'
import { guestOf, previewRemoval, previewCopyRemoval, remove, rescan, restart, readLibrary, type RemoveDeps } from '../src/lib/jellyfin/service'
import { buildVisual, jellyfinPlugin } from '../src/plugins/jellyfin'
import { PLUGINS, findPlugin } from '../src/plugins'
import { requiredRole, needsReconfirm } from '../src/lib/roles'

const NOW = Date.UTC(2026, 11, 1)
const F1 = '0000000000000000000000000000f001', F2 = '0000000000000000000000000000f002', SH = '00000000000000000000000000005a01'
const DAY = 86_400_000

const sessions = [
  { UserName: 'ann', Client: 'Jellyfin Web', DeviceName: 'Firefox', PlayState: { PlayMethod: 'DirectPlay', PositionTicks: 30, IsPaused: false },
    NowPlayingItem: { Id: 'm1', Type: 'Movie', Name: 'Paper Moons', ProductionYear: 2019, RunTimeTicks: 100, MediaSources: [{ Bitrate: 8_000_000 }] } },
  { UserName: 'bo', Client: 'Android TV', DeviceName: 'Shield', PlayState: { PlayMethod: 'Transcode', PositionTicks: 50, RunTimeTicks: 100, IsPaused: true },
    NowPlayingItem: { Id: 'e1', SeriesId: 's1', Type: 'Episode', SeriesName: 'Harbour Lights', Name: 'Pilot', ParentIndexNumber: 2, IndexNumber: 5, RunTimeTicks: 200 },
    TranscodingInfo: { Bitrate: 4_000_000, TranscodeReasons: ['VideoCodecNotSupported', 'SubtitleCodecNotSupported'], HardwareAccelerationType: 'nvenc' } },
  { UserName: 'idle', Client: 'x', PlayState: {} },
]

test('now playing: who, what, delivery, why it transcodes, bandwidth; idle sessions are not streams', () => {
  const v = jellyfinLive(sessions)
  assert.deepEqual(v.counts, { streams: 2, transcodes: 1, direct: 1 })
  assert.equal(v.sessions[0].mode, 'direct play'); assert.equal(v.sessions[0].progress, 30); assert.equal(v.sessions[0].mbps, 8)
  const t = v.sessions[1]
  assert.equal(t.mode, 'transcode'); assert.equal(t.state, 'paused'); assert.equal(t.number, 'S2 · E5'); assert.equal(t.title, 'Harbour Lights'); assert.equal(t.hardware, 'NVENC')
  assert.deepEqual(t.reasons, ['the video codec is not supported', 'the subtitles need burning in'])
  assert.equal(v.bandwidth.totalMbps, 12)
  assert.deepEqual(jellyfinLive(null).counts, { streams: 0, transcodes: 0, direct: 0 })
  assert.deepEqual(reasonWords('SomethingNew'), ['something new'])
})

test('a scan that has not moved for 30 minutes is stuck; a moving or finished one is not', () => {
  const s = { running: true, progress: 40, id: 't' }
  assert.equal(scanStuck(s, 0, true), false)
  assert.equal(scanStuck(s, STUCK_MS - 1), false)
  assert.equal(scanStuck(s, STUCK_MS), true)
  assert.equal(scanStuck({ ...s, progress: 41 }, STUCK_MS + 5), false)
  assert.equal(scanStuck({ running: false, progress: null, id: 't' }, STUCK_MS * 3), false)
  assert.deepEqual(scanTask([{ Key: 'RefreshLibrary', State: 'Running', CurrentProgressPercentage: 12.5, Id: 'abc' }]), { running: true, progress: 12.5, id: 'abc' })
})

test('problem cards: stuck scan has a rescan button, transcode failure links to GPU sharing, update has a button', () => {
  const p = buildProblems({ scan: { running: true, progress: 3, id: 't' }, stuck: true, failures: ['Conversion failed!'], update: { installed: '12.3', latest: '12.4' } })
  assert.deepEqual(p.map(x => x.id), ['scan-stuck', 'transcode-failing', 'update'])
  assert.equal(p[0].fix?.id, 'rescan'); assert.equal(p[1].link?.href, '/gpu'); assert.match(p[1].message, /Conversion failed/); assert.equal(p[2].fix?.id, 'update')
  assert.deepEqual(buildProblems({ scan: { running: false, progress: null, id: null }, stuck: false, failures: [], update: null }), [])
  assert.deepEqual(ffmpegFailures('ok\nCannot load libcuda.so.1\nfoo\nConversion failed!\nCannot load libcuda.so.1').length, 2)
})

test('library rows, never watched, duplicates', () => {
  const items = [
    { Id: 'a1', Type: 'Movie', Name: 'Old', ProductionYear: 2000, DateCreated: new Date(NOW - 400 * DAY).toISOString(), Path: '/media/movies/Old/Old.mkv', MediaSources: [{ Size: 5e9 }], ProviderIds: { Tmdb: '10' }, UserData: { Played: false } },
    { Id: 'a2', Type: 'Movie', Name: 'Old', ProductionYear: 2000, DateCreated: new Date(NOW - 100 * DAY).toISOString(), Path: '/media/movies2/Old.mkv', MediaSources: [{ Size: 2e9 }], ProviderIds: { Tmdb: '10' }, UserData: { Played: true } },
    { Id: 'b1', Type: 'Series', Name: 'Show', DateCreated: new Date(NOW - 10 * DAY).toISOString(), ProviderIds: { Tvdb: '77' }, UserData: { PlayCount: 0 } },
    { Id: 'x', Type: 'Episode', Name: 'ignored' },
  ]
  const rows = libraryRows(items, 'Movies')
  assert.equal(rows.length, 3)
  assert.deepEqual(neverWatched(rows, NOW, 6).map(r => r.id), ['a1'])
  assert.deepEqual(duplicateMovies(rows).map(g => g.map(r => r.id)), [['a1', 'a2']])
  assert.deepEqual(virtualFolders([{ ItemId: 'i', Name: 'Movies', CollectionType: 'movies', Locations: ['/media/movies'] }]), [{ id: 'i', name: 'Movies', type: 'movies', paths: ['/media/movies'] }])
})

test('the plug-in is registered, API-key authenticated, and declares its update provider', () => {
  assert.ok(PLUGINS.includes(jellyfinPlugin)); assert.equal(findPlugin('jellyfin'), jellyfinPlugin)
  assert.deepEqual(jellyfinPlugin.manifest.auth, { kind: 'header', header: 'Authorization', fromSetting: 'jellyfin_key', prefix: 'MediaBrowser Token=' })
  assert.equal(jellyfinPlugin.manifest.settings.find(s => s.key === 'jellyfin_key')?.type, 'secret')
  assert.equal(jellyfinPlugin.manifest.settings.find(s => s.key === 'jellyfin_password')?.type, 'secret')
  assert.equal(jellyfinPlugin.appUpdates?.[0].id, 'jellyfin')
})

function ctx(answers: Record<string, any>) {
  return { get: async (p: string) => { const k = Object.keys(answers).find(x => p.startsWith(x)); if (!k) throw new Error('Jellyfin returned HTTP 404'); const a = answers[k]; if (a instanceof Error) throw a; return a } } as any
}

test('visual: reads Jellyfin, shows an unreachable server as a card with a restart button, and a bad key as an error', async () => {
  const v = await buildVisual(ctx({
    '/System/Info': { Version: '12.3.0', ServerName: 'x' }, '/Sessions': sessions,
    '/Library/VirtualFolders': [{ ItemId: 'L1', Name: 'Movies', CollectionType: 'movies', Locations: ['/media/movies'] }],
    '/ScheduledTasks': [], '/System/ActivityLog': { Items: [{ Date: '2026-12-01T00:00:00Z', Name: 'ann is playing Paper Moons', Type: 'VideoPlayback' }] },
    '/Items?ParentId=L1': { TotalRecordCount: 42 },
  }))
  assert.equal(v.kind, 'jellyfin'); assert.equal(v.libraries[0].count, 42); assert.equal(v.recent[0].user, 'ann'); assert.equal(v.counts.transcodes, 1)
  const down = await buildVisual(ctx({ '/System/Info': new Error('fetch failed') }))
  assert.deepEqual(down.problems.map(p => [p.id, p.fix?.id]), [['unreachable', 'restart']])
  await assert.rejects(buildVisual(ctx({ '/System/Info': new Error('Jellyfin returned HTTP 401') })), /401/)
})

test('app update: versions, detect, and an upgrade script that pulls before it stops and can put the file back', () => {
  assert.equal(jfVersion('v12.4'), '12.4'); assert.equal(jfVersion('12.4.1'), '12.4'); assert.equal(jfVersion('latest'), null)
  assert.ok(jfCompare('12.10', '12.4') > 0)
  assert.deepEqual(parseDetect('HP_TAG=12.3\nHP_VER=12.3.0\nHP_RUN=1\n'), { tag: '12.3', version: '12.3', running: true })
  assert.equal(parseDetect('HP_NONE=1'), null)
  const s = upgradeScript('12.4', '20261201-010203')
  assert.ok(s.indexOf('compose pull') < s.indexOf('up -d'))
  assert.match(s, /restore\(\)/); assert.match(s, /docker-compose\.yml\.hyperprox-20261201-010203/)
  assert.throws(() => upgradeScript('12.4; rm -rf /', 'x')); assert.throws(() => upgradeScript('12.4', '$(id)'))
  assert.match(jellyfinProvider.rollback({} as any, null), /docker compose up -d/)
})

// ── service: fixes and removal, with Jellyfin, Radarr and Sonarr as fakes ──
const ALL = () => [
  { Id: F1, Type: 'Movie', Name: 'Film', ProductionYear: 2001, Path: '/media/movies/Film/Film.mkv', MediaSources: [{ Size: 3e9 }], ProviderIds: { Tmdb: '5' } },
  { Id: F2, Type: 'Movie', Name: 'Film', ProductionYear: 2001, Path: '/media/movies/Film (2)/Film.mkv', MediaSources: [{ Size: 1e9 }], ProviderIds: { Tmdb: '5' } },
  { Id: SH, Type: 'Series', Name: 'Unmanaged', ProviderIds: { Tvdb: '9' } }]

function fakeDeps(o: { streaming?: string[]; radarr?: boolean; settings?: Record<string, string> } = {}) {
  const deleted: string[] = []; const audits: string[] = []; const ran: string[] = []; const posts: string[] = []
  const jf: any = {
    get: async (p: string) => {
      if (p.startsWith('/Users')) return [{ Id: 'u1', Policy: { IsAdministrator: true } }]
      if (p.startsWith('/Sessions')) return (o.streaming ?? []).map(id => ({ NowPlayingItem: { Id: id } }))
      if (p.startsWith('/ScheduledTasks')) return [{ Key: 'RefreshLibrary', State: 'Running', Id: 'task1', CurrentProgressPercentage: 1 }]
      if (p.startsWith('/Library/VirtualFolders')) return [{ ItemId: 'L1', Name: 'Movies', CollectionType: 'movies' }]
      if (p.startsWith('/System/Info')) return {}
      if (p.startsWith('/Items?Ids=') || p.startsWith('/Items?ParentId')) return { TotalRecordCount: 2, Items: ALL().filter((i: any) => !p.startsWith('/Items?Ids=') || (new URL('http://x' + p).searchParams.get('Ids') ?? '').split(',').includes(i.Id)) }
      if (false) return { Items: [
        { Id: F1, Type: 'Movie', Name: 'Film', ProductionYear: 2001, Path: '/media/movies/Film/Film.mkv', MediaSources: [{ Size: 3e9 }], ProviderIds: { Tmdb: '5' } },
        { Id: F2, Type: 'Movie', Name: 'Film', ProductionYear: 2001, Path: '/media/movies/Film (2)/Film.mkv', MediaSources: [{ Size: 1e9 }], ProviderIds: { Tmdb: '5' } },
        { Id: SH, Type: 'Series', Name: 'Unmanaged', ProviderIds: { Tvdb: '9' } }] }
      throw new Error('unexpected ' + p)
    },
    delete: async (p: string) => { deleted.push('JF ' + p) }, post: async (p: string) => { posts.push(p); return null },
  }
  const radarr: any = {
    get: async (p: string) => (p.startsWith('/api/v3/movie?tmdbId=') ? (o.radarr === false ? [] : [{ id: 7, path: '/m/Film' }]) : deleted.includes('RADARR') ? null : { id: 7, path: '/m/Film' }),
    delete: async (p: string) => { deleted.push('RADARR'); deleted.push(p) },
  }
  const d: RemoveDeps = {
    settings: async () => o.settings ?? { jellyfin_guest: 'n1:301', delete_node: 'n1', delete_roots: '/media/movies=/srv/movies' },
    nodeRun: async (_n, s) => { ran.push(s); return { code: 0, output: '' } }, client: async () => jf,
    sonarr: async () => ({ get: async () => [], delete: async () => null } as any), radarr: async () => radarr,
    audit: async a => { audits.push(a) }, now: () => NOW,
    hostDelete: async step => { deleted.push('HOST ' + step.hostPath + ' keep ' + step.keepHostPath); return { removed: true, message: 'Deleted' } },
  }
  return { d, deleted, audits, ran, posts }
}

test('removal goes through Radarr (by TMDb id), skips what no Arr manages, and never calls Jellyfin\'s delete', async () => {
  const f = fakeDeps()
  const plan = await previewRemoval('owner', [F1, SH], f.d)
  assert.equal(plan.items.length, 1); assert.equal(plan.items[0].via, 'radarr'); assert.equal(plan.skipped.length, 1); assert.match(plan.skipped[0].reason, /never deletes through Jellyfin/)
  const out = await remove('owner', plan.id, 'ann@example.test', f.d)
  assert.equal(out.results[0].removed, true)
  assert.ok(f.deleted.some(x => x.includes('deleteFiles=true') && x.includes('addImportExclusion=true')))
  assert.ok(!f.deleted.some(x => x.startsWith('JF ')), 'Jellyfin\'s own delete is never used')
  assert.ok(f.audits.every(a => a.startsWith('jellyfin.media.')) && f.audits.length === 2)
  await assert.rejects(remove('owner', plan.id, 'x', f.d), /expired/) // single use
  await assert.rejects(remove('other', (await previewRemoval('owner', [F1], f.d)).id, 'x', f.d), /someone else/)
})

test('something playing right now is never removed, and bad input is refused', async () => {
  const f = fakeDeps({ streaming: [F1] })
  const plan = await previewRemoval('o', [F1], f.d)
  assert.match(plan.items[0].blocked ?? '', /watching/)
  assert.equal(plan.totalBytes, 0)
  await assert.rejects(previewRemoval('o', ['../etc'], f.d)); await assert.rejects(previewRemoval('o', [], f.d))
  const g = fakeDeps(); const p2 = await previewRemoval('o', [F1], g.d)
  const g2 = fakeDeps({ streaming: [F1] }); g2.d.client = async () => g.d.client() as any
  const live = await (async () => { const h = fakeDeps(); const pl = await previewRemoval('o', [F1], h.d); h.d.client = async () => ({ ...(await fakeDeps({ streaming: [F1] }).d.client() as any) }); return remove('o', pl.id, 'x', h.d) })()
  assert.equal(live.results[0].removed, false); assert.match(live.results[0].message, /watching/); void p2
})

test('an extra copy is removed by file on the node, keeping the other, and only under the configured folders', async () => {
  const f = fakeDeps()
  const plan = await previewCopyRemoval('o', F2, F1, f.d)
  assert.equal(plan.items[0].via, 'host')
  assert.deepEqual(plan.items[0].step, { kind: 'host-file', node: 'n1', root: '/srv/movies', hostPath: '/srv/movies/Film (2)/Film.mkv', keepHostPath: '/srv/movies/Film/Film.mkv' })
  await assert.rejects(previewCopyRemoval('o', F2, F2, f.d))
  await assert.rejects(previewCopyRemoval('o', F2, F1, fakeDeps({ settings: {} }).d), /needs/)
})

test('fixes: rescan stops the stuck scan then starts one; restart needs to know the guest and checks it answers', async () => {
  const f = fakeDeps()
  assert.match(await rescan(f.d), /new scan/)
  assert.deepEqual(f.posts, ['/Library/Refresh'])
  assert.deepEqual(guestOf({ jellyfin_guest: 'n1:301' }), { node: 'n1', vmid: 301 }); assert.equal(guestOf({ jellyfin_guest: 'n1:301; rm' }), null)
  assert.match(await restart(f.d, async () => {}), /answers again/)
  assert.match(f.ran[0], /pct exec 301 .*docker compose restart jellyfin/)
  await assert.rejects(restart(fakeDeps({ settings: {} }).d, async () => {}), /where Jellyfin runs/)
  const lib = await readLibrary(f.d, NOW)
  assert.equal(lib.libraries[0].name, 'Movies'); assert.equal(lib.duplicates.length, 1)
})

test('every action is operator-gated and confirmed in the page; the lists are a read', () => {
  for (const p of ['/api/plugins/jellyfin/library/preview', '/api/plugins/jellyfin/library/remove', '/api/plugins/jellyfin/fix/rescan', '/api/plugins/jellyfin/fix/restart']) {
    assert.equal(requiredRole('POST', p), 'operator', p)
  }
  for (const p of ['/api/plugins/jellyfin/library/remove', '/api/plugins/jellyfin/fix/rescan', '/api/plugins/jellyfin/fix/restart']) assert.equal(needsReconfirm('POST', p), true, p)
  assert.equal(requiredRole('GET', '/api/plugins/jellyfin/library'), 'viewer')
})
