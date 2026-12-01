// A page's read of the machines never waits for them: it is answered "still reading" within about a second and a half,
// the read carries on, and asking again with join=1 gets the result. Everything cached answers at once, mid-read.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import websocket from '@fastify/websocket'
import { buildUpdatesRoutes } from '../src/routes/updates'
import { MemoryStore } from '../src/lib/updates/store'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'
import { confirmAfterReconfirm } from './fakes/confirm'

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')

class SlowCluster extends FakeCluster {
  delayMs = 700
  async clusterStatus() { await new Promise(r => setTimeout(r, this.delayMs)); return super.clusterStatus() }
}

let app: FastifyInstance
let fake: SlowCluster
before(async () => {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  fake = new SlowCluster({ nodes: [node('node-a')], guests: [guest(101, 'node-a')] })
  app = confirmAfterReconfirm(Fastify({ logger: false }))
  await app.register(websocket)
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildUpdatesRoutes({ store: new MemoryStore(), exec: fake, loadPolicy: () => policyLoad('nodes:\n  default: { upgrade: upgrade, reboot: manual }\n')(), timing: FAST, readWaitMs: 100 }), { prefix: '/api/updates' })
  await app.ready()
})
after(async () => { if (isUnlocked()) await lock('manual'); await app.close() })

test('no read waits for the machines: still-reading in about readWaitMs, then the result with join=1; then instant', async () => {
  const { cookie } = await signIn(app, 'admin@example.com', 'admin master password')
  const t0 = Date.now()
  const first = await app.inject({ method: 'GET', url: '/api/updates/targets?refresh=1', headers: { cookie } })
  assert.equal(first.statusCode, 202); assert.equal(first.json().reading, true)
  assert.ok(Date.now() - t0 < 600, `answered in ${Date.now() - t0} ms, not after the 700 ms read`)
  // every other read that needs the machines answers the same way while it runs, and none starts a second read
  for (const [m, url] of [['GET', '/api/updates/inventory?refresh=1'], ['GET', '/api/updates/plan']] as const) {
    const t = Date.now()
    const r = await app.inject({ method: m, url, headers: { cookie } })
    assert.equal(r.statusCode, 202, url); assert.ok(Date.now() - t < 600, url)
  }
  assert.equal(fake.calls.filter(c => JSON.stringify(c).includes('clusterStatus')).length <= 1, true, 'one shared read')
  await new Promise(r => setTimeout(r, 900))
  const done = await app.inject({ method: 'GET', url: '/api/updates/targets?join=1', headers: { cookie } })
  assert.equal(done.statusCode, 200); assert.ok(Array.isArray(done.json().targets))
  const t1 = Date.now()
  const again = await app.inject({ method: 'GET', url: '/api/updates/plan', headers: { cookie } })
  assert.equal(again.statusCode, 200); assert.ok(Date.now() - t1 < 300, 'from the last read: instant')
  const check = await app.inject({ method: 'GET', url: '/api/updates/check', headers: { cookie } })
  assert.equal(check.statusCode, 200)
})
