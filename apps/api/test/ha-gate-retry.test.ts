// The HA gate gives maintenance that this run set on a node time to end (a node's HA manager leaves it a little after the
// flag is cleared). Maintenance the run did not set, and any other HA problem, still fails at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { haGateRetrying } from '../src/lib/updates/gates'

function rig(answers: Array<{ maintenanceNodes: string[]; services?: Array<{ sid: string; state: string }> }>) {
  let t = 0, i = 0; const log: string[] = []
  const exec: any = { haStatus: async () => { const a = answers[Math.min(i++, answers.length - 1)]; return { services: a.services ?? [], maintenanceNodes: a.maintenanceNodes } } }
  return { exec, log, reads: () => i, retry: { now: () => t, sleep: async (ms: number) => { t += ms }, log: (l: string) => log.push(l), everyMs: 30_000, maxMs: 600_000 } }
}

test('maintenance this run set clears within ten minutes: no pause, and it says what it waits for', async () => {
  const r = rig([{ maintenanceNodes: ['node-b'] }, { maintenanceNodes: ['node-b'] }, { maintenanceNodes: [] }])
  const g = await haGateRetrying(r.exec, () => ['node-b'], r.retry)
  assert.equal(g.ok, true); assert.deepEqual(r.log, ['waiting for node-b to leave maintenance']); assert.equal(r.reads(), 3)
})
test('maintenance that stays fails after ten minutes', async () => {
  const r = rig([{ maintenanceNodes: ['node-b'] }])
  const g = await haGateRetrying(r.exec, () => ['node-b'], r.retry)
  assert.equal(g.ok, false); assert.match(g.reason, /HA maintenance is on for node-b/); assert.equal(r.reads(), 21)
})
test('maintenance the run did not set fails at once', async () => {
  const r = rig([{ maintenanceNodes: ['node-c'] }])
  const g = await haGateRetrying(r.exec, () => ['node-b'], r.retry)
  assert.equal(g.ok, false); assert.equal(r.reads(), 1); assert.deepEqual(r.log, [])
})
test('services still moving fail at once even with our own maintenance', async () => {
  const r = rig([{ maintenanceNodes: ['node-b'], services: [{ sid: 'ct:101', state: 'migrate' }] }])
  const g = await haGateRetrying(r.exec, () => ['node-b'], r.retry)
  assert.equal(g.ok, false); assert.equal(r.reads(), 1); assert.match(g.reason, /HA not settled/)
})
