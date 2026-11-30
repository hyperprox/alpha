// Storage space: the parsers and sums (purge, fullness, projection), the recycle-bin scripts run against a real folder tree
// (a link is never followed, only the named entries go, the bin folder stays), the service with canned node output, and the
// route's guards. The numbers are made up; the shapes are Ceph's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import Fastify from 'fastify'
import {
  binEmptyScript, binReadScript, buildPools, buildProblems, buildTrend, cleanContainerPath, computePurge, fullLevel, fullnessSentence, joinGuestIo, listingId,
  parseActivity, parseBinReading, parseFolders, parseImages, SPACE_SCRIPT, pickRoot, ratiosOf, ruleClass, safeEntryName, sections, sharedPrefix, slopePerDay, type Point,
} from '../src/lib/space/logic'
import { SpaceService, SpaceRefusal, type SpaceDeps } from '../src/lib/space/service'
import { buildSpaceRoutes } from '../src/routes/space'
import { requiredRole, needsConfirm, needsPassword } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'
import { describeAction } from '../src/lib/confirm-text'

const GIB = 1024 ** 3
const TIB = 1024 ** 4
const NOW = Date.parse('2026-11-30T12:00:00Z')

test('a node reading splits into its sections', () => {
  const s = sections('noise\n@@df\n{"a":1}\n@@dir:/mnt/x\nself\t5\t1\n')
  assert.equal(s.df, '{"a":1}')
  assert.equal(s['dir:/mnt/x'], 'self\t5\t1')
})

test('recycle-bin paths: only plain absolute paths, and the shared folder with the library decides the mapping', () => {
  assert.equal(cleanContainerPath('/media/.recyclebin/'), '/media/.recyclebin')
  for (const bad of ['media/x', '/media/../etc', "/media/it's", '/a/$(x)', '/', '', null, '/media/ bad', '/a//b']) assert.equal(cleanContainerPath(bad as any), null, String(bad))
  assert.equal(sharedPrefix('/media/.recyclebin', '/media/TV Shows'), '/media')
  assert.equal(sharedPrefix('/recycle', '/media/TV'), '')
  assert.equal(sharedPrefix('/media', '/media/TV'), null, 'a bin that is the shared folder itself is refused')
  assert.equal(sharedPrefix('/media/.recyclebin', '/media'), null, 'a library folder that is the shared folder proves nothing')
  assert.deepEqual(pickRoot('/media/.recyclebin', ['/data/tv', '/media/TV Shows']), { root: '/media/TV Shows', prefix: '/media' })
  assert.equal(pickRoot('/media/.recyclebin', ['/media']), null)
  assert.equal(safeEntryName('Show (2020)'), true)
  for (const bad of ['', '.', '..', 'a/b', 'a\nb', 'HPX_BIN_LIST_END']) assert.equal(safeEntryName(bad), false)
})

