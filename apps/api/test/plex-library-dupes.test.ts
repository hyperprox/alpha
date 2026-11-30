// Plex Library: the same title twice. One file in several libraries is one row counted once; different files for one
// title are one row listing its copies. A copy can be removed only when no Arr owns it, another copy is kept, and the
// media server agrees: it deletes that one file by path, never through Plex.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { buildPlexClearoutRoutes } from '../src/routes/plex-clearout'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken } from '../src/lib/api-tokens'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { confirmAfterReconfirm } from './fakes/confirm'
import { ClearoutService } from '../src/lib/plex-clearout/service'
import { LibraryService } from '../src/lib/plex-library/service'
import { groupRows } from '../src/lib/plex-library/copies'
import type { CoreEndpointClient } from '../src/lib/plugin-host'

const NOW = Date.UTC(2026, 5, 15)
const mv = (rk: string, title: string, year: number, tmdb: number, file: string, size: number) => ({
  ratingKey: rk, title, year, addedAt: 1_700_000_000, Guid: [{ id: `tmdb://${tmdb}` }], Location: [{ path: file.replace(/\/[^/]*$/, '') }],
  Media: [{ id: Number(rk), Part: [{ file, size }] }],
})

interface WorldOpts { preferred?: string; configured?: boolean; radarrDown?: boolean }

function world(opts: WorldOpts = {}) {
  const configured = opts.configured ?? true
  const calls: string[] = []
  const movie = { id: 5, title: 'Dune', year: 2021, tmdbId: 438631, path: '/m/DTS/Dune', monitored: true, statistics: { sizeOnDisk: 31e9 }, movieFile: { id: 55, path: '/m/DTS/Dune/Dune.mkv' } }
  const lib: Record<string, any[]> = {
    '1': [mv('10', 'Dune', 2021, 438631, '/m/Movies/Dune/Dune.mkv', 9e9), mv('11', 'Heat', 1995, 949, '/m/Shared/Heat.mkv', 5e9), mv('12', 'Alien', 1979, 348, '/m/Movies/Alien/Alien.mkv', 4e9)],
    '3': [mv('30', 'Dune', 2021, 438631, '/m/DTS/Dune/Dune.mkv', 31e9), mv('31', 'Heat', 1995, 949, '/m/Shared/Heat.mkv', 5e9)],
  }
  const plex: CoreEndpointClient = {
    async get(p) {
      calls.push(`plex GET ${p}`)
      if (p === '/status/sessions') return { MediaContainer: { Metadata: [] } }
      if (p === '/:/prefs') return { MediaContainer: { Setting: [{ id: 'allowMediaDeletion', value: false }] } }
      if (p === '/accounts') return { MediaContainer: { Account: [] } }
      const sec = /^\/library\/sections\/(\d)\/all/.exec(p)
      if (sec) return { MediaContainer: { totalSize: lib[sec[1]].length, Metadata: lib[sec[1]] } }
      if (p.startsWith('/library/sections')) return { MediaContainer: { Directory: [{ key: '1', type: 'movie', title: 'Movies' }, { key: '3', type: 'movie', title: 'DTS Movies' }] } }
      if (p.startsWith('/status/sessions/history/all')) return { MediaContainer: { totalSize: 0, Metadata: [] } }
      throw new Error(`unexpected ${p}`)
    },
    async delete(p) { calls.push(`plex DELETE ${p}`); return null },
    async image() { throw new Error('no') }, async put() { throw new Error('no') },
    async trigger(p) { calls.push(`plex SCAN ${p}`) },
  }
  const radarr: CoreEndpointClient = {
    async get(p) {
      calls.push(`radarr GET ${p}`)
      if (opts.radarrDown) throw new Error('Arr Stack returned HTTP 503')
      if (p === '/api/v3/movie') return [movie, { id: 6, title: 'Heat', year: 1995, tmdbId: 949, path: '/m/Shared', statistics: { sizeOnDisk: 5e9 }, movieFile: { id: 66, path: '/m/Shared/Heat.mkv' } }]
      throw new Error(`unexpected ${p}`)
    },
    async delete(p) { calls.push(`radarr DELETE ${p}`); return null },
    async put(p) { calls.push(`radarr PUT ${p}`); return null },
    async image() { throw new Error('no') }, async trigger() {},
  }
  const audits: string[] = []
  const option = async (k: string) => (k === 'preferred_folders' ? opts.preferred : k === 'delete_node' ? (configured ? 'node1' : undefined) : k === 'delete_roots' ? (configured ? '/m=/host/m' : undefined) : undefined)
  const deps = {
    plex: async () => plex, sonarr: async () => null, radarr: async () => radarr, option, now: () => NOW,
    audit: async (a: string) => { audits.push(a) },
    hostDelete: async (step: any) => { calls.push(`host DELETE ${step.node} ${step.hostPath} keep=${step.keepHostPath}`); return { removed: true, message: 'Deleted' } },
  }
  const clearout = new ClearoutService(deps)
  return { calls, clearout, lib: new LibraryService(clearout), audits, movie }
}

