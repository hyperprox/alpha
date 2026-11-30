// Plug-in page helpers: a failed read keeps the last good one, the failure notice says how old it is, and the backup
// server's fix buttons find the cluster and node a backup can start from.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/ux-b5.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keepLast, readAge } from '../components/plugins/visual/keep-last'
import { backupTarget, taskLogUrl } from '../components/plugins/pbs/fixes-logic'

test('keepLast: a failed read keeps the earlier reading, a good one replaces it, a first failure shows the error', () => {
  const good: { ok: boolean; reading?: { n: number }; error?: string } = { ok: true, reading: { n: 1 } }
  const bad: { ok: boolean; reading?: { n: number }; error?: string } = { ok: false, error: 'timed out' }
  assert.deepEqual(keepLast(good, bad), { ok: false, error: 'timed out', reading: { n: 1 } })
  assert.deepEqual(keepLast(good, { ok: true, reading: { n: 2 } }), { ok: true, reading: { n: 2 } })
  assert.deepEqual(keepLast(null, bad), bad)
})

test('readAge: how old the reading on screen is', () => {
  assert.equal(readAge(20_000), '20 s ago')
  assert.equal(readAge(180_000), '3 min ago')
  assert.equal(readAge(2 * 3600_000), '2 h ago')
})

test('backupTarget: the cluster that stores to this datastore and knows the guest; none otherwise', () => {
  const cov = [{ clusterId: 'c1', cluster: 'Home', storages: [{ storage: 'pbs', datastore: 'tank', ns: '' }], noGroup: [], notInJob: null, nodes: { 'ct/101': 'n1', 'vm/200': 'n2' } }]
  assert.deepEqual(backupTarget(cov, 'ct', 101, 'tank', '')?.node, 'n1')
  assert.equal(backupTarget(cov, 'vm', '200')?.storage, 'pbs')
  assert.equal(backupTarget(cov, 'ct', 101, 'other', ''), null)
  assert.equal(backupTarget(cov, 'ct', 999, 'tank', ''), null)
  assert.equal(backupTarget(undefined, 'ct', 101), null)
})

test('taskLogUrl: only with an address (an admin sees it, a viewer does not)', () => {
  assert.equal(taskLogUrl('https://backup:8007/'), 'https://backup:8007/#pbsServerAdministration:tasks')
  assert.equal(taskLogUrl(undefined), null)
})

import { attention } from '../components/plugins/qnap/logic'
import { reasonAdvice } from '../components/plugins/asus/logic'

test('QNAP attention: a failing disk offers a SMART test, a full volume names its biggest shares, a degraded volume says what to do', () => {
  const r: any = {
    thresholds: { diskWarnC: 55 }, fans: [{ index: 1, rpm: 0, ok: false }],
    disks: [{ bay: 2, model: 'X', smart: 'bad', tempC: 40 }, { bay: 3, model: 'Y', smart: 'good', tempC: 60 }],
    volumes: [{ id: 'v1', name: 'Data', health: 'good', degraded: true, totalBytes: 100, usedBytes: 95, disks: [1, 2] }],
    shares: [{ name: 'Media', volume: 'Data', usedBytes: 5 * 1024 ** 3 }, { name: 'Docs', volume: 'Data', usedBytes: 1024 ** 3 }, { name: 'Other', volume: 'Else', usedBytes: 9 * 1024 ** 3 }],
  }
  const a = attention(r)
  assert.equal(a.find(x => x.key === 'smart2')!.smartBay, 2)
  assert.match(a.find(x => x.key === 'temp3')!.title, /running hot/)
  assert.match(a.find(x => x.key === 'fullv1')!.next, /Media 5\.0 GiB, Docs 1\.0 GiB/)
  assert.doesNotMatch(a.find(x => x.key === 'fullv1')!.next, /Other/)
  assert.match(a.find(x => x.key === 'degv1')!.next, /lost its protection/)
  assert.ok(a.some(x => x.key === 'fan1'))
  assert.deepEqual(attention({ ...r, disks: [], volumes: [], fans: [] }), [])
})

test('ASUS reasons each get a next step; one that says enough gets none', () => {
  assert.match(reasonAdvice('CPU is at 92%.')!, /restart/)
  assert.match(reasonAdvice('An AiMesh node is offline.')!, /power/)
  assert.match(reasonAdvice('The internet connection is down (Disconnected).')!, /modem/)
  assert.equal(reasonAdvice('Something new'), null)
})
