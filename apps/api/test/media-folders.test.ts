import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appLibraries, checkFolders, groupMaps, idmapLines, mountPoints, planMounts, readOnlyConflicts, remapsUid33, sharedVerdict, takesMediaFolders,
} from '../src/lib/media-folders/logic'
import { applyScript, browseScript, groupAccess, parseBrowse, parsePresence, parseRoots } from '../src/lib/media-folders/scripts'
import { browse, getSaved, planFor, putSaved, type MediaDeps } from '../src/lib/media-folders/service'

const F = (path: string, kind: any = 'movies', readOnly = false) => ({ path, kind, readOnly })

test('checkFolders refuses system paths, traversal, nesting and duplicates', () => {
  assert.ok(checkFolders([{ path: '/etc', kind: 'movies' }]).errors.length)
  assert.ok(checkFolders([{ path: '/mnt/a/../etc', kind: 'movies' }]).errors.length)
  assert.ok(checkFolders([{ path: '/mnt/media', kind: 'tv' }, { path: '/mnt/media/tv', kind: 'tv' }]).errors.length)
  assert.ok(checkFolders([{ path: '/mnt/m', kind: 'tv' }, { path: '/mnt/m', kind: 'tv' }]).errors.length)
  assert.ok(checkFolders([{ path: '/mnt/m', kind: 'bogus' }]).errors.length)
  assert.ok(checkFolders([{ path: '/mnt/m x', kind: 'tv' }]).errors.length)
  const ok = checkFolders([{ path: '/mnt/media/movies/', kind: 'movies', readOnly: true }])
  assert.deepEqual(ok.folders, [F('/mnt/media/movies', 'movies', true)])
})

test('mount points are unique', () => {
  assert.deepEqual(mountPoints([F('/mnt/a/x'), F('/mnt/b/kids'), F('/mnt/c/tv', 'tv')]), ['/media/movies', '/media/movies-kids', '/media/tv'])
})

test('shared only when the path exists on every node', () => {
  assert.equal(sharedVerdict({ path: '/p', nodes: { a: true, b: true } }).shared, true)
  const v = sharedVerdict({ path: '/p', nodes: { a: true, b: false } })
  assert.equal(v.shared, false); assert.deepEqual(v.missingOn, ['b'])
})

test('planMounts: ro, shared, warning for unshared, skips taken slots', () => {
  const r = planMounts([F('/mnt/m/movies', 'movies', true), F('/srv/tv', 'tv')],
    [{ path: '/mnt/m/movies', nodes: { a: true, b: true } }, { path: '/srv/tv', nodes: { a: true, b: false } }], [1])
  assert.equal(r.mounts[0].mp, 'mp2')
  assert.equal(r.mounts[0].spec, '/mnt/m/movies,mp=/media/movies,backup=0,ro=1,shared=1')
  assert.equal(r.mounts[1].spec, '/srv/tv,mp=/media/tv,backup=0')
  assert.match(r.mounts[1].warnings[0], /cannot be migrated/)
})

test('idmap maps groups only and never touches uid 33', () => {
  const { maps } = groupMaps([1000, 1000, 5000])
  assert.deepEqual(maps, [{ ctGid: 2000, hostGid: 1000 }, { ctGid: 2001, hostGid: 5000 }])
  const lines = idmapLines(maps)
  assert.equal(lines[0], 'lxc.idmap: u 0 100000 65536')
  assert.ok(lines.includes('lxc.idmap: g 2000 1000 1'))
  assert.ok(lines.includes('lxc.idmap: g 2002 102002 63534'))
  assert.equal(remapsUid33(lines), false)
  assert.equal(remapsUid33(['lxc.idmap: u 33 1033 1']), true)
  assert.deepEqual(groupMaps([0, 100500]).maps, [])
  assert.deepEqual(idmapLines([]), [])
})

