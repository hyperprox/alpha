// Media folders made into libraries in Plex, Unmanic and Tdarr, against fakes shaped like the real answers seen from throwaway
// containers of each app: Plex (unclaimed: POST /library/sections answers 201 and lists the section), Unmanic (library/write with
// id 0 makes a new library), Tdarr 2.86 (cruddb insert and getAll).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addMediaLibraries } from '../src/lib/transcode/plex'
import { addUnmanicLibraries, addTdarrLibraries } from '../src/lib/transcode/setup'

const ok = (body: unknown, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) })

test('plex: each movie, show and music folder becomes a library, read back; photos are left for the person; existing ones are kept', async () => {
  const dirs: any[] = [{ title: 'Movies', Location: [{ path: '/media/movies' }] }]
  const posts: string[] = []
  const http: any = async (r: any) => {
    if (r.method === 'GET') return ok({ MediaContainer: { Directory: dirs } })
    const q = new URL(r.url).searchParams; posts.push(`${q.get('type')}:${q.get('location')}:${q.get('agent')}`)
    dirs.push({ title: q.get('name'), Location: [{ path: q.get('location') }] }); return ok({}, 201)
  }
  const d: any = { http, wait: async () => {} }
  const out = await addMediaLibraries(d, 'http://x:32400', [
    { name: 'Movies', path: '/media/movies', type: 'movie' }, { name: 'TV', path: '/media/tv', type: 'show' },
    { name: 'Music', path: '/media/music', type: 'artist' }, { name: 'Photos', path: '/media/photos', type: 'photo' },
  ])
  assert.deepEqual(posts, ['show:/media/tv:tv.plex.agents.series', 'artist:/media/music:tv.plex.agents.music'])
  assert.match(out, /Added TV, Music/); assert.match(out, /\/media\/photos left for you/)
  const lost: any = { http: async (r: any) => r.method === 'GET' ? ok({ MediaContainer: { Directory: [] } }) : ok({}, 201), wait: async () => {} }
  await assert.rejects(addMediaLibraries(lost, 'http://x', [{ name: 'TV', path: '/media/tv', type: 'show' }]), /did not list the TV library/)
})

test('unmanic: a new library per folder (id 0), none duplicated, and a library it does not keep is an error', async () => {
  const libs: any[] = [{ id: 1, path: '/library' }]; const writes: any[] = []
  const http: any = async (r: any) => {
    const p = new URL(r.url).pathname
    if (p.endsWith('/settings/libraries')) return ok({ libraries: libs })
    if (p.endsWith('/settings/library/write')) { writes.push(r.json.library_config); libs.push({ id: libs.length + 1, path: r.json.library_config.path }); return ok({ success: true }) }
    return ok({}, 404)
  }
  const d: any = { http, wait: async () => {} }
  const out = await addUnmanicLibraries(d, 'http://x:8888/unmanic/api/v2', [{ name: 'Movies', path: '/media/movies' }, { name: 'Again', path: '/library' }], false)
  assert.deepEqual(writes.map(w => [w.id, w.name, w.path, w.enable_scanner]), [[0, 'Movies', '/media/movies', false]])
  assert.match(out, /Added Movies/)
  const drop: any = { http: async (r: any) => new URL(r.url).pathname.endsWith('/settings/libraries') ? ok({ libraries: [] }) : ok({ success: true }), wait: async () => {} }
  await assert.rejects(addUnmanicLibraries(drop, 'http://x/unmanic/api/v2', [{ name: 'Movies', path: '/media/movies' }], false), /did not keep the Movies library/)
})

test('tdarr: a library per folder with processing off, none duplicated, read back', async () => {
  const db: any[] = []; const inserts: any[] = []
  const http: any = async (r: any) => {
    const m = r.json.data
    if (m.mode === 'getAll') return ok(db)
    if (m.mode === 'insert') { inserts.push(m.obj); db.push(m.obj); return ok(db.slice(-1)) }
    return ok({}, 400)
  }
  const d: any = { http, wait: async () => {} }
  const out = await addTdarrLibraries(d, 'http://x:8265', [{ name: 'Movies', path: '/media/movies' }, { name: 'TV', path: '/media/tv' }], (() => { let n = 0; return () => `id${++n}` })())
  assert.deepEqual(inserts.map(i => [i._id, i.folder, i.processLibrary, i.folderWatching]), [['id1', '/media/movies', false, false], ['id2', '/media/tv', false, false]])
  assert.match(out, /Processing is off/)
  assert.match(await addTdarrLibraries(d, 'http://x', [{ name: 'Movies', path: '/media/movies' }], () => 'zz'), /already had libraries/)
})
