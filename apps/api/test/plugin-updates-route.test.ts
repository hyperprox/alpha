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
import { forgetExcluded, forgetReads, ReadJobs } from '../src/lib/updates/fresh-apps'
import { readGuestApps } from '../src/lib/updates/apps'
import { registerComposeOwner, resetComposeOwners } from '../src/lib/compose-owners'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'

/** Tests make the pretend app slow (gate) or broken (fail). */
const hold: { gate?: Promise<void>; fail?: string } = {}
const provider: AppUpdateProvider = {
  id: 'demoapp', name: 'Demo',
  async detect(ctx) { await ctx.run('# fake:app-detect'); return [{ key: 'abc123abc123', name: 'Demo', installed: '1.0.0', location: '/opt/demo', runAs: 'demo', service: null, running: true, how: 'compose', facts: {} }] },
  async latest() { if (hold.gate) await hold.gate; if (hold.fail) throw new Error(hold.fail); return { latest: '2.0.0', notes: [{ version: '2.0.0', text: 'BREAKING: the old route is gone' }], isSecurity: false, notesUrl: 'https://example.com/notes' } },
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
  await app.register(buildUpdatesRoutes({ store: new MemoryStore(), exec: fake, loadPolicy: policyLoad(POLICY), timing: FAST, apps: env(), readWaitMs: 40 }), { prefix: '/api/updates' })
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
  hold.gate = undefined; hold.fail = undefined; forgetReads(); forgetExcluded(); resetComposeOwners()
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


// --- the plan answers fast, and a slow read is a background job with progress -------------------------------------------

test('a plan that has to read answers 202 with progress, the page asks again, and the plan arrives', async () => {
  const cookie = await admin()
  await get('/api/updates/plugin-apps?plugin=demo', cookie)   // the kept inventory
  let release!: () => void
  hold.gate = new Promise<void>(r => { release = r })
  const t0 = Date.now()
  const first = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)
  assert.equal(first.statusCode, 202, first.body)
  assert.ok(Date.now() - t0 < 3000, 'the request did not wait for the slow app')
  const body = first.json()
  assert.equal(body.reading, true)
  assert.equal(body.progress.total, 2, 'two apps (one per guest) are being read')
  assert.equal(body.progress.done, 0)
  // asking again while it is still going: still 202, same job, not a second read
  const calls = fake.calls.length
  const again = await get('/api/updates/plugin-apps?plugin=demo&plan=1&join=1', cookie)
  assert.equal(again.statusCode, 202)
  assert.equal(fake.calls.length, calls, 'joining the read did not start another')
  release()
  await new Promise(r => setTimeout(r, 30))
  const done = await get('/api/updates/plugin-apps?plugin=demo&plan=1&join=1', cookie)
  assert.equal(done.statusCode, 200, done.body)
  assert.equal(done.json().all.programs.length, 2)
})

test('timing: a plan answers within a few seconds even when a plug-in that lists compose projects never answers', async () => {
  registerComposeOwner('stuck', 'the Stuck page', () => new Promise(() => {}))
  const cookie = await admin()
  const t0 = Date.now()
  const r = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)
  const took = Date.now() - t0
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(took < 6000, `the plan took ${took} ms`)
  // Cached after: the next one does not wait for the stuck plug-in again.
  const t1 = Date.now()
  assert.equal((await get('/api/updates/plugin-apps?plugin=demo&plan=1', cookie)).statusCode, 200)
  assert.ok(Date.now() - t1 < 2000)
})

test('a plan reads only that plug-in: no excluded guest, no apt or node read', async () => {
  const cookie = await admin()
  await get('/api/updates/plugin-apps?plugin=demo', cookie)
  forgetExcluded()
  const mark = fake.calls.length
  const r = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)
  assert.equal(r.statusCode, 200, r.body)
  const cmds = fake.calls.slice(mark).map(c => c.cmd)
  assert.ok(cmds.every(c => /^guest:app-/.test(c)), cmds.join(' | ').slice(0, 200))
})

