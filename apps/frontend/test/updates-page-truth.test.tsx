// The Updates page tells the truth about what it has: the last read is shown at once and stamped, a 202 or one dropped
// connection is never an error banner, the numbers use one unit, and a run with failures is not plain "done".
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { UpdatesJob, UpdatesCheckCluster } from '@hyperprox/types'
import { apiRead, isReading, isTransient } from '../lib/updates-read'
import { finishedLine, plainRefusal, runStatusLabel, statusLine } from '../lib/updates-simple'
import { heroNumbers, pendingBreakdown } from '../lib/updates-overview'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const noSleep = async () => undefined

test('a read that is still going after a long wait is "reading", never a failure', async () => {
  let calls = 0
  globalThis.fetch = (async () => { calls++; return json(202, { reading: true }) }) as typeof fetch
  const r = await apiRead('/api/updates/targets', 'GET', undefined, { maxTries: 3, sleep: noSleep })
  assert.equal(calls, 4)
  assert.equal(isReading(r), true)
  assert.equal(r.ok, true)
  assert.equal(isTransient(r), false)
})

test('one dropped connection is asked again quietly; the answer that follows is used', async () => {
  let calls = 0
  globalThis.fetch = (async () => { calls++; if (calls === 1) throw new TypeError('Failed to fetch'); return json(200, { nodes: [] }) }) as typeof fetch
  const r = await apiRead('/api/updates/plan', 'GET', undefined, { sleep: noSleep })
  assert.equal(calls, 2); assert.equal(r.ok, true)
})

test('a connection that stays down is a failure, and the words say what failed', async () => {
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
  const r = await apiRead('/api/updates/plan', 'GET', undefined, { sleep: noSleep })
  assert.equal(r.ok, false); assert.equal(r.status, 0); assert.equal(isTransient(r), true)
  assert.match(plainRefusal(r, 'load plan'), /Could not reach HyperProx while trying to load plan/)
  assert.match(plainRefusal({ status: 500 }, 'load plan'), /server error 500/)
})

const check = (over: Partial<UpdatesCheckCluster> = {}): UpdatesCheckCluster => ({
  cluster: { id: 'home', name: 'Home', kind: 'home' }, at: new Date(Date.now() - 3_600_000).toISOString(), result: 'ok', lastOkAt: new Date().toISOString(),
  targets: [], unread: [], available: 12, packages: 103, security: 4, ...over,
} as UpdatesCheckCluster)

test('numbers from before the last update are still shown, with a stamp, and the line says so', () => {
  const row = check()
  assert.equal(heroNumbers(row, null).behind, 12)
  const s = statusLine({ row, checking: false, phase: null, job: null, loaded: true, staleAfterJob: true })
  assert.match(s.text, /12 machines had updates/)
  assert.match(s.sub, /before the last update/)
})

test('the finished-run sentence never says nothing needs attention', () => {
  const job = { status: 'done', trigger: 'manual', finishedAt: new Date(Date.now() - 14 * 60_000).toISOString(), steps: [], report: { items: [], changed: [{ target: '101', packages: 3 }], skipped: [], rebootsPending: [], summary: '1 changed' } } as unknown as UpdatesJob
  const line = finishedLine(job)!
  assert.doesNotMatch(line, /nothing needs attention/i)
  assert.match(line, /1 machine updated, no failures/)
})

test('a done run with failed items is "done with issues", amber', () => {
  const failed = { status: 'done', steps: [], report: { items: [{ target: '5', status: 'failed' }], changed: [], skipped: [], rebootsPending: [], summary: '1 failed' } } as unknown as UpdatesJob
  assert.deepEqual(runStatusLabel(failed), { label: 'done with issues', tone: 'warn' })
  const fromSummary = { status: 'done', steps: [], report: { items: [], changed: [], skipped: [], rebootsPending: [], summary: '2 changed, 1 failed' } } as unknown as UpdatesJob
  assert.equal(runStatusLabel(fromSummary).label, 'done with issues')
  const clean = { status: 'done', steps: [], report: { items: [{ target: '5', status: 'ok' }], changed: [{ target: '5', packages: 1 }], skipped: [], rebootsPending: [], summary: '1 changed' } } as unknown as UpdatesJob
  assert.deepEqual(runStatusLabel(clean), { label: 'done', tone: 'good' })
  assert.equal(runStatusLabel({ status: 'failed', steps: [] } as unknown as UpdatesJob).tone, 'crit')
})

test('the pickable list counts packages like the check does, and apps and images apart', () => {
  const t = [
    { kind: 'node', pending: 10, packages: new Array(10) },
    { kind: 'guest', pending: 95, packages: new Array(93) },   // 93 packages + 2 newer images or apps
    { kind: 'guest-pkg', pending: 1 },
  ]
  assert.deepEqual(pendingBreakdown(t), { packages: 103, others: 2 })
})
