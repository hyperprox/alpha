// Reads that never keep a page waiting (lib/stale-cache.ts), per-route response times (lib/latency.ts), and the
// model test that always answers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StaleCache } from '../src/lib/stale-cache'
import { LatencyLog, percentile } from '../src/lib/latency'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('cold: waits waitMs for the first read, then says pending; the read finishes and is kept', async () => {
  let loads = 0
  const c = new StaleCache<number>({ freshMs: 1000, waitMs: 30 })
  const slow = async () => { loads++; await sleep(120); return 7 }
  const t0 = Date.now()
  assert.deepEqual(await c.get('k', slow), { pending: true })
  assert.ok(Date.now() - t0 < 100, 'answered in about waitMs, not after the 120 ms read')
  assert.deepEqual(await c.get('k', slow), { pending: true }); assert.equal(loads, 1, 'one read at a time')
  await sleep(150)
  const r = await c.get('k', slow)
  assert.ok('value' in r && r.value === 7 && !r.stale)
})

test('kept: answered at once; once stale one background refresh starts and the old value is served meanwhile', async () => {
  let t = 0, loads = 0, v = 1
  const c = new StaleCache<number>({ freshMs: 100, waitMs: 30, now: () => t })
  const load = async () => { loads++; await sleep(40); return v }
  await c.get('k', load); await sleep(60)
  const a = await c.get('k', load); assert.ok('value' in a && a.value === 1 && !a.stale); assert.equal(loads, 1)
  t = 500; v = 2
  const t0 = Date.now()
  const b = await c.get('k', load); assert.ok('value' in b && b.value === 1 && b.stale); assert.ok(Date.now() - t0 < 30, 'instant')
  await c.get('k', load); assert.equal(loads, 2, 'a second asker does not start a second refresh')
  await sleep(80)
  const d = await c.get('k', load); assert.ok('value' in d && d.value === 2)
})

test('a failing refresh keeps the last good value; a failing first read throws', async () => {
  let t = 0, fail = false
  const c = new StaleCache<number>({ freshMs: 10, waitMs: 50, now: () => t })
  assert.equal((await c.get('k', async () => 5) as any).value, 5)
  t = 100; fail = true
  const r = await c.get('k', async () => { if (fail) throw new Error('down'); return 6 })
  assert.equal((r as any).value, 5)
  await sleep(10)
  assert.equal(((await c.get('k', async () => 6)) as any).value, 5, 'still the last good one while the next refresh runs')
  await assert.rejects(new StaleCache<number>({ freshMs: 1, waitMs: 50 }).get('x', async () => { throw new Error('no device') }), /no device/)
  c.clear()
  assert.ok('pending' in await c.get('k', async () => { await sleep(80); return 1 }), 'cleared: nothing kept')
})

test('latency: percentiles per route, the hour rolls over, the day stays', () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10)
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5)
  let now = 0
  const l = new LatencyLog(() => now)
  for (let i = 1; i <= 100; i++) l.record('GET /api/a', i)
  l.record('GET /api/b', 5000)
  const first = l.rollover()
  assert.equal(first[0].hour.route, 'GET /api/b', 'slowest p95 first')
  const a = first.find(r => r.hour.route === 'GET /api/a')!
  assert.deepEqual([a.hour.n, a.hour.p95, a.hour.max], [100, 95, 100])
  assert.equal(l.rollover().length, 0, 'a new hour starts empty')
  l.record('GET /api/a', 1); now = 25 * 3_600_000
  const next = l.rollover()
  assert.equal(next[0].day.n, 101, 'the day kept counting until 24 h passed')
})
