// GET /api/updates/plugin-apps: the Updates card of one plug-in, on a pretend cluster with a pretend app. Admin only; a guest
// the update policy excludes is still read (version, changelog) but has no way to start; update all plans only what can run.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { MemoryApiTokenStore, setApiTokenStore } from '../src/lib/api-tokens'
import { clearConfirms } from '../src/lib/confirm'
import { buildUpdatesRoutes } from '../src/routes/updates'
import { MemoryStore } from '../src/lib/updates/store'
import type { AppEnv } from '../src/lib/updates/apps'
import type { AppUpdateProvider } from '../src/lib/plugin-host'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { confirmAfterReconfirm } from './fakes/confirm'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'

const provider: AppUpdateProvider = {
  id: 'demoapp', name: 'Demo',
  async detect(ctx) { await ctx.run('# fake:app-detect'); return [{ key: 'abc123abc123', name: 'Demo', installed: '1.0.0', location: '/opt/demo', runAs: 'demo', service: null, running: true, how: 'compose', facts: {} }] },
  async latest() { return { latest: '2.0.0', notes: [{ version: '2.0.0', text: 'BREAKING: the old route is gone' }], isSecurity: false, notesUrl: 'https://example.com/notes' } },
  async preflight() { return [] },
  async apply() { return { ok: true, message: 'ok' } },
  async verify() { return { ok: true, message: 'ok' } },
  rollback: () => 'by hand',
}
const env = (): AppEnv => ({
  providers: [{ pluginId: 'demo', provider }],
  fetchJson: async () => { throw new Error('offline') }, http: async () => { throw new Error('offline') },
  wsProbe: async () => ({ upgraded: false, status: 0, firstMessage: null }), options: async () => ({}), proxyHosts: async () => [],
})

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')
broker.addUser('viewer@example.com', 'viewer master password', 'viewer')
let app: FastifyInstance, tokens: MemoryApiTokenStore, fake: FakeCluster
const POLICY = 'nodes:\n  default: { upgrade: upgrade, reboot: manual }\nguests:\n  exclude:\n    - 102\n'

async function build() {
  fake = new FakeCluster({ nodes: [node('node-a', { pending: [] })], guests: [guest(101, 'node-a', { pending: [] }), guest(102, 'node-a', { pending: [] }), guest(103, 'node-a', { pending: [] })] })
  app = confirmAfterReconfirm(Fastify({ logger: false }))
  await app.register(websocket); await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildUpdatesRoutes({ store: new MemoryStore(), exec: fake, loadPolicy: policyLoad(POLICY), timing: FAST, apps: env() }), { prefix: '/api/updates' })
  await app.ready()
}
before(async () => {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
})
beforeEach(async () => {
  if (isUnlocked()) await lock('manual')
  clearConfirms(); tokens = new MemoryApiTokenStore(); setApiTokenStore(tokens)
  if (app) await app.close()
  await build()
})
after(async () => { if (isUnlocked()) await lock('manual'); await app.close() })

const admin = async () => (await signIn(app, 'admin@example.com', 'admin master password')).cookie
const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } })

test('the card is admin only; an unknown plug-in is a 404', async () => {
  const v = (await signIn(app, 'viewer@example.com', 'viewer master password')).cookie
  assert.equal((await get('/api/updates/plugin-apps?plugin=demo', v)).statusCode, 403)
  assert.equal((await get('/api/updates/plugin-apps?plugin=nosuch', await admin())).statusCode, 404)
})

test('the card lists each program with versions, the changelog, and the time it was read', async () => {
  const r = await get('/api/updates/plugin-apps?plugin=demo&refresh=1', await admin())
  assert.equal(r.statusCode, 200, r.body)
  const { card } = r.json()
  assert.equal(card.plugin, 'demo')
  assert.match(card.checkedAt, /^\d{4}-\d\d-\d\dT/)
  const open = card.programs.filter((p: any) => !p.excluded)
  assert.equal(open.length, 2)
  assert.deepEqual([open[0].installed, open[0].latest, open[0].updateAvailable, open[0].blocked], ['1.0.0', '2.0.0', true, null])
  assert.equal(open[0].notes[0].breaking, true)
  assert.equal(open[0].notesUrl, 'https://example.com/notes')
  assert.equal(card.updatable, 2)
  assert.equal(card.updateAll, true)
})

test('an excluded guest is shown with its versions and changelog, and cannot be started', async () => {
  const { card } = (await get('/api/updates/plugin-apps?plugin=demo&refresh=1', await admin())).json()
  const ex = card.programs.find((p: any) => p.excluded)
  assert.ok(ex, 'the excluded guest still has a row')
  assert.equal(ex.ref.vmid, 102)
  assert.deepEqual([ex.installed, ex.latest, ex.updateAvailable, ex.blocked], ['1.0.0', '2.0.0', true, 'Excluded by your update policy'])
  assert.equal(ex.notes.length, 1)
  assert.equal(card.updatable, 2, 'the excluded one does not count')
})

test('update all plans only what can run, and names nothing excluded', async () => {
  const r = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', await admin())
  assert.equal(r.statusCode, 200, r.body)
  const { all } = r.json()
  assert.equal(all.programs.length, 2)
  assert.ok(all.select.every((s: string) => !s.includes('102')))
  assert.equal(all.canStart, true)
  assert.match(all.planHash, /^[a-f0-9]{16,64}$/)
  assert.match(all.confirm, /one at a time/)
})


test('"read again" reads only this plug-in\'s guests, not every guest (the full read took minutes)', async () => {
  const cookie = await admin()
  await get('/api/updates/plugin-apps?plugin=demo', cookie)   // the kept inventory
  const mark = fake.calls.length
  const r = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)
  assert.equal(r.statusCode, 200, r.body)
  const after = fake.calls.slice(mark)
  assert.ok(after.length > 0, 'the app guests were read')
  assert.ok(after.every(c => /^guest:app-/.test(c.cmd)), `only app reads, no apt or node reads: ${after.map(c => c.cmd).filter(c => !/^guest:app-/.test(c)).join(' | ').slice(0, 200)}`)
})

test('the single-app plan with refresh reads that guest only', async () => {
  const cookie = await admin()
  await get('/api/updates/plugin-apps?plugin=demo', cookie)
  const mark = fake.calls.length
  const r = await get('/api/updates/apps/plan?vmid=101&provider=demoapp&refresh=1', cookie)
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(fake.calls.slice(mark).every(c => /^guest:app-/.test(c.cmd)))
})

test('a read that does not finish says so in plain words (504), and plans nothing', async () => {
  const { withFreshApps, ReadTimeoutError } = await import('../src/lib/updates/fresh-apps')
  const slow: AppEnv = { ...env(), providers: [{ pluginId: 'demo', provider: { ...provider, detect: () => new Promise(() => {}) } }] }
  const inv: any = { refreshedAt: 'x', nodes: [], guests: [{ vmid: 1, type: 'lxc', node: 'n', name: 'g', running: true, snapshotCapable: true }, { vmid: 2, type: 'lxc', node: 'n', name: 'h', running: true, snapshotCapable: true, unmanagedReason: 'excluded' }] }
  await assert.rejects(withFreshApps(inv, slow, fake, { apps: { enabled: true, default: 'manual', providers: {} } } as any, [1], { timeoutMs: 30 }), (e: any) => e instanceof ReadTimeoutError && /longer than/.test(e.message) && e.code === 'read_timeout')
  const same = await withFreshApps(inv, slow, fake, {} as any, [2], { timeoutMs: 30 })
  assert.equal(same, inv, 'an excluded guest is not read here')
})