test('a plan right after a read reuses it, and "Check now" reads again', async () => {
  const cookie = await admin()
  await get('/api/updates/plugin-apps?plugin=demo&refresh=1', cookie)
  const mark = fake.calls.length
  assert.equal((await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)).statusCode, 200)
  assert.equal(fake.calls.slice(mark).filter(c => /^guest:app-detect/.test(c.cmd) || /app-detect/.test(c.cmd)).length, 0, 'the guests read a moment ago are not read again')
  await get('/api/updates/plugin-apps?plugin=demo&refresh=1', cookie)
  assert.ok(fake.calls.length > mark, 'Check now reads again')
})

test('an app that cannot be read is named, with a retry for just that one', async () => {
  const cookie = await admin()
  hold.fail = 'GitHub did not answer'
  const r = await get('/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1', cookie)
  assert.equal(r.statusCode, 200, r.body)
  const { all } = r.json()
  assert.equal(all.problems.length, 2)
  assert.match(all.problems[0].why, /GitHub did not answer/)
  assert.equal(all.problems[0].name, 'Demo')
  assert.match(all.problems[0].retry, /^demoapp:[a-f0-9]{12}$/)
  hold.fail = undefined
  const retry = await get(`/api/updates/plugin-apps?plugin=demo&plan=1&refresh=1&only=${encodeURIComponent(all.problems[0].retry)}`, cookie)
  assert.equal(retry.statusCode, 200, retry.body)
  assert.equal(retry.json().all.programs.length, 2)
  assert.equal((await get('/api/updates/plugin-apps?plugin=demo&plan=1&only=bad%20id', cookie)).statusCode, 400)
})

test('one app that is slow is named by the read and does not hold the others up', async () => {
  const two: AppUpdateProvider = { ...provider,
    async detect() { return [1, 2].map(n => ({ key: `abc12${n}abc12${n}`, name: `App${n}`, installed: '1.0.0', location: '/opt/x', runAs: 'x', service: null, running: true, how: 'compose', facts: {} })) },
    async latest(i) { if (i.name === 'App2') await new Promise(() => {}); return { latest: '2.0.0', notes: [], isSecurity: false } } }
  const seen: number[] = []
  const t0 = Date.now()
  const r = await readGuestApps({ ...env(), providers: [{ pluginId: 'demo', provider: two }] }, fake, { apps: { enabled: true, default: 'manual', providers: {} } } as any, { vmid: 101, type: 'lxc', node: 'node-a', name: 'g' }, true, { appTimeoutMs: 60, onProgress: p => seen.push(p.done) })
  assert.ok(Date.now() - t0 < 2000)
  assert.equal(r.apps.length, 2)
  assert.equal(r.apps[0].latest, '2.0.0')
  assert.match(r.apps[1].error!, /newest App2 version took longer than/)
  assert.deepEqual(seen, [0, 1, 2])
})

test('ReadJobs: one job per key, joined while running, kept briefly once done', async () => {
  let t = 0
  const jobs = new ReadJobs<string>(1000, () => t)
  let n = 0, release!: () => void
  const gate = new Promise<void>(r => { release = r })
  jobs.start('k', async p => { n++; p({ total: 3, done: 1, name: 'a', slow: [] }); await gate; return 'v' })
  jobs.start('k', async () => { n++; return 'other' })
  assert.equal(n, 1)
  const run = await jobs.wait('k', 10)
  assert.deepEqual(run, { state: 'running', progress: { total: 3, done: 1, name: 'a', slow: [] } })
  release()
  assert.deepEqual(await jobs.wait('k', 50), { state: 'done', value: 'v' })
  assert.deepEqual(await jobs.wait('k', 50), { state: 'done', value: 'v' }, 'a second tab gets the same answer')
  t = 5000
  assert.equal(jobs.has('k'), false)
  assert.equal(await jobs.wait('k', 10), null)
})
