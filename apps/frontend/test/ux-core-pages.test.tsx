// Core pages: attention items link somewhere, a NAS seen through several storages counts once, Ceph warnings are
// accepted by a person (never assumed intentional), monitoring alerts link, a container needs a way in, and the add
// page's leftovers are actions.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/ux-core-pages.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countedStorages, summarizeStorage } from '../components/dashboard/summaries'
import { buildAttention, attentionItems } from '../components/dashboard/attention'
import { alertLink, cephAlerts } from '../lib/monitoring-title'
import { rootLoginProblem } from '../lib/lxc-form'
import { leftovers } from '../lib/add-server-leftovers'
import { isServerGone } from '../lib/retry'

const T = 3.64e12
const nas = (storage: string, plugintype: string, used = 1.655e12) => ({ storage, plugintype, shared: 1, active: 1, total: T, used })

test('one NAS shown as three storages counts once, and the others are named', () => {
  const list = [nas('QNAP', 'cifs'), nas('pbs-backup', 'pbs'), nas('immich-qnap', 'nfs'), { storage: 'ceph', plugintype: 'rbd', shared: 1, total: 1e13, used: 4e12 }]
  const c = countedStorages(list)
  assert.deepEqual(c.map(x => x.s.storage), ['QNAP', 'ceph'])
  assert.deepEqual(c[0].alsoAs, ['pbs-backup', 'immich-qnap'])
  assert.equal(summarizeStorage(list).total, T + 1e13)
})

test('different NAS volumes, Ceph pools and inactive storages are not folded or counted wrongly', () => {
  const list = [nas('a', 'nfs', 1e12), nas('b', 'nfs', 2e12), { ...nas('c', 'nfs'), active: 0 }, { storage: 'p1', plugintype: 'rbd', shared: 1, total: 5, used: 1 }, { storage: 'p2', plugintype: 'rbd', shared: 1, total: 5, used: 1 }]
  assert.deepEqual(countedStorages(list).map(x => x.s.storage), ['a', 'b', 'p1', 'p2'])
})

test('node-local storage counts once per node', () => {
  const l = [{ storage: 'local', plugintype: 'dir', shared: 0, node: 'n1', total: 10, used: 1 }, { storage: 'local', plugintype: 'dir', shared: 0, node: 'n2', total: 10, used: 1 }]
  assert.equal(countedStorages(l).length, 2)
})

const base = { nodes: [{ node: 'node-a', status: 'offline' }], quorate: true, ceph: { status: 'HEALTH_WARN', checks: { POOL_NO_REDUNDANCY: { summary: { message: '1 pool(s) have no replicas' } } } }, storagePct: 40, ha: [], unreachable: [{ key: 'npm', name: 'NPM' }, { key: 'prometheus', name: 'Prometheus' }], alerts: [] }

test('every attention item says where to deal with it', () => {
  const items = buildAttention(base)
  assert.ok(items.length >= 4)
  for (const i of items) assert.ok(i.href && i.hrefLabel, `${i.key} has a link`)
  assert.equal(items.find(i => i.key === 'node-node-a')!.href, '/infrastructure')
  assert.equal(items.find(i => i.key === 'svc-npm')!.href, '/proxy')
  assert.equal(items.find(i => i.key === 'svc-prometheus')!.href, '/monitoring')
})

test('a size-1 pool warning counts until a person accepts it, then it is greyed and names who', () => {
  const before = buildAttention(base).find(i => i.key === 'ceph-POOL_NO_REDUNDANCY')!
  assert.equal(before.tone, 'warn'); assert.equal(before.accepted, false); assert.equal(before.warningCode, 'POOL_NO_REDUNDANCY')
  const after = buildAttention({ ...base, accepted: { POOL_NO_REDUNDANCY: { by: 'sam@example.com' } } }).find(i => i.key === 'ceph-POOL_NO_REDUNDANCY')!
  assert.equal(after.tone, 'off'); assert.equal(after.accepted, true); assert.match(after.detail!, /accepted by sam@example\.com/)
  assert.equal(attentionItems([after]).length, 0)
  assert.equal(attentionItems([before]).length, 1)
  assert.equal(cephAlerts({ health: base.ceph }, { POOL_NO_REDUNDANCY: {} }).length, 0)
  assert.equal(cephAlerts({ health: base.ceph }).length, 1)
})

test('monitoring alerts link to their node, to Ceph, or to the website', () => {
  assert.equal(alertLink({ name: 'NodeHighCPU', node: 'n1' }).href, '/infrastructure')
  assert.equal(alertLink({ name: 'Ceph: OSD_DOWN' }).href, '/storage')
  assert.equal(alertLink({ name: 'SiteDown' }).href, '/sites')
  assert.equal(alertLink({ name: 'Mystery' }).href, undefined)
})

test('a container must have a password or a valid SSH key', () => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl me@laptop'
  assert.match(rootLoginProblem('', '')!, /password or paste an SSH key/)
  assert.equal(rootLoginProblem('secret', ''), null)
  assert.equal(rootLoginProblem('', key), null)
  assert.equal(rootLoginProblem('', `${key}\n${key}`), null)
  assert.match(rootLoginProblem('', 'hello')!, /not an SSH public key/)
  assert.match(rootLoginProblem('secret', 'hello')!, /not an SSH public key/)
})

test('what the add left undone becomes a list of buttons', () => {
  const setup = { nodes: [{ node: 'a', key: 'verified' }, { node: 'b', key: 'skipped' }, { node: 'c', key: 'blocked' }], monitoring: 'Monitoring needs a node login saved for at least one node.', sending: 'Send files could not be checked: no route' }
  assert.deepEqual(leftovers(setup, false), { keys: ['b'], monitoring: setup.monitoring, sending: setup.sending })
  assert.equal(leftovers(setup, true).monitoring, null)
  assert.deepEqual(leftovers({ ...setup, sending: 'Send files is ready.' }, true).sending, null)
  assert.deepEqual(leftovers(null, false), { keys: [], monitoring: null, sending: null })
})

test('a gateway error means the server is gone, a 404 does not', () => {
  assert.equal(isServerGone(0), true); assert.equal(isServerGone(502), true); assert.equal(isServerGone(404), false)
})
