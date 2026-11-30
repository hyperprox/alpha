// Plex Library: the same title twice. One file in several libraries is one row counted once; different files for one
// title are one row listing its copies, and removing a copy deletes only that file, through Radarr, never Plex.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ClearoutService } from '../src/lib/plex-clearout/service'
import { LibraryService } from '../src/lib/plex-library/service'
import { groupRows } from '../src/lib/plex-library/copies'
import type { CoreEndpointClient } from '../src/lib/plugin-host'

const NOW = Date.UTC(2026, 5, 15)
const mv = (rk: string, section: string, title: string, year: number, tmdb: number, file: string, size: number) => ({
  ratingKey: rk, title, year, addedAt: 1_700_000_000, Guid: [{ id: `tmdb://${tmdb}` }], Location: [{ path: file.replace(/\/[^/]*$/, '') }],
  Media: [{ id: Number(rk), Part: [{ file, size }] }],
})

function world(opts: { preferred?: string } = {}) {
  const calls: string[] = []
  const gone = new Set<number>()
  const movie = { id: 5, title: 'Dune', year: 2021, tmdbId: 438631, path: '/m/DTS/Dune', monitored: true, statistics: { sizeOnDisk: 31e9 } }
  const lib: Record<string, any[]> = {
    '1': [mv('10', '1', 'Dune', 2021, 438631, '/m/Movies/Dune/Dune.mkv', 9e9), mv('11', '1', 'Heat', 1995, 949, '/m/Shared/Heat.mkv', 5e9), mv('12', '1', 'Alien', 1979, 348, '/m/Movies/Alien/Alien.mkv', 4e9)],
    '3': [mv('30', '3', 'Dune', 2021, 438631, '/m/DTS/Dune/Dune.mkv', 31e9), mv('31', '3', 'Heat', 1995, 949, '/m/Shared/Heat.mkv', 5e9)],
  }
  const plex: CoreEndpointClient = {
    async get(p) {
      calls.push(`plex GET ${p}`)
      if (p === '/status/sessions') return { MediaContainer: { Metadata: [] } }
      if (p === '/:/prefs') return { MediaContainer: { Setting: [{ id: 'allowMediaDeletion', value: true }] } }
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
      if (p === '/api/v3/movie') return [movie, { id: 6, title: 'Heat', year: 1995, tmdbId: 949, path: '/m/Shared', statistics: { sizeOnDisk: 5e9 } }]
      if (p === '/api/v3/movie/5') return movie
      if (p === '/api/v3/moviefile?movieId=5') return [{ id: 55, movieId: 5, path: '/m/DTS/Dune/Dune.mkv' }]
      if (p === '/api/v3/moviefile/55') { if (gone.has(55)) throw new Error('Arr Stack returned HTTP 404'); return { id: 55, movieId: 5, path: '/m/DTS/Dune/Dune.mkv' } }
      throw new Error(`unexpected ${p}`)
    },
    async delete(p) { calls.push(`radarr DELETE ${p}`); if (p === '/api/v3/moviefile/55') gone.add(55); return null },
    async put(p, body: any) { calls.push(`radarr PUT ${p} monitored=${body?.monitored}`); movie.monitored = body.monitored; return null },
    async image() { throw new Error('no') }, async trigger() {},
  }
  const audits: string[] = []
  const clearout = new ClearoutService({ plex: async () => plex, sonarr: async () => null, radarr: async () => radarr, option: async k => (k === 'preferred_folders' ? opts.preferred : undefined), now: () => NOW,
    audit: async a => { audits.push(a) } })
  return { calls, clearout, lib: new LibraryService(clearout), audits, movie }
}

test('the same file in two libraries is one row, in both, counted once', async () => {
  const w = world()
  const { rows } = await w.lib.list()
  const heat = rows.filter(r => r.title === 'Heat')
  assert.equal(heat.length, 1)
  assert.equal(heat[0].duplicate, false)
  assert.deepEqual(heat[0].inLibraries.sort(), ['DTS Movies', 'Movies'])
  assert.deepEqual(heat[0].sections.sort(), ['1', '3'])
  assert.equal(heat[0].sizeBytes, 5e9, 'once, not twice')
})

