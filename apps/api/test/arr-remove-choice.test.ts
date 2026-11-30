// "Remove…" on a queue item: the option -> API-call mapping, the unmonitor call per app, read-after-write, client-side
// id filtering, a plain qBittorrent download no app owns, and the gating (admin only, tokens refused, confirm, audit).
// All titles are made up.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { requiredRole, needsReconfirm } from '../src/lib/roles'
import { buildArrQueueRoutes } from '../src/routes/arr-queue'
import { ActionRefusal, choiceCall, planAction, runAction, runTorrentRemove, type ActionDeps, type ActionRequest } from '../src/lib/arr-queue/actions'
import { unownedOf } from '../src/lib/arr-queue/plain'
import type { CoreEndpointClient } from '../src/lib/plugin-host'
import { signIn } from './fakes/app'
import { FakeBroker } from './fakes/fake-broker'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken, tokenForbidden } from '../src/lib/api-tokens'

const broker = new FakeBroker()
broker.addUser('viewer@example.com', 'viewer master password', 'viewer')
broker.addUser('operator@example.com', 'operator master password', 'operator')
broker.addUser('admin@example.com', 'admin master password', 'admin')
let store: MemoryApiTokenStore
before(() => {
  setBroker(broker); store = new MemoryApiTokenStore(); setApiTokenStore(store); setAuditSink({ async write() {} })
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
})
after(async () => { setApiTokenStore(null); setAuditSink(null); if (isUnlocked()) await lock('manual') })

