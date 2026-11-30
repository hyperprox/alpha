// The run as a matrix: one row per machine, failures first, finished ones set aside, a column per stage.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/run-view.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { machinesOf, stageColumns, cellFor, isSettled } from '../components/updates/run-view'
import { RunView } from '../components/updates/RunView'

const st = (seq: number, target: string, action: string, status: string, extra: object = {}): any => ({ id: `s${seq}`, seq, target, action, status, ...extra })
const steps = [
  st(1, '101', 'snapshot', 'skipped', { reason: 'bind-mounted storage' }), st(2, '101', 'apt', 'ok', { detail: '7 packages' }),
  st(3, '102', 'snapshot', 'ok'), st(4, '102', 'apt', 'failed', { reason: 'dpkg locked', output: 'boom' }),
  st(5, '103', 'snapshot', 'ok'), st(6, '103', 'apt', 'pending'),
  st(7, 'node-a', 'node-upgrade', 'ok'), st(8, 'node-a', 'node-reboot', 'running'),
]
const plan: any = { steps: [], warnings: [], items: [{ id: 'g101', label: '101 media-worker', seqs: [1, 2], dependsOn: [] }] }

test('one row per machine, failed first, finished last, label from the plan', () => {
  const m = machinesOf(steps, plan)
  assert.deepEqual(m.map(x => x.target), ['102', '103', 'node-a', '101'])
  assert.equal(m.find(x => x.target === '101')!.label, '101 media-worker')
  assert.equal(m.find(x => x.target === '101')!.note, '7 packages')
  assert.ok(isSettled(m.find(x => x.target === '101')!) && !isSettled(m[0]))
})
test('columns follow the stages; a cell is the machine\'s step in it, or none', () => {
  const g = machinesOf(steps, plan).filter(x => x.kind === 'guest')
  assert.deepEqual(stageColumns(g), ['snapshot', 'apt'])
  assert.equal(cellFor(g[0], 'snapshot')!.status, 'ok')
  assert.equal(cellFor(g[0], 'node-reboot'), null)
})
test('the page shows the failure without a click, folds the finished, and never repeats a step table', () => {
  const html = renderToStaticMarkup(<RunView job={{ steps, plan }} />)
  assert.match(html, /dpkg locked/)
  assert.match(html, /1 done ✓ · show/)
  assert.ok(!html.includes('media-worker'), 'finished machines are folded')
  assert.ok(html.includes('node-a'))
})

import { guestSummary, guestsByNode } from '../lib/updates-overview'
test('guests: one summary line and groups by node, behind first', () => {
  const g = (vmid: number, node: string, pending: any[] = [], managed = true): any => ({ vmid, node, name: `g${vmid}`, type: 'lxc', managed, pending, running: true, rebootRequired: false, haManaged: false, snapshotCapable: true, docker: 'none' })
  const gs = [g(101, 'node-b', [{ name: 'a', from: '1', to: '2', security: true }, { name: 'b', from: '1', to: '2' }]), g(102, 'node-a'), g(103, 'node-a', [{ name: 'c', from: '1', to: '2' }]), g(104, 'node-a', [], false)]
  assert.equal(guestSummary(gs), '2 behind · 1 security · 3 packages')
  assert.deepEqual(guestsByNode(gs.filter(x => x.managed)).map(x => [x.node, x.guests.map((y: any) => y.vmid)]), [['node-a', [103, 102]], ['node-b', [101]]])
})