test('the same file in two libraries is one row, in both, counted once', async () => {
  const { rows } = await world().lib.list()
  const heat = rows.filter(r => r.title === 'Heat')
  assert.equal(heat.length, 1)
  assert.equal(heat[0].duplicate, false)
  assert.deepEqual(heat[0].inLibraries.sort(), ['DTS Movies', 'Movies'])
  assert.deepEqual(heat[0].sections.sort(), ['1', '3'])
  assert.equal(heat[0].sizeBytes, 5e9, 'once, not twice')
})

test('different files for one title: one row, both copies listed, the extra one counted as wasted, ownership marked', async () => {
  const { rows } = await world({ preferred: 'DTS' }).lib.list()
  const dune = rows.filter(r => r.title === 'Dune')
  assert.equal(dune.length, 1)
  assert.equal(dune[0].duplicate, true)
  assert.equal(dune[0].sizeBytes, 40e9)
  assert.equal(dune[0].wastedBytes, 9e9)
  const keep = dune[0].copies.find(c => c.keep)!
  assert.deepEqual(keep.files, ['/m/DTS/Dune/Dune.mkv'])
  assert.equal(keep.owned, true)
  assert.equal(keep.removable, false, 'never the copy to keep')
  const extra = dune[0].copies.find(c => !c.keep)!
  assert.equal(extra.owned, false)
  assert.equal(extra.removable, true)
  assert.equal((await world().lib.list(false)).rows.find(r => r.title === 'Dune')!.copies.every(c => c.files.length === 0), true, 'a viewer gets no paths')
})

test('with nothing preferred the copy Radarr owns is the one suggested to keep', async () => {
  const { rows } = await world().lib.list()
  assert.deepEqual(rows.find(r => r.title === 'Dune')!.copies.find(c => c.keep)!.files, ['/m/DTS/Dune/Dune.mkv'])
})

test('a title with no ids is matched by title and year', () => {
  const r = (id: string, section: string) => ({ id: `movie:${id}`, kind: 'movie' as const, ratingKey: id, title: 'Old Film', year: 1950, section, sectionTitle: section, sizeBytes: 1, plays: 0, viewers: 0, lastPlayed: null, addedAt: 0, art: null, watchers: 0, marked: 0, via: 'plex' as const, keptBy: null, refused: null })
  const m = (id: string, f: string) => [`movie:${id}`, { files: [{ path: f, sizeBytes: 1 }], folder: '/x', managed: null }] as any
  const rows = groupRows([r('1', 'a'), r('2', 'b')], new Map([m('1', '/x/a.mkv'), m('2', '/y/a.mkv')]))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].duplicate, true)
})

test('an unowned copy is removed by path on the media server: only that file, the kept copy named, never Plex or Radarr', async () => {
  const w = world({ preferred: 'DTS' })
  const p = await w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid')
  const it = p.items[0]
  assert.equal(it.via, 'host')
  assert.deepEqual(it.step, { kind: 'host-file', node: 'node1', root: '/host/m', hostPath: '/host/m/Movies/Dune/Dune.mkv', keepHostPath: '/host/m/DTS/Dune/Dune.mkv' })
  assert.equal(it.blocked, null, 'Plex deletion being off does not matter: Plex is not used')
  assert.equal(p.totalBytes, 9e9)
  const r = await w.lib.remove(p.id, 'sid', 'admin@example.com')
  assert.equal(r.results[0].removed, true, r.results[0].message)
  assert.ok(w.calls.includes('host DELETE node1 /host/m/Movies/Dune/Dune.mkv keep=/host/m/DTS/Dune/Dune.mkv'))
  assert.equal(w.calls.some(c => c.startsWith('plex DELETE') || c.startsWith('radarr DELETE') || c.startsWith('radarr PUT')), false)
  assert.ok(w.calls.includes('plex SCAN /library/sections/1/refresh?path=%2Fm%2FMovies%2FDune'), 'only that folder is refreshed')
  assert.deepEqual(w.audits, ['plex.media.remove.start', 'plex.media.remove.result'])
})

