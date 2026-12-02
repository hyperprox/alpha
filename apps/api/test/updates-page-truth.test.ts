// A restart no longer empties the Updates page: the last read of the machines is kept on disk and answers at once,
// and a new read runs behind it. A guest whose update is being rolled out in stages is told apart from a real hold.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { buildUpdatesRoutes } from '../src/routes/updates'
import { MemoryStore } from '../src/lib/updates/store'
import { MemoryInventorySnapshots } from '../src/lib/updates/inventory-snapshot'
import { parseGuestPending, GUEST_PENDING_SCRIPT } from '../src/lib/updates/commands'
import { keptBackWarnings } from '../src/lib/updates/planner'
import { HOME_ID } from '../src/lib/clusters/registry'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'
import { confirmAfterReconfirm } from './fakes/confirm'

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')
class SlowCluster extends FakeCluster {
  async clusterStatus() { await new Promise(r => setTimeout(r, 300)); return super.clusterStatus() }
}
const OLD = new Date(Date.now() - 6 * 3_600_000).toISOString()
const snaps = new MemoryInventorySnapshots()
let app: FastifyInstance
before(async () => {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  snaps.save(HOME_ID, { refreshedAt: OLD, nodes: [], guests: [], cluster: { id: HOME_ID, name: 'Home', kind: 'home' } } as any)
  const fake = new SlowCluster({ nodes: [node('node-a')], guests: [guest(101, 'node-a')] })
  app = confirmAfterReconfirm(Fastify({ logger: false }))
  await app.register(websocket)
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildUpdatesRoutes({ store: new MemoryStore(), exec: fake, loadPolicy: () => policyLoad('nodes:\n  default: { upgrade: upgrade, reboot: manual }\n')(), timing: FAST, readWaitMs: 100, inventorySnapshots: snaps }), { prefix: '/api/updates' })
  await app.ready()
})
after(async () => { if (isUnlocked()) await lock('manual'); await app.close() })

test('after a restart the page gets the saved read at once, then a newer one', async () => {
  const { cookie } = await signIn(app, 'admin@example.com', 'admin master password')
  const t0 = Date.now()
  const first = await app.inject({ method: 'GET', url: '/api/updates/inventory', headers: { cookie } })
  assert.equal(first.statusCode, 200, 'never a 202 when there is something to show')
  assert.equal(first.json().refreshedAt, OLD)
  assert.ok(Date.now() - t0 < 250, 'answered before the 300 ms read could finish')
  const plan = await app.inject({ method: 'GET', url: '/api/updates/plan', headers: { cookie } })
  assert.equal(plan.statusCode, 200)
  await new Promise(r => setTimeout(r, 900))
  const later = await app.inject({ method: 'GET', url: '/api/updates/inventory', headers: { cookie } })
  assert.notEqual(later.json().refreshedAt, OLD, 'the read made behind it replaced the old one')
  assert.notEqual(snaps.load(HOME_ID)?.refreshedAt, OLD, 'and was saved for the next start')
})

test('phased updates are named as such, apart from a real hold', () => {
  const r = parseGuestPending(['HP_PHASED libssl3t64', 'HP_PHASED openssl', 'HP_KEPT libssl3t64', 'HP_KEPT openssl', 'HP_KEPT libnvidia-compute-580'].join('\n'))
  assert.deepEqual(r.phased, ['libssl3t64', 'openssl'])
  assert.deepEqual(r.keptBack, ['libssl3t64', 'openssl', 'libnvidia-compute-580'])
  const w = keptBackWarnings({ vmid: 711, name: 'x', keptBack: r.keptBack, phased: r.phased })
  assert.equal(w.length, 2)
  assert.match(w[0], /libssl3t64, openssl are being rolled out in stages.*turn has not come yet/)
  assert.match(w[1], /will not install libnvidia-compute-580.*held \(apt-mark hold\)/)
  assert.deepEqual(keptBackWarnings({ vmid: 1, name: 'y' }), [])
})

test('the guest script asks apt about phasing with the same upgrade a run uses', () => {
  assert.match(GUEST_PENDING_SCRIPT, /upgrade --with-new-pkgs/)
  assert.match(GUEST_PENDING_SCRIPT, /deferred due to phasing/)
})