test('applyScript: pct set per mount, whole-file rewrite, never an append to the guest config', () => {
  const { mounts } = planMounts([F('/mnt/m/movies', 'movies', true)], [{ path: '/mnt/m/movies', nodes: { a: true } }])
  const s = applyScript({ vmid: 742, mounts, maps: [{ ctGid: 2000, hostGid: 1000 }] })
  assert.match(s, /pct set "\$V" -mp1 '\/mnt\/m\/movies,mp=\/media\/movies,backup=0,ro=1,shared=1'/)
  assert.match(s, /cat "\$TMP" > "\$CONF"/)
  assert.ok(!/>>\s*"?\$CONF/.test(s))
  assert.match(s, /root:1000:1/)
  assert.ok(!/lxc\.idmap: u (?!0 100000)/.test(s))
  assert.throws(() => applyScript({ vmid: 5, mounts, maps: [] }))
})

test('app libraries by type', () => {
  const m = planMounts([F('/a/m', 'movies'), F('/a/t', 'tv'), F('/a/mu', 'music'), F('/a/p', 'photos')], []).mounts
  assert.deepEqual(appLibraries('jellyfin', m).map(l => l.type), ['movies', 'tvshows', 'music', 'homevideos'])
  assert.deepEqual(appLibraries('plex', m).map(l => l.type), ['movie', 'show', 'artist', 'photo'])
  assert.deepEqual(appLibraries('arr-stack', m).map(l => l.type), ['radarr', 'sonarr', 'lidarr'])
  assert.deepEqual(appLibraries('immich', m).map(l => l.path), ['/media/photos'])
  assert.deepEqual(appLibraries('unmanic', m).map(l => l.name), ['Movies', 'TV'])
  assert.equal(takesMediaFolders('wordpress'), false)
  assert.equal(readOnlyConflicts('unmanic', [F('/a', 'movies', true)]).length, 1)
  assert.equal(readOnlyConflicts('jellyfin', [F('/a', 'movies', true)]).length, 0)
})

test('parsers and group access', () => {
  assert.deepEqual(parseBrowse('@@here /mnt/m 1000 775 ceph\n@@dir a 1000 755\n'), { path: '/mnt/m', gid: 1000, mode: '775', fs: 'ceph', dirs: [{ name: 'a', gid: 1000, mode: '755' }] })
  assert.deepEqual(parseRoots('@@root /mnt/cephfs ceph\n@@local /mnt\n@@local /mnt/cephfs'), [{ path: '/mnt/cephfs', fs: 'ceph' }, { path: '/mnt', fs: 'folder' }])
  assert.deepEqual(parsePresence('@@has /a 1\n@@has /b 0'), { '/a': true, '/b': false })
  assert.deepEqual(groupAccess('750'), { read: true, write: false })
  assert.deepEqual(groupAccess('770'), { read: true, write: true })
  assert.throws(() => browseScript('/mnt/../etc'))
})

function fakeDeps(over: Partial<MediaDeps> & { has?: Record<string, Record<string, boolean>> } = {}): MediaDeps & { saved: any[]; audits: any[] } {
  const saved: any[] = []; const audits: any[] = []
  return {
    saved, audits,
    nodes: async () => ['n1', 'n2'],
    nodeRun: async (node, script) => {
      if (script.includes('@@has')) return { code: 0, output: [...script.matchAll(/@@has (\S+) [01]/g)].map(m => `@@has ${m[1]} ${(over.has?.[node]?.[m[1]] ?? true) ? 1 : 0}`).join('\n') }
      if (script.includes('@@here')) return { code: 0, output: '@@here /mnt/m/movies 1000 750 ceph\n' }
      return { code: 0, output: '' }
    },
    load: async () => saved[saved.length - 1] ?? null,
    save: async d => { saved.push(d) },
    audit: async (a, r, d) => { audits.push({ a, r, d }) },
    now: () => new Date('2026-12-01T00:00:00Z'),
  }
}

test('planFor: checks every node, maps the folder group, warns on unwritable', async () => {
  const d = fakeDeps({ has: { n2: { '/mnt/m/movies': false } } })
  const p = await planFor('jellyfin', [F('/mnt/m/movies')], 'n1', d)
  assert.deepEqual(p.errors, [])
  assert.equal(p.mounts[0].shared, false)
  assert.deepEqual(p.maps, [{ ctGid: 2000, hostGid: 1000 }])
  assert.ok(p.warnings.some(w => /cannot be migrated/.test(w)))
  assert.ok(p.warnings.some(w => /cannot write/.test(w)))
  const p2 = await planFor('jellyfin', [F('/mnt/m/movies', 'movies', true)], 'n1', fakeDeps())
  assert.equal(p2.mounts[0].shared, true); assert.ok(!p2.warnings.some(w => /cannot write/.test(w)))
  assert.ok((await planFor('wordpress', [F('/mnt/m/movies')], 'n1', d)).errors.length)
  assert.ok((await planFor('unmanic', [F('/mnt/m/movies', 'movies', true)], 'n1', d)).errors.length)
  assert.ok((await planFor('jellyfin', [F('/mnt/x')], 'n1', fakeDeps({ has: { n1: { '/mnt/x': false } } }))).errors[0].includes('does not exist on n1'))
})

test('browse refuses system folders before reaching the node', async () => {
  let ran = 0
  const d = { nodeRun: async () => { ran++; return { code: 0, output: '' } } }
  await assert.rejects(browse('n1', '/etc/pve', d))
  await assert.rejects(browse('n1', '/mnt/../etc', d))
  assert.equal(ran, 0)
})

test('saved folders: remembered, audited, re-checked on read', async () => {
  const d = fakeDeps()
  const r = await putSaved([F('/mnt/m/movies')], 'owner-test', d)
  assert.equal(r.saved?.updatedBy, 'owner-test'); assert.equal(d.audits[0].a, 'catalogue.media-folders.save')
  assert.deepEqual((await getSaved(d)).folders, [F('/mnt/m/movies')])
  assert.ok((await putSaved([{ path: '/etc', kind: 'tv' }], 'x', d)).errors.length)
  d.saved.push({ folders: [{ path: '/etc', kind: 'tv' }] })
  assert.deepEqual((await getSaved(d)).folders, [])
})