test('a copy an Arr owns, or the copy to keep, is never offered', async () => {
  const a = world({ preferred: 'DTS' })
  await assert.rejects(() => a.lib.preview({ kind: 'copy', ratingKey: '30', filePath: '/m/DTS/Dune/Dune.mkv' }, 'sid'), /suggested to keep/)
  const b = world({ preferred: 'Movies' })
  await assert.rejects(() => b.lib.preview({ kind: 'copy', ratingKey: '30', filePath: '/m/DTS/Dune/Dune.mkv' }, 'sid'), /owns this copy/, 'Radarr owns it, and an unowned duplicate exists')
  await assert.rejects(() => b.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid'), /suggested to keep/)
  assert.equal(b.calls.some(c => c.includes('DELETE')), false)
})

test('when Radarr cannot be read, nothing is removable: ownership cannot be told', async () => {
  const w = world({ radarrDown: true, preferred: 'DTS' })
  const dune = (await w.lib.list()).rows.find(r => r.title === 'Dune')!
  assert.equal(dune.copies.some(c => c.removable), false)
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid'), /did not answer/)
})

test('without a server and media folders set, a copy is blocked with its path and nothing is held', async () => {
  const w = world({ preferred: 'DTS', configured: false })
  const p = await w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid')
  assert.match(p.items[0].blocked ?? '', /by hand: \/m\/Movies\/Dune\/Dune\.mkv/)
  await assert.rejects(() => w.lib.remove(p.id, 'sid'), /expired/)
})

test('a copy that is the only one, or a file that is not the copy’s, is refused', async () => {
  const w = world()
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '12', filePath: '/m/Movies/Alien/Alien.mkv' }, 'sid'), /no other copy/)
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Other.mkv' }, 'sid'), /not this copy/)
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '11', filePath: '/m/Shared/Heat.mkv' }, 'sid'), /no other copy/, 'one file in two libraries is not a duplicate')
})

test('several copies in one plan: each is checked on its own, the unsafe ones are skipped with a reason', async () => {
  const w = world({ preferred: 'DTS' })
  const p = await w.lib.preview({ kind: 'copies', copies: [{ ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, { ratingKey: '30', filePath: '/m/DTS/Dune/Dune.mkv' }, { ratingKey: '12', filePath: '/m/Movies/Alien/Alien.mkv' }] }, 'sid')
  assert.equal(p.items.length, 1)
  assert.equal(p.skipped.length, 2)
  await assert.rejects(() => w.lib.preview({ kind: 'copies', copies: [] }, 'sid'), /at least one/)
})

test('removing a host-file plan needs the administrator role even if the plan already exists', async () => {
  const w = world({ preferred: 'DTS' })
  const p = await w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid')
  await assert.rejects(() => w.lib.remove(p.id, 'sid', 'op@example.com', false), /administrator/)
  assert.equal(w.calls.some(c => c.startsWith('host DELETE')), false)
})

// ── the routes behind the real gate ─────────────────────────────────────────

const L = '/api/plugins/plex/library'
const broker = new FakeBroker()
broker.addUser('op@example.com', 'operator master password', 'operator')
broker.addUser('admin@example.com', 'admin master password', 'admin')
const tokens = new MemoryApiTokenStore()
let app: FastifyInstance
const wr = world({ preferred: 'DTS' })
const COPY = { kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }

before(async () => {
  setBroker(broker); setApiTokenStore(tokens); setAuditSink({ async write() {} })
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  app = confirmAfterReconfirm(Fastify({ logger: false }))
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildPlexClearoutRoutes({ service: () => wr.clearout, library: () => wr.lib }), { prefix: '/api/plugins/plex' })
  await app.ready()
})
after(async () => { setApiTokenStore(null); setAuditSink(null); if (isUnlocked()) await lock('manual'); await app.close() })

test('removing a copy: an operator is refused at the preview (one copy or several), an administrator may preview, an API token never removes', async () => {
  const op = (await signIn(app, 'op@example.com', 'operator master password')).cookie
  assert.equal((await app.inject({ method: 'POST', url: `${L}/preview`, headers: { cookie: op }, payload: COPY })).statusCode, 403)
  assert.equal((await app.inject({ method: 'POST', url: `${L}/preview`, headers: { cookie: op }, payload: { kind: 'copies', copies: [COPY] } })).statusCode, 403)
  const admin = (await signIn(app, 'admin@example.com', 'admin master password')).cookie
  const pv = await app.inject({ method: 'POST', url: `${L}/preview`, headers: { cookie: admin }, payload: COPY })
  assert.equal(pv.statusCode, 200, pv.body)
  assert.equal(pv.json().data.items[0].via, 'host')
  const t = (await createApiToken({ name: 'auto', role: 'admin' }, 'test', tokens)).token
  const byToken = await app.inject({ method: 'POST', url: `${L}/remove`, headers: { authorization: `Bearer ${t}` }, payload: { previewId: pv.json().data.id } })
  assert.equal(byToken.statusCode, 403)
  const first = await app.inject({ method: 'POST', url: `${L}/remove`, headers: { cookie: admin }, payload: { previewId: pv.json().data.id } })
  assert.equal(first.json().code, 'confirm_required', 'confirmed first')
  assert.equal(wr.calls.some(c => c.startsWith('host DELETE')), false, 'nothing was deleted')
  await app.inject({ method: 'POST', url: '/api/auth/reconfirm', headers: { cookie: admin }, payload: { password: 'admin master password' } })
  const done = await app.inject({ method: 'POST', url: `${L}/remove`, headers: { cookie: admin }, payload: { previewId: pv.json().data.id } })
  assert.equal(done.statusCode, 200, done.body)
  assert.equal(done.json().data.results[0].removed, true)
})