test('different files for one title: one row, both copies listed, the extra one counted as wasted', async () => {
  const w = world({ preferred: 'DTS' })
  const { rows } = await w.lib.list()
  const dune = rows.filter(r => r.title === 'Dune')
  assert.equal(dune.length, 1)
  assert.equal(dune[0].duplicate, true)
  assert.equal(dune[0].copies.length, 2)
  assert.equal(dune[0].sizeBytes, 40e9)
  assert.equal(dune[0].wastedBytes, 9e9)
  const keep = dune[0].copies.filter(c => c.keep)
  assert.equal(keep.length, 1)
  assert.deepEqual(keep[0].files, ['/m/DTS/Dune/Dune.mkv'], 'the preferred folder is the suggestion')
  assert.equal(rows.filter(r => r.title === 'Alien').length, 1)
  const hidden = (await w.lib.list(false)).rows.find(r => r.title === 'Dune')!
  assert.deepEqual(hidden.copies.map(c => c.files), [[], []], 'a viewer gets no paths')
})

test('with nothing marked preferred the copy Radarr manages is the one suggested to keep', async () => {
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

test('removing a copy Radarr owns: only that file, unmonitored first, read back, never through Plex', async () => {
  const w = world({ preferred: 'Movies' })
  const p = await w.lib.preview({ kind: 'copy', ratingKey: '30', filePath: '/m/DTS/Dune/Dune.mkv' }, 'sid')
  assert.equal(p.items.length, 1)
  const it = p.items[0]
  assert.equal(it.via, 'radarr')
  assert.deepEqual(it.step, { kind: 'arr-moviefile', arrId: 5, fileId: 55, path: '/m/DTS/Dune/Dune.mkv', unmonitor: true })
  assert.equal(it.blocked, null)
  assert.equal(p.totalBytes, 31e9)
  const r = await w.lib.remove(p.id, 'sid', 'admin@example.com')
  assert.equal(r.results[0].removed, true, r.results[0].message)
  assert.ok(w.calls.indexOf('radarr PUT /api/v3/movie/5 monitored=false') < w.calls.indexOf('radarr DELETE /api/v3/moviefile/55'), 'unmonitor first')
  assert.equal(w.calls.some(c => c.startsWith('plex DELETE')), false, 'Plex never deletes')
  assert.equal(w.calls.some(c => c === 'radarr DELETE /api/v3/movie/5'), false, 'never the whole film')
  assert.deepEqual(w.audits, ['plex.media.remove.start', 'plex.media.remove.result'])
})

test('a copy nothing owns is blocked with its path: Radarr tracks the other file, and Plex is not used', async () => {
  const w = world({ preferred: 'DTS' })
  const p = await w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Dune.mkv' }, 'sid')
  assert.match(p.items[0].blocked ?? '', /never deletes through Plex/)
  assert.match(p.items[0].blocked ?? '', /\/m\/Movies\/Dune\/Dune\.mkv/)
  await assert.rejects(() => w.lib.remove(p.id, 'sid'), /expired/, 'a blocked plan is never held')
  assert.equal(w.calls.some(c => c.includes('DELETE')), false)
})

test('a copy that is the only one, or a file that is not the copy’s, is refused', async () => {
  const w = world()
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '12', filePath: '/m/Movies/Alien/Alien.mkv' }, 'sid'), /no other copy/)
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '10', filePath: '/m/Movies/Dune/Other.mkv' }, 'sid'), /not this copy/)
  await assert.rejects(() => w.lib.preview({ kind: 'copy', ratingKey: '11', filePath: '/m/Shared/Heat.mkv' }, 'sid'), /no other copy/, 'one file in two libraries is not a duplicate')
})
