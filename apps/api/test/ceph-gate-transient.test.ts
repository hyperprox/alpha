// A Ceph gate that fails only on a warning that clears by itself (a monitor clock catching up after a reboot) waits
// and re-checks before it pauses the run; anything else, or a warning that stays, fails as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cephGateRetrying } from '../src/lib/updates/gates'

const health = (checks: string[]): any => ({ status: checks.length ? 'HEALTH_WARN' : 'HEALTH_OK', checks, numOsds: 3, numUpOsds: 3, numInOsds: 3, pgStates: { 'active+clean': 8 } })
const policy: any = { acceptedWarnings: ['POOL_NO_REDUNDANCY'] }
function rig(answers: string[][]) {
  let t = 0, i = 0; const log: string[] = []
  const exec: any = { cephHealth: async () => health(answers[Math.min(i++, answers.length - 1)]) }
  return { exec, log, retry: { now: () => t, sleep: async (ms: number) => { t += ms }, log: (l: string) => log.push(l), everyMs: 30_000, maxMs: 300_000 }, reads: () => i }
}

test('clock skew that clears within five minutes does not pause, and says it is waiting', async () => {
  const r = rig([['MON_CLOCK_SKEW'], ['MON_CLOCK_SKEW'], ['POOL_NO_REDUNDANCY']])
  const g = await cephGateRetrying(r.exec, policy, true, r.retry)
  assert.equal(g.ok, true)
  assert.deepEqual(r.log, ['waiting for Ceph clocks to settle'])
  assert.equal(r.reads(), 3)
})
test('clock skew that stays fails after the five minutes, with the reason', async () => {
  const r = rig([['MON_CLOCK_SKEW']])
  const g = await cephGateRetrying(r.exec, policy, true, r.retry)
  assert.equal(g.ok, false); assert.match(g.reason, /MON_CLOCK_SKEW/)
  assert.equal(r.reads(), 11)
})
test('a warning that is not transient fails at once, without waiting', async () => {
  const r = rig([['MON_CLOCK_SKEW', 'OSD_FULL']])
  const g = await cephGateRetrying(r.exec, policy, true, r.retry)
  assert.equal(g.ok, false); assert.equal(r.reads(), 1); assert.deepEqual(r.log, [])
})
test('an unreadable Ceph is a failure, never retried into a pass', async () => {
  const g = await cephGateRetrying({ cephHealth: async () => { throw new Error('boom') } } as any, policy, true, rig([[]]).retry)
  assert.equal(g.ok, false); assert.match(g.reason, /could not read Ceph health/)
})