const hash = (n: number) => String(n).padStart(40, 'a').toUpperCase()
let rid = 5000
const tv = (over: any = {}) => {
  const id = ++rid
  return { id, seriesId: 1, seasonNumber: 1, episodeId: id, series: { title: 'Example Show' }, episode: { id, seasonNumber: 1, episodeNumber: 1 }, title: 'Example.Show.S01E01.1080p.WEB', size: 4e9, sizeleft: 1e9, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', statusMessages: [], downloadId: hash(id), protocol: 'torrent', ...over }
}
const film = (over: any = {}) => { const id = ++rid; return { id, movieId: 700 + id, movie: { id: 700 + id }, title: 'Example.Film.2020.1080p', size: 4e9, sizeleft: 1e9, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', statusMessages: [], downloadId: hash(id), protocol: 'torrent', ...over } }
const album = (over: any = {}) => { const id = ++rid; return { id, albumId: 900 + id, album: { id: 900 + id }, title: 'Example.Artist.Album.FLAC', size: 4e8, sizeleft: 1e8, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', statusMessages: [], downloadId: hash(id), protocol: 'torrent', ...over } }

/** A fake Arr. Its queue read ignores every query (as Sonarr ignores `seriesId=`) and returns it all; it remembers monitoring. */
function fakeArr(rows: any[], opts: { putFails?: boolean; ignorePut?: boolean } = {}) {
  const log = { gets: [] as string[], deletes: [] as Array<{ p: string; ids: number[] }>, puts: [] as Array<{ p: string; body: any }>, posts: [] as any[] }
  const monitored = new Map<number, boolean>()
  const client = {
    async get(p: string) {
      log.gets.push(p)
      const m = /\/(?:episode|movie|album)\/(\d+)$/.exec(p)
      if (m) return { id: Number(m[1]), monitored: monitored.get(Number(m[1])) ?? true }
      return { totalRecords: rows.length, records: rows.slice() }
    },
    async deleteBody(p: string, body: any) { log.deletes.push({ p, ids: body.ids }); for (const id of body.ids) { const i = rows.findIndex(r => r.id === id); if (i >= 0) rows.splice(i, 1) } return null },
    async put(p: string, body: any) {
      log.puts.push({ p, body }); if (opts.putFails) throw new Error('boom')
      if (!opts.ignorePut) for (const id of body.episodeIds ?? body.movieIds ?? body.albumIds ?? []) monitored.set(id, body.monitored)
      return []
    },
    async post(_p: string, body: any) { log.posts.push(body); return { id: 1 } },
  } as unknown as CoreEndpointClient
  return { client, log, rows, monitored }
}
function fakeQbit(torrents: any[], opts: { stubborn?: boolean } = {}) {
  const log = { gets: [] as string[], forms: [] as Array<{ p: string; f: any }> }
  const client = {
    async get(p: string) { log.gets.push(p); return torrents.slice() },
    async postForm(p: string, f: any) {
      log.forms.push({ p, f })
      if (!opts.stubborn && p.endsWith('/torrents/delete')) { const i = torrents.findIndex(t => String(t.hash).toLowerCase() === String(f.hashes).toLowerCase()); if (i >= 0) torrents.splice(i, 1) }
      return null
    },
  } as any
  return { client, log }
}
const mkDeps = (s: any, r: any = null, l: any = null, q: any = null, audits: any[] = []): ActionDeps => ({
  sonarr: async () => s, radarr: async () => r, lidarr: async () => l, qbit: async () => q,
  audit: async (action, details) => { audits.push({ action, details }) },
})
const req = (o: Partial<ActionRequest> & { action: ActionRequest['action'] }): ActionRequest => ({ instance: 'sonarr', ...o })
const refusal = async (p: Promise<unknown>, code: string) => { await assert.rejects(p, (e: any) => e instanceof ActionRefusal && e.code === code, `expected ${code}`) }
const noWait = async () => {}

// ── the option -> API call mapping ───────────────────────────────────────────

test('mapping: each option is exactly one combination of blocklist, skipRedownload and unmonitor', () => {
  assert.deepEqual(choiceCall('another'), { blocklist: true, skipRedownload: false, unmonitor: false })
  assert.deepEqual(choiceCall('stop'), { blocklist: true, skipRedownload: true, unmonitor: true })
  assert.deepEqual(choiceCall('just'), { blocklist: false, skipRedownload: true, unmonitor: false })
})

for (const [choice, qs, unmon] of [['another', 'blocklist=true&skipRedownload=false', false], ['stop', 'blocklist=true&skipRedownload=true', true], ['just', 'blocklist=false&skipRedownload=true', false]] as const) {
  test(`sonarr ${choice}: removes with ${qs}${unmon ? ', then unmonitors the episode' : ', and never unmonitors'}`, async () => {
    const mine = tv({ downloadId: 'MINE' }), other = tv(), other2 = tv({ seriesId: 2 })
    const fa = fakeArr([other, mine, other2]); const q = fakeQbit([])
    const out = await runAction(mkDeps(fa.client, null, null, q.client), req({ action: 'remove-choice', downloadId: 'd:MINE', choice }), 'a@example.com', { delay: noWait })
    assert.equal(fa.log.deletes.length, 1)
    assert.equal(fa.log.deletes[0].p, `/api/v3/queue/bulk?removeFromClient=true&${qs}`)
    assert.deepEqual(fa.log.deletes[0].ids, [mine.id], 'only the named download is removed')
    assert.equal(fa.rows.length, 2, 'the others are still queued')
    assert.equal(fa.log.posts.length, 0, 'no search is started by HyperProx: the app does its own')
    assert.equal(fa.log.puts.length, unmon ? 1 : 0)
    if (unmon) {
      assert.equal(fa.log.puts[0].p, '/api/v3/episode/monitor')
      assert.deepEqual(fa.log.puts[0].body, { episodeIds: [mine.episodeId], monitored: false })
      assert.equal(fa.monitored.get(mine.episodeId), false); assert.equal(fa.monitored.get(other.episodeId), undefined, 'no other episode is touched')
      assert.equal(out.result!.verified!.unmonitored, true)
      assert.match(out.result!.summary, /Files already in your library were not touched/)
    }
    assert.equal(out.result!.verified!.goneFromQueue, true)
    assert.ok(fa.log.gets.every(g => !/[?&]seriesId=/.test(g)), 'no seriesId filter is ever sent')
  })
}

test('radarr and lidarr: stop unmonitors the film by movie/editor and the album by album/monitor', async () => {
  const f = film(); const fr = fakeArr([f])
  const o1 = await runAction(mkDeps(null, fr.client), req({ action: 'remove-choice', instance: 'radarr', downloadId: `d:${f.downloadId}`, choice: 'stop' }), 'a@example.com', { delay: noWait })
  assert.equal(fr.log.puts[0].p, '/api/v3/movie/editor'); assert.deepEqual(fr.log.puts[0].body, { movieIds: [f.movieId], monitored: false })
  assert.equal(o1.result!.verified!.unmonitored, true)
  const a = album(); const fl = fakeArr([a])
  const o2 = await runAction(mkDeps(null, null, fl.client), req({ action: 'remove-choice', instance: 'lidarr', downloadId: `d:${a.downloadId}`, choice: 'stop' }), 'a@example.com', { delay: noWait })
  assert.equal(fl.log.deletes[0].p, '/api/v1/queue/bulk?removeFromClient=true&blocklist=true&skipRedownload=true')
  assert.equal(fl.log.puts[0].p, '/api/v1/album/monitor'); assert.deepEqual(fl.log.puts[0].body, { albumIds: [a.albumId], monitored: false })
  assert.equal(o2.result!.verified!.unmonitored, true)
})

test('stop: a pack unmonitors every episode it covered, and only those', async () => {
  const eps = Array.from({ length: 5 }, (_, i) => tv({ downloadId: 'PACK', title: 'Example.Show.S01.1080p', episode: { id: 0, seasonNumber: 1, episodeNumber: i + 1 } }))
  const bystander = tv()
  const fa = fakeArr([...eps, bystander])
  await runAction(mkDeps(fa.client), req({ action: 'remove-choice', downloadId: 'd:PACK', choice: 'stop' }), 'a@example.com', { delay: noWait })
  assert.deepEqual([...fa.log.puts[0].body.episodeIds].sort(), eps.map(r => r.episodeId).sort())
  assert.equal(fa.monitored.get(bystander.episodeId), undefined)
})

// ── read after write ─────────────────────────────────────────────────────────

test('read after write: a torrent still in qBittorrent is reported, and one that is gone is confirmed', async () => {
  const r = tv({ downloadId: hash(1) })
  const q = fakeQbit([{ hash: hash(1).toLowerCase() }, { hash: hash(2).toLowerCase() }])
  const fa = fakeArr([r])
  const deps = { ...mkDeps(fa.client, null, null, q.client), qbit: async () => ({ ...q.client, get: async () => [{ hash: hash(1).toLowerCase() }, { hash: hash(2).toLowerCase() }] }) as any }
  const out = await runAction(deps, req({ action: 'remove-choice', downloadId: `d:${hash(1)}`, choice: 'just' }), 'a@example.com', { delay: noWait })
  assert.equal(out.result!.verified!.goneFromClient, false)
  assert.ok(out.result!.notes.some(n => /qBittorrent still lists/.test(n)))
  const r2 = tv({ downloadId: hash(3) }); const q2 = fakeQbit([{ hash: hash(3).toLowerCase() }, { hash: hash(4).toLowerCase() }])
  // The fake Arr does not tell qBittorrent: the client's list is read after the removal and does not contain the hash.
  const fb = fakeArr([r2]); q2.client.get = async () => [{ hash: hash(4).toLowerCase() }]
  const o2 = await runAction(mkDeps(fb.client, null, null, q2.client), req({ action: 'remove-choice', downloadId: `d:${hash(3)}`, choice: 'just' }), 'a@example.com', { delay: noWait })
  assert.equal(o2.result!.verified!.goneFromClient, true)
})

test('read after write: an app that does not show the item unmonitored is reported, not hidden', async () => {
  const r = tv({ downloadId: 'X' }); const fa = fakeArr([r], { ignorePut: true })
  const out = await runAction(mkDeps(fa.client), req({ action: 'remove-choice', downloadId: 'd:X', choice: 'stop' }), 'a@example.com', { delay: noWait })
  assert.equal(out.result!.verified!.unmonitored, false)
  assert.ok(out.result!.notes.some(n => /did not show every one as unmonitored/.test(n)))
  const fb = fakeArr([tv({ downloadId: 'Y' })], { putFails: true })
  await refusal(runAction(mkDeps(fb.client), req({ action: 'remove-choice', downloadId: 'd:Y', choice: 'stop' }), 'a@example.com', { delay: noWait }), 'unmonitor_failed')
})

// ── client-side id filtering ─────────────────────────────────────────────────

test('ids: only the rows carrying the named downloadId are removed; an unknown id removes nothing; a bad id is refused', async () => {
  const a = tv({ downloadId: 'AAA' }), b = tv({ downloadId: 'BBB' })
  const fa = fakeArr([a, b])
  await refusal(runAction(mkDeps(fa.client), req({ action: 'remove-choice', downloadId: 'd:NOPE', choice: 'just' }), 'a@example.com'), 'gone')
  await refusal(runAction(mkDeps(fa.client), req({ action: 'remove-choice', downloadId: '../x', choice: 'just' }), 'a@example.com'), 'bad_request')
  assert.equal(fa.log.deletes.length, 0)
  await runAction(mkDeps(fa.client), req({ action: 'remove-choice', downloadId: 'd:AAA', choice: 'just' }), 'a@example.com', { delay: noWait })
  assert.deepEqual(fa.log.deletes[0].ids, [a.id]); assert.deepEqual(fa.rows.map(r => r.id), [b.id])
})

test('plan: a choice is required; stop on an unmatched download is refused (nothing to unmonitor); the plan carries no row ids to the browser', () => {
  const unmatched = tv({ downloadId: 'U', episodeId: undefined, episode: undefined })
  assert.throws(() => planAction([tv({ downloadId: 'Z' })], req({ action: 'remove-choice', downloadId: 'd:Z' })), (e: any) => e.code === 'bad_request')
  assert.throws(() => planAction([unmatched], req({ action: 'remove-choice', downloadId: 'd:U', choice: 'stop' })), (e: any) => e.code === 'nothing_to_unmonitor')
  const p = planAction([unmatched], req({ action: 'remove-choice', downloadId: 'd:U', choice: 'just' }))
  assert.equal(p.unmonitor, undefined); assert.equal(p.blocklist, false); assert.equal(p.skipRedownload, true)
})

test('preview changes nothing and records nothing; audit is written first and carries the choice', async () => {
  const audits: any[] = []; const fa = fakeArr([tv({ downloadId: 'S1' })])
  await runAction(mkDeps(fa.client, null, null, null, audits), req({ action: 'remove-choice', downloadId: 'd:S1', choice: 'stop' }), 'a@example.com', { preview: true })
  assert.equal(audits.length, 0); assert.equal(fa.log.deletes.length, 0); assert.equal(fa.log.puts.length, 0)
  await runAction(mkDeps(fa.client, null, null, null, audits), req({ action: 'remove-choice', downloadId: 'd:S1', choice: 'stop' }), 'a@example.com', { delay: noWait })
  assert.equal(audits[0].action, 'arr.queue.action'); assert.equal(audits[0].details.choice, 'stop'); assert.equal(audits[0].details.unmonitor, 'episode:1')
  assert.equal(audits.at(-1).action, 'arr.queue.action.result')
  const fb = fakeArr([tv({ downloadId: 'S2' })])
  await refusal(runAction({ ...mkDeps(fb.client), audit: async () => { throw new Error('db down') } }, req({ action: 'remove-choice', downloadId: 'd:S2', choice: 'just' }), 'a@example.com'), 'audit_unavailable')
  assert.equal(fb.log.deletes.length, 0)
})

// ── a plain qBittorrent download that no app owns ────────────────────────────

test('unowned: listed only when every configured app answered, never one an app queues', () => {
  const dlOf = (id: string) => ({ id: `d:${id}` }) as any
  const q: any = { services: { sonarr: { ok: true, configured: true }, radarr: { ok: true, configured: false }, lidarr: { ok: true, configured: false } },
    shows: [{ seasons: [{ downloads: [dlOf(hash(1))] }] }], movies: [], artists: [] }
  const torrents = [{ hash: hash(1).toLowerCase(), name: 'owned' }, { hash: hash(2).toLowerCase(), name: 'loose', progress: 0.5, size: 10 }]
  assert.deepEqual(unownedOf(q, { torrents, transfer: null }).map(t => t.name), ['loose'])
  q.services.sonarr.ok = false
  assert.deepEqual(unownedOf(q, { torrents, transfer: null }), [])
  assert.deepEqual(unownedOf(q, null), [])
})

test('torrent remove: matched by hash client-side, refused when an app owns it, removes only the download (files stay)', async () => {
  const loose = hash(9).toLowerCase(), owned = tv({ downloadId: hash(8) })
  const q = fakeQbit([{ hash: loose, name: 'Loose.Thing' }, { hash: hash(8).toLowerCase(), name: 'Owned' }])
  const fa = fakeArr([owned]); const audits: any[] = []
  await refusal(runTorrentRemove(mkDeps(fa.client, null, null, q.client, audits), hash(8), 'a@example.com'), 'owned')
  await refusal(runTorrentRemove(mkDeps(fa.client, null, null, q.client, audits), 'not-a-hash', 'a@example.com'), 'bad_request')
  await refusal(runTorrentRemove(mkDeps(fa.client, null, null, q.client, audits), hash(7), 'a@example.com'), 'gone')
  assert.equal(q.log.forms.length, 0); assert.equal(audits.length, 0)
  const prev = await runTorrentRemove(mkDeps(fa.client, null, null, q.client, audits), loose, 'a@example.com', { preview: true })
  assert.equal(prev.plan.name, 'Loose.Thing'); assert.equal(q.log.forms.length, 0)
  const out = await runTorrentRemove(mkDeps(fa.client, null, null, q.client, audits), loose, 'a@example.com')
  assert.deepEqual(q.log.forms, [{ p: '/api/v2/torrents/delete', f: { hashes: loose, deleteFiles: 'false' } }])
  assert.equal(out.result!.verified!.goneFromClient, true)
  assert.equal(audits[0].details.action, 'remove-torrent')
  assert.equal(fa.log.deletes.length, 0)
})

test('torrent remove: an app whose queue cannot be read means ownership cannot be proved, so nothing is removed', async () => {
  const loose = hash(9).toLowerCase(); const q = fakeQbit([{ hash: loose, name: 'Loose' }])
  const broken = { get: async () => { throw new Error('down') } } as any
  await refusal(runTorrentRemove(mkDeps(broken, null, null, q.client), loose, 'a@example.com'), 'queue_failed')
  assert.equal(q.log.forms.length, 0)
})

// ── gating through the real gate ─────────────────────────────────────────────

test('roles: the same admin-only, no-token, no-master-password gate covers remove-choice and remove-torrent', () => {
  assert.equal(requiredRole('POST', '/api/plugins/arrstack/queue/actions'), 'admin')
  assert.equal(tokenForbidden('POST', '/api/plugins/arrstack/queue/actions'), true)
  assert.equal(needsReconfirm('POST', '/api/plugins/arrstack/queue/actions'), false)
})

test('route: viewer, operator and an admin token are refused; confirm is required; an admin may preview and run; both actions audited', async () => {
  const fa = fakeArr([tv({ downloadId: 'S1' }), tv({ downloadId: 'S2' })])
  const q = fakeQbit([{ hash: hash(9).toLowerCase(), name: 'Loose' }]); const audits: any[] = []
  const a = Fastify({ logger: false })
  await registerGate(a); await a.register(authRoutes, { prefix: '/api/auth' })
  await a.register(buildArrQueueRoutes({ sonarr: async () => fa.client, radarr: async () => null, lidarr: async () => null, qbit: async () => q.client, audit: async (action, details) => { audits.push({ action, details }) } }), { prefix: '/api/plugins/arrstack' })
  await a.ready()
  try {
    const url = '/api/plugins/arrstack/queue/actions'
    const post = (headers: any, payload: any) => a.inject({ method: 'POST', url, headers, payload })
    const body = { action: 'remove-choice', instance: 'sonarr', downloadId: 'd:S1', choice: 'stop', confirmed: true }
    const tbody = { action: 'remove-torrent', hash: hash(9), confirmed: true }
    assert.ok([401, 423].includes((await post({}, body)).statusCode))
    const viewer = await signIn(a, 'viewer@example.com', 'viewer master password')
    const oper = await signIn(a, 'operator@example.com', 'operator master password')
    for (const b of [body, tbody]) {
      assert.equal((await post({ cookie: viewer.cookie }, b)).statusCode, 403)
      assert.equal((await post({ cookie: oper.cookie }, b)).statusCode, 403)
    }
    const tok = (await createApiToken({ name: 'bot', role: 'admin' }, 'test', store)).token
    for (const b of [body, tbody]) { const t = await post({ authorization: `Bearer ${tok}` }, b); assert.equal(t.statusCode, 403); assert.equal(JSON.parse(t.body).code, 'token_forbidden') }
    assert.equal(fa.log.deletes.length, 0); assert.equal(q.log.forms.length, 0)

    const { cookie } = await signIn(a, 'admin@example.com', 'admin master password')
    for (const b of [{ ...body, confirmed: undefined }, { ...tbody, confirmed: undefined }]) { const r = await post({ cookie }, b); assert.equal(r.statusCode, 400); assert.equal(JSON.parse(r.body).code, 'confirm_required') }
    assert.equal((await post({ cookie }, { ...body, choice: 'sideways' })).statusCode, 400)
    const prev = await post({ cookie }, { ...body, preview: true, confirmed: undefined })
    assert.equal(prev.statusCode, 200, prev.body)
    const plan = JSON.parse(prev.body).data.plan
    assert.equal(plan.choice, 'stop'); assert.equal(plan.skipRedownload, true); assert.deepEqual(plan.unmonitor, { kind: 'episode', count: 1 })
    assert.ok(!('rowIds' in plan), 'no queue row id reaches the browser')
    assert.equal(fa.log.deletes.length, 0, 'a preview changes nothing')

    const go = await post({ cookie }, body); assert.equal(go.statusCode, 200, go.body)
    assert.equal(fa.log.deletes.length, 1); assert.equal(fa.log.puts.length, 1)
    assert.equal(audits[0].details.by, 'admin@example.com'); assert.equal(audits[0].details.choice, 'stop')
    const tgo = await post({ cookie }, tbody); assert.equal(tgo.statusCode, 200, tgo.body)
    assert.equal(q.log.forms.length, 1)
    assert.ok(audits.some(x => x.details.action === 'remove-torrent'))
  } finally { await a.close() }
})