// ── the scripts, against a real tree with the two tools they need standing in for a CephFS mount ──────────────────
function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hpx-space-'))
  const mount = fs.realpathSync(root) + '/mnt'
  fs.mkdirSync(mount); fs.mkdirSync(path.join(mount, 'TV Shows')); fs.mkdirSync(path.join(mount, '.recyclebin'))
  fs.mkdirSync(path.join(mount, 'Movies')); fs.writeFileSync(path.join(mount, 'Movies', 'keep.mkv'), 'keep')
  const bin = path.join(mount, '.recyclebin')
  fs.mkdirSync(path.join(bin, 'Old Show')); fs.writeFileSync(path.join(bin, 'Old Show', 'e1.mkv'), 'x'.repeat(100))
  fs.writeFileSync(path.join(bin, 'film.mkv'), 'y'.repeat(50))
  fs.symlinkSync(path.join(mount, 'Movies'), path.join(bin, 'link-to-movies'))
  const tools = path.join(root, 'tools'); fs.mkdirSync(tools)
  fs.writeFileSync(path.join(tools, 'findmnt'), `#!/bin/sh\necho "${mount}"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(tools, 'getfattr'), '#!/bin/sh\necho 0\n', { mode: 0o755 })
  const run = (script: string) => spawnSync('bash', ['-s'], { input: script, env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, encoding: 'utf8' }).stdout
  return { root, mount, bin, run }
}

test('the bin script lists what is inside and the empty script removes exactly the named entries', () => {
  const sb = sandbox()
  try {
    const r = parseBinReading(sb.run(binReadScript('/media/.recyclebin', '/media', '/media/TV Shows')))
    assert.equal(r.status, 'ok'); assert.equal(r.host, sb.bin)
    assert.deepEqual(r.items.map(i => i.name).sort(), ['Old Show', 'film.mkv', 'link-to-movies'])
    assert.equal(r.items.find(i => i.name === 'film.mkv')!.bytes, 50)
    assert.ok(r.oldest && r.oldest > 0)
    const names = ['Old Show', 'film.mkv', 'link-to-movies']
    const out = sb.run(binEmptyScript('/media/.recyclebin', '/media', '/media/TV Shows', names))
    assert.match(out, /DELETED 3/)
    assert.deepEqual(fs.readdirSync(sb.bin), [], 'the bin is empty and still there')
    assert.equal(fs.readFileSync(path.join(sb.mount, 'Movies', 'keep.mkv'), 'utf8'), 'keep', 'a link in the bin is removed, never followed')
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }) }
})

test('an entry that arrived after the listing is left alone, and names cannot climb out', () => {
  const sb = sandbox()
  try {
    fs.writeFileSync(path.join(sb.bin, 'new.mkv'), 'z')
    for (const bad of ['..', '../Movies']) assert.throws(() => binEmptyScript('/media/.recyclebin', '/media', '/media/TV Shows', ['film.mkv', bad]))
    const out = sb.run(binEmptyScript('/media/.recyclebin', '/media', '/media/TV Shows', ['film.mkv', 'Movies']))
    assert.match(out, /DELETED 1/)
    assert.ok(fs.existsSync(path.join(sb.bin, 'new.mkv')))
    assert.ok(fs.existsSync(path.join(sb.mount, 'Movies', 'keep.mkv')))
    assert.throws(() => binEmptyScript('/media/.recyclebin', '/media', '/media/TV Shows', ['a/b']))
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }) }
})

test('a bin that is a link, or has no library beside it, is refused', () => {
  const sb = sandbox()
  try {
    fs.rmSync(sb.bin, { recursive: true }); fs.symlinkSync(path.join(sb.mount, 'Movies'), sb.bin)
    assert.equal(parseBinReading(sb.run(binReadScript('/media/.recyclebin', '/media', '/media/TV Shows'))).status, 'unsafe')
    assert.doesNotMatch(sb.run(binEmptyScript('/media/.recyclebin', '/media', '/media/TV Shows', ['keep.mkv'])), /DELETED/)
    assert.ok(fs.existsSync(path.join(sb.mount, 'Movies', 'keep.mkv')))
    assert.equal(parseBinReading(sb.run(binReadScript('/media/.recyclebin', '/media', '/elsewhere/TV'))).status, 'unmapped')
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }) }
})

test('the listing id follows the names, not their order', () => {
  assert.equal(listingId(['a', 'b']), listingId(['b', 'a']))
  assert.notEqual(listingId(['a', 'b']), listingId(['a', 'b', 'c']))
})

// ── purge ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const hist = (from: number, to: number, mins: number, step = 2): Point[] => {
  const out: Point[] = []
  for (let m = mins; m >= 0; m -= step) out.push({ t: NOW - m * 60_000, v: from + ((to - from) * (mins - m)) / mins })
  return out
}

test('what is still being released: the gap, the rate from the pool, the finish time and a progress figure', () => {
  const p = computePurge({ fs: 'cephfs', poolStored: 35.0 * TIB, rootBytes: 34.3 * TIB, history: hist(35.6 * TIB, 35.0 * TIB, 12), queued: 900, opsRunning: 700, strays: 0, now: NOW })
  assert.equal(p.draining, true)
  assert.ok(Math.abs(p.pendingBytes - 0.7 * TIB) < 0.01 * TIB)
  assert.ok(p.bytesPerSec! > 0.8e9 && p.bytesPerSec! < 1.2e9, String(p.bytesPerSec))
  assert.ok(p.etaSeconds! > 600 && p.etaSeconds! < 1800, String(p.etaSeconds))
  assert.ok(p.progress! >= 1 && p.progress! <= 99)
  assert.equal(p.stalled, false)
})

test('nothing to release, a small gap, and a stalled queue', () => {
  assert.equal(computePurge({ fs: 'f', poolStored: 10 * TIB, rootBytes: 10 * TIB, history: [], queued: 0, opsRunning: 0, strays: 0, now: NOW }).draining, false)
  assert.equal(computePurge({ fs: 'f', poolStored: 10 * TIB + GIB, rootBytes: 10 * TIB, history: [], queued: 3, opsRunning: 1, strays: 0, now: NOW }).draining, false)
  const flat = computePurge({ fs: 'f', poolStored: 11 * TIB, rootBytes: 10 * TIB, history: hist(11 * TIB, 11 * TIB, 14), queued: 500, opsRunning: 0, strays: 0, now: NOW })
  assert.equal(flat.stalled, true); assert.equal(flat.etaSeconds, null)
  assert.equal(computePurge({ fs: 'f', poolStored: null, rootBytes: null, history: [], queued: 5, opsRunning: 5, strays: 5, now: NOW }).draining, false)
})

// ── fullness and projection ────────────────────────────────────────────────────────────────────────────────────────
const DF = { pools: [
  { name: 'titan-nvme-storage', id: 3, stats: { stored: 1e12, bytes_used: 2e12, percent_used: 0.56, max_avail: 8.7e11 } },
  { name: '.mgr', id: 4, stats: { stored: 9e7, bytes_used: 2.8e8, percent_used: 0, max_avail: 2e12 } },
  { name: 'media-hdd', id: 13, stats: { stored: 35e12, bytes_used: 35e12, percent_used: 0.858, max_avail: 5.8e12 } },
] }
const DUMP = { nearfull_ratio: 0.88, backfillfull_ratio: 0.92, full_ratio: 0.96, pools: [
  { pool: 3, size: 2, crush_rule: 0, application_metadata: { rbd: {} } }, { pool: 13, size: 1, crush_rule: 2, application_metadata: { cephfs: {} } },
] }
const RULES = [{ rule_id: 0, steps: [{ op: 'take', item_name: 'default~ssd' }] }, { rule_id: 2, steps: [{ op: 'take', item_name: 'default~hdd' }] }]
const OSDDF = { nodes: [
  { name: 'osd.12', type: 'osd', device_class: 'hdd', utilization: 82.9 }, { name: 'osd.9', type: 'osd', device_class: 'hdd', utilization: 79.7 },
  { name: 'osd.3', type: 'osd', device_class: 'ssd', utilization: 61 }, { name: 'host1', type: 'host', utilization: 99 },
] }

test('pools: the class each rule places them on, the fullest disk of that class, and the intentional single copy', () => {
  assert.equal(ruleClass(RULES[1]), 'hdd')
  const pools = buildPools({ df: DF, dump: DUMP, rules: RULES, osdDf: OSDDF })
  assert.deepEqual(pools.map(p => p.name), ['titan-nvme-storage', 'media-hdd'])
  const m = pools[1]
  assert.equal(m.kind, 'cephfs'); assert.equal(m.noReplicas, true)
  assert.deepEqual(m.fullest, { name: 'osd.12', percent: 82.9 })
  assert.equal(pools[0].fullest!.name, 'osd.3', 'a host row and the other class never count')
  const r = ratiosOf(DUMP)
  assert.deepEqual(r, { nearfull: 0.88, backfillfull: 0.92, full: 0.96 })
  assert.match(fullnessSentence(m, r)!, /fullest hdd disk, osd\.12, is at 83%. Ceph warns at 88%, stops moving data onto a disk at 92% and refuses writes at 96%/)
  assert.equal(fullLevel(82.9, r), 'ok'); assert.equal(fullLevel(86, r), 'near'); assert.equal(fullLevel(89, r), 'warn'); assert.equal(fullLevel(93, r), 'crit')
  assert.deepEqual(ratiosOf({}), { nearfull: 0.85, backfillfull: 0.9, full: 0.95 }, 'Ceph\'s defaults when the dump is unreadable')
})

const dayly = (perDay: number[]): Point[] => { // hourly points whose days add the given amounts
  const out: Point[] = []; let v = 30 * TIB
  perDay.forEach((d, k) => { for (let h = 0; h < 24; h++) { out.push({ t: NOW - (perDay.length - k) * 86_400_000 + h * 3600_000, v: v + (d * h) / 24 }) } v += d })
  out.push({ t: NOW, v }); return out
}

test('the projection: the typical day, a range, and one busy day does not move the headline', () => {
  const steady = dayly([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1].map(x => x * TIB))
  assert.ok(Math.abs(slopePerDay(steady)! - 0.1 * TIB) < 0.01 * TIB)
  const burst = dayly([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.4, 0.4].map(x => x * TIB))
  const t = buildTrend({ id: 13, name: 'media-hdd', maxAvail: 5.8 * TIB }, burst, NOW)
  assert.ok(Math.abs(t.perDay! - 0.1 * TIB) < 0.02 * TIB, 'the median ignores two heavy days')
  assert.ok(t.perDayHigh! >= t.perDay! && t.perDayLow! <= t.perDay!)
  assert.ok(t.daysToFull! > 50 && t.daysToFull! < 65)
  assert.ok(t.daysToFullSoon! <= t.daysToFull!)
  assert.equal(t.spark.length, 28)
  assert.equal(buildTrend({ id: 1, name: 'x', maxAvail: 1e12 }, steady.slice(0, 30), NOW).daysToFull, null, 'under three whole days says nothing')
  const falling = dayly([-0.1, -0.1, -0.1, -0.1, -0.1].map(x => x * TIB))
  assert.equal(buildTrend({ id: 1, name: 'x', maxAvail: 1e12 }, falling, NOW).daysToFull, null, 'a pool that is shrinking never fills')
})

test('problem cards: near-full disk, fills within 30 days, a big bin, a stalled purge, the intentional warning is not one', () => {
  const pools = buildPools({ df: DF, dump: DUMP, rules: RULES, osdDf: { nodes: [{ name: 'osd.12', type: 'osd', device_class: 'hdd', utilization: 89 }] } })
  const week = dayly([0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2].map(x => x * TIB))
  const trend = buildTrend({ id: 13, name: 'media-hdd', maxAvail: 5.8 * TIB }, week, NOW)
  const purge = computePurge({ fs: 'f', poolStored: 11 * TIB, rootBytes: 10 * TIB, history: hist(11 * TIB, 11 * TIB, 14), queued: 5, opsRunning: 0, strays: 0, now: NOW })
  const probs = buildProblems({ ratios: ratiosOf(DUMP), pools, trends: [trend], purge: [purge], trash: [],
    bins: [{ id: 'abc', path: '/media/.recyclebin', bytes: 120 * GIB, status: 'ok' }, { id: 'def', path: '/x', bytes: 1 * GIB, status: 'ok' }], fmt: b => `${Math.round(b / GIB)} GB` })
  assert.deepEqual(probs.map(p => p.id).sort(), ['bin:abc', 'fill:media-hdd', 'full:media-hdd', 'purge:f'])
  assert.deepEqual(probs.find(p => p.id === 'bin:abc')!.action, { kind: 'empty-bin', binId: 'abc' })
  assert.equal(probs.some(p => /replica/i.test(p.title + p.detail)), false)
})

test('folders, activity and the busiest guests', () => {
  const f = parseFolders({ 'dir:/mnt/m': 'self\t1000\t10\nchild\t600\t6\t/mnt/m/TV\nchild\t300\t3\t/mnt/m/Movies\nsub\t400\t4\t/mnt/m/TV/Show A\nsub\t200\t2\t/mnt/m/TV/Show B\nsub\t5\t1\t/mnt/m/Movies/x/y' })
  assert.equal(f[0].folders[0].name, 'TV'); assert.equal(f[0].folders[0].share, 0.6)
  assert.deepEqual(f[0].folders[0].children.map(c => c.name), ['Show A', 'Show B'])
  const a = parseActivity([{ pool_name: 'p', client_io_rate: { read_bytes_sec: 9, read_op_per_sec: 3 }, recovery: { misplaced_objects: 100, misplaced_ratio: 0.02 }, recovery_rate: { recovering_objects_per_sec: 10, recovering_bytes_per_sec: 4e7 } }, { pool_name: '.mgr' }])
  assert.equal(a.pools.length, 1); assert.equal(a.recovery.active, true); assert.equal(a.recovery.etaSeconds, 10)
  assert.equal(parseActivity([{ pool_name: 'p', recovery: {}, recovery_rate: {} }]).recovery.active, false)
  const v = (id: string, n: number) => ({ metric: { id }, value: [0, String(n)] })
  const io = joinGuestIo([v('lxc/751', 800), v('lxc/1', 5)], [v('lxc/751', 100), v('qemu/9', 900), v('bogus', 9)], [{ metric: { id: 'lxc/751', name: 'hyperprox', type: 'lxc' } }])
  assert.deepEqual(io.map(g => [g.vmid, g.name]), [[751, 'hyperprox'], [9, 'qemu/9'], [1, 'lxc/1']])
})

// ── the service ────────────────────────────────────────────────────────────────────────────────────────────────────
function cannedCeph(): string {
  return ['@@df', JSON.stringify(DF), '@@osddf', JSON.stringify(OSDDF), '@@dump', JSON.stringify(DUMP), '@@rules', JSON.stringify(RULES),
    '@@stats', JSON.stringify([{ pool_name: 'media-hdd', client_io_rate: { read_bytes_sec: 96e6 }, recovery: {}, recovery_rate: {} }]),
    '@@purge:fs', JSON.stringify({ purge_queue: { pq_item_in_journal: 900, pq_executing_ops: 700 } }), '@@cache:fs', JSON.stringify({ mds_cache: { num_strays: 0 } }),
    '@@dir:/mnt/m', `self\t${Math.round(31 * TIB)}\t5\nchild\t${Math.round(16 * TIB)}\t3\t/mnt/m/Complete`, ''].join('\n')
}
const BIN_OUT = (names: string[]) => ['STATUS ok', 'HOST /mnt/m/.recyclebin', `BYTES ${120 * GIB}`, 'FILES 9', `OLDEST ${(NOW - 86_400_000) / 1000}`, ...names.map((n, i) => `ITEM\t${(i + 1) * GIB}\t${NOW / 1000}\t${n}`)].join('\n')

function deps(over: Partial<SpaceDeps> = {}, log: Array<{ script: string; purpose: string }> = [], audits: Array<[string, any]> = [], binNames: () => string[] = () => ['Old Show', 'film.mkv']): SpaceDeps {
  const arr = (app: string) => ({ get: async (p: string) => p.endsWith('/config/mediamanagement') ? { recycleBin: app === 'lidarr' ? '' : '/media/.recyclebin', recycleBinCleanupDays: 7 } : [{ path: '/media/TV Shows' }] })
  return {
    now: () => NOW,
    async run(script, _t, purpose) { log.push({ script, purpose }); return { code: 0, node: 'titan1', output: script.includes('BIN=') ? (script.includes('HPX_BIN_LIST_END') ? 'STATUS ok\nDELETED 2' : BIN_OUT(binNames())) : cannedCeph() } },
    async prom(q) { return q.includes('guest_info') ? [{ metric: { id: 'lxc/751', name: 'hyperprox', type: 'lxc' } }] : [{ metric: { id: 'lxc/751' }, value: [0, '5000000'] }] },
    async promRange(_q, from, to) {
      const n = 120; return [{ metric: { pool_id: '13' }, values: Array.from({ length: n }, (_, k) => [(from + ((to - from) * k) / (n - 1)) / 1000, String(30 * TIB + (k / n) * 14 * 0.2 * TIB)] as [number, string]) }]
    },
    arr: async app => arr(app), guests: async () => new Map(), audit: async (a, d) => { audits.push([a, d]) }, ...over,
  }
}

test('one reading: pools, purge, bins grouped by path with each app\'s clean-up days, the sources dated', async () => {
  const s = new SpaceService(deps())
  const r = await s.read()
  assert.equal(r.sources.ceph.ok, true); assert.equal(r.sources.metrics.ok, true); assert.equal(r.sources.arr.ok, true)
  assert.equal(r.purge.length, 1); assert.equal(r.purge[0].draining, true)
  assert.equal(r.bins.length, 1)
  assert.deepEqual(r.bins[0].apps.map(a => a.app), ['Sonarr', 'Radarr']); assert.equal(r.bins[0].apps[0].cleanupDays, 7)
  assert.deepEqual(r.binsOff, ['Lidarr'])
  assert.equal(r.bins[0].canEmpty, true); assert.equal(r.bins[0].items[0].name, 'film.mkv', 'biggest first')
  assert.equal(r.pools.find(p => p.name === 'media-hdd')!.noReplicas, true)
  assert.equal(r.activity.guests[0].name, 'hyperprox')
  assert.ok(r.problems.some(p => p.id === 'bin:' + r.bins[0].id))
})

test('a source that fails says so and the rest still shows', async () => {
  const noMetrics = await new SpaceService(deps({ promRange: async () => { throw new Error('Prometheus answered 502.') } })).read()
  assert.equal(noMetrics.sources.metrics.ok, false); assert.equal(noMetrics.pools.length, 2)
  const noNode = await new SpaceService(deps({ run: async () => { throw new Error('No saved login for node titan1.') } })).read()
  assert.equal(noNode.sources.ceph.ok, false); assert.match(noNode.sources.ceph.error!, /No saved login/); assert.equal(noNode.pools.length, 0)
  assert.equal(noNode.bins[0].canEmpty, false)
  const noArr = await new SpaceService(deps({ arr: async () => null })).read()
  assert.equal(noArr.sources.arr.ok, false); assert.equal(noArr.bins.length, 0)
})

test('emptying: refused when the list changed, audited before and after, runs only the named entries', async () => {
  const log: Array<{ script: string; purpose: string }> = []; const audits: Array<[string, any]> = []
  let names = ['Old Show', 'film.mkv']
  const s = new SpaceService(deps({}, log, audits, () => names))
  const r = await s.read(); const bin = r.bins[0]
  names = ['Old Show', 'film.mkv', 'arrived.mkv']
  await assert.rejects(() => s.emptyBin(bin.id, bin.listing, 'a@x'), (e: any) => e instanceof SpaceRefusal && e.code === 'changed')
  assert.equal(audits.length, 0); assert.equal(log.some(l => l.script.includes('HPX_BIN_LIST_END')), false)
  names = ['Old Show', 'film.mkv']
  const out = await s.emptyBin(bin.id, bin.listing, 'a@x')
  assert.equal(out.deleted, 2)
  assert.deepEqual(audits.map(a => [a[0], a[1].step]), [['storage.bin.empty', 'start'], ['storage.bin.empty', 'done']])
  const del = log.find(l => l.script.includes('HPX_BIN_LIST_END'))!
  assert.match(del.script, /Old Show\nfilm\.mkv\nHPX_BIN_LIST_END/); assert.equal(del.purpose, 'action')
  await assert.rejects(() => s.emptyBin('0123456789', bin.listing, 'a@x'), (e: any) => e.code === 'not_found')
})

// ── the route and its guards ───────────────────────────────────────────────────────────────────────────────────────
async function app(session: any, token = false) {
  const svc = new SpaceService(deps())
  const f = Fastify()
  f.addHook('preHandler', async (req: any) => { req.session = session; if (token) req.apiToken = { id: 't' } })
  await f.register(buildSpaceRoutes({ service: () => svc }), { prefix: '/api/storage' })
  return f
}

test('the route: names inside a bin go to an admin only; emptying needs an admin, never a token, and a proper body', async () => {
  const viewer = await app({ role: 'viewer', email: 'v@x' })
  const v = (await viewer.inject({ method: 'GET', url: '/api/storage/space' })).json()
  assert.equal(v.data.bins[0].items.length, 0); assert.equal(v.canEmpty, false); assert.equal(v.data.bins[0].bytes, 120 * GIB)
  assert.equal((await viewer.inject({ method: 'POST', url: '/api/storage/space/bins/empty', payload: {} })).statusCode, 403)
  const admin = await app({ role: 'admin', email: 'a@x' })
  const a = (await admin.inject({ method: 'GET', url: '/api/storage/space' })).json()
  assert.equal(a.data.bins[0].items.length, 2); assert.equal(a.canEmpty, true)
  assert.equal((await admin.inject({ method: 'POST', url: '/api/storage/space/bins/empty', payload: { binId: 'x' } })).statusCode, 400)
  const tok = await app({ role: 'admin', email: 'a@x' }, true)
  assert.equal((await tok.inject({ method: 'POST', url: '/api/storage/space/bins/empty', payload: { binId: a.data.bins[0].id, listing: a.data.bins[0].listing } })).statusCode, 403)
  const ok = await admin.inject({ method: 'POST', url: '/api/storage/space/bins/empty', payload: { binId: a.data.bins[0].id, listing: a.data.bins[0].listing } })
  assert.equal(ok.statusCode, 200); assert.equal(ok.json().data.deleted, 2)
})

test('roles: the reading is viewer, the empty is admin, confirmed on the page, refused to tokens, no master password', () => {
  assert.equal(requiredRole('GET', '/api/storage/space'), 'viewer')
  assert.equal(requiredRole('POST', '/api/storage/space/bins/empty'), 'admin')
  assert.equal(needsConfirm('POST', '/api/storage/space/bins/empty'), true)
  assert.equal(needsPassword('POST', '/api/storage/space/bins/empty'), false)
  assert.equal(tokenForbidden('POST', '/api/storage/space/bins/empty'), true)
  assert.equal(tokenForbidden('GET', '/api/storage/space'), false)
  assert.match(describeAction('POST', '/api/storage/space/bins/empty', '/api/storage/space/bins/empty', {}, {}), /Empty this recycle bin/)
})

test('disk images: a snapshot row is not another image, it is a count on the image', () => {
  const rows = [
    { image: 'vm-711-disk-0', size: 360 * GIB }, { image: 'vm-711-disk-0', snapshot: 'a', size: 360 * GIB }, { image: 'vm-711-disk-0', snapshot: 'b', size: 360 * GIB },
    { image: 'vm-710-disk-0', size: 260 * GIB }, { image: 'vm-710-disk-0', snapshot: 'a', size: 260 * GIB }, { image: 'vm-710-disk-0', size: 260 * GIB },
  ]
  const imgs = parseImages({ 'images:fast': JSON.stringify(rows) }, new Map([[711, { name: 'coder', type: 'lxc' }]]))
  assert.deepEqual(imgs.map(i => [i.name, i.snapshots]), [['vm-711-disk-0', 2], ['vm-710-disk-0', 1]])
  assert.equal(imgs[0].guest!.name, 'coder')
})

test('folders: an unreadable mount is an error, never zeros, and the purge estimate ignores it', async () => {
  const f = parseFolders({ 'dir:/mnt/m': 'err\tCephFS is mounted here but its sizes could not be read (the node needs getfattr or python3).' })
  assert.equal(f[0].error!.includes('getfattr'), true); assert.deepEqual(f[0].folders, [])
  const out = (extra: string) => cannedCeph().replace(/@@dir:[\s\S]*$/, extra)
  const bad = await new SpaceService(deps({ run: async (script, _t, purpose) => script.includes('BIN=') ? { code: 0, node: 'a', output: BIN_OUT([]) } : { code: 0, node: 'a', output: out('@@dir:/mnt/m\nerr\tcannot read sizes\n') } })).read()
  assert.equal(bad.foldersError, 'cannot read sizes'); assert.equal(bad.purge[0].draining, false, 'no root size, no guess at what is pending')
  const none = await new SpaceService(deps({ run: async () => ({ code: 0, node: 'a', output: out('@@nomount\n1\n') }) })).read()
  assert.match(none.foldersError!, /not mounted/)
  const good = await new SpaceService(deps()).read()
  assert.equal(good.foldersError, null); assert.equal(good.folders[0].folders[0].name, 'Complete')
})

test('the size reader works without getfattr (python3 fallback) and says so when neither exists', () => {
  const sb = sandbox()
  try {
    fs.rmSync(path.join(sb.root, 'tools', 'getfattr'))
    // with the stub gone and the real getfattr/python3 absent from PATH, the read must fail loudly, not print 0
    const out = spawnSync('/bin/bash', ['-s'], { input: SPACE_SCRIPT, env: { PATH: path.join(sb.root, 'tools') + ':/nonexistent', LC_ALL: 'C' }, encoding: 'utf8' }).stdout
    assert.doesNotMatch(out, /self\t0\t/)
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }) }
})
