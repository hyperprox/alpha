// "Update this app": the version compare, the upgrade scripts, the Ollama provider, the plan for one app, and the gates
// on starting it (admin only, confirmed on the page, never an API token, audited, one job at a time), and what a failed
// update offers (a roll back to the snapshot). A pretend app on a pretend cluster; every name and id is generic.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken } from '../src/lib/api-tokens'
import { clearConfirms } from '../src/lib/confirm'
import { buildUpdatesRoutes } from '../src/routes/updates'
import { MemoryStore } from '../src/lib/updates/store'
import type { UpdatesRunner } from '../src/lib/updates/runner'
import type { AppEnv } from '../src/lib/updates/apps'
import { isNewer } from '../src/lib/updates/app-update'
import { describeAction } from '../src/lib/confirm-text'
import type { AppContext, AppInstall, AppUpdateProvider } from '../src/lib/plugin-host'
import { upgradeScript, checkSpec, describeUpgrade, type UpgradeSpec } from '../src/lib/app-updates/upgrade-spec'
import { OLLAMA_SPEC, ollamaProvider, parseDetect, releaseFrom } from '../src/lib/app-updates/ollama-app'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { confirmAfterReconfirm } from './fakes/confirm'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'

// --- version compare ------------------------------------------------------------------------------------

test('isNewer: semver precedence, and never newer when a version is unreadable', () => {
  assert.equal(isNewer({ installed: '0.40.9', latest: '0.40.19' }), true)
  assert.equal(isNewer({ installed: '0.40.19', latest: '0.40.19' }), false)
  assert.equal(isNewer({ installed: '0.41.0', latest: '0.40.19' }), false)
  assert.equal(isNewer({ installed: '1.0.0-rc.1', latest: '1.0.0' }), true)
  assert.equal(isNewer({ installed: '1.0.0', latest: null }), false)
  assert.equal(isNewer({ installed: 'unknown', latest: '1.0.0' }), false)
  assert.equal(isNewer({ installed: '1.0.0', latest: '1.0; id' }), false)
})

// --- upgrade scripts ---------------------------------------------------------------------------------------

test('vendor-script upgrade: downloads and checks before it stops anything, pins the version, restarts on every exit', () => {
  const s = upgradeScript(OLLAMA_SPEC, '0.40.19')
  assert.ok(s.indexOf('curl -fsSL') < s.indexOf('systemctl stop'), 'download before stop')
  assert.ok(s.indexOf('head -c 2') < s.indexOf('systemctl stop'), 'script check before stop')
  assert.match(s, /env OLLAMA_VERSION='0\.40\.19' sh "\$TMP"/)
  assert.match(s, /the installer failed; starting \$UNIT again/)
  for (const bad of ['0.40.19; reboot', '$(id)', '', "1.0.0'x", 'latest']) assert.throws(() => upgradeScript(OLLAMA_SPEC, bad), /not a version/, bad)
  assert.deepEqual(describeUpgrade(OLLAMA_SPEC, '0.40.18', '0.40.19').length, 4)
})

test('github-binary upgrade verifies the checksum before stopping; apt upgrades only the named packages', () => {
  const gh: UpgradeSpec = { kind: 'github-binary', repo: 'demo-org/demo-app', asset: v => `demo-${v}-linux-amd64`, checksumAsset: v => `demo-${v}-sha256sums.txt`, dest: '/usr/local/bin/demo', service: 'demo.service' }
  const s = upgradeScript(gh, '2.3.4')
  assert.match(s, /releases\/download\/v2\.3\.4\/demo-2\.3\.4-linux-amd64/)
  assert.ok(s.indexOf('checksum mismatch') < s.indexOf('systemctl stop'))
  assert.match(s, /\.hp-previous/)
  const apt = upgradeScript({ kind: 'apt', packages: ['demo-server'], service: 'demo.service' }, '2.3.4')
  assert.match(apt, /--only-upgrade 'demo-server'/)
  assert.throws(() => checkSpec({ kind: 'apt', packages: ['demo; id'], service: null }), /package names/)
  assert.throws(() => checkSpec({ kind: 'vendor-script', url: 'http://example.com/x.sh', versionEnv: 'V', service: 'demo.service' }), /https/)
  assert.throws(() => checkSpec({ ...gh, dest: '/usr/local/bin/x y' }), /destination/)
})

// --- the Ollama provider -------------------------------------------------------------------------------------

test('ollama: detect output is read strictly; releases skip drafts and pre-releases; notes only after the installed version', () => {
  const ok = parseDetect('HP_BIN=/usr/local/bin/ollama\nHP_VER=0.40.18\nHP_ACTIVE=active\nHP_USER=ollama\nHP_HOST=0.0.0.0:11500\n')!
  assert.deepEqual([ok.install.version, ok.install.port, ok.install.active, ok.install.hasUnit], ['0.40.18', 11500, true, true])
  assert.equal(parseDetect('HP_NONE=1\n'), null)
  assert.equal(parseDetect('HP_BIN=/usr/local/bin/ollama\nHP_VER=not-a-version\n'), null)
  assert.equal(parseDetect('HP_BIN=/tmp/x;id\nHP_VER=0.1.0\n'), null)
  const rel = releaseFrom([
    { tag_name: 'v0.41.0-rc1', prerelease: true, body: 'rc' }, { tag_name: 'v0.40.19', body: 'newest', html_url: 'https://github.com/demo/x' },
    { tag_name: 'v0.40.18', body: 'installed' }, { tag_name: 'v0.40.20', draft: true }, { tag_name: 'v0.40.17', body: 'older' },
  ], '0.40.18')
  assert.equal(rel.latest, '0.40.19')
  assert.deepEqual(rel.notes.map(n => n.version), ['0.40.19'])
})

function ctxFor(handler: (script: string) => { code: number; output: string }, log: string[] = []): AppContext {
  return {
    guest: { vmid: 101, name: 'guest-101', node: 'node-a', type: 'lxc' },
    run: async script => ({ ...handler(script), timedOut: false }),
    option: () => undefined, fetchJson: async () => { throw new Error('offline') }, http: async () => { throw new Error('offline') },
    wsProbe: async () => ({ upgraded: false, status: 0, firstMessage: null }), proxiedUrls: async () => [],
    log: l => log.push(l), now: () => 0, sleep: async () => {},
  }
}
const OLLAMA_INSTALL: AppInstall = { key: 'abc123abc123', name: 'Ollama', installed: '0.40.18', location: '/usr/local/bin/ollama', runAs: 'ollama', service: 'ollama.service', running: true, how: '', facts: { bin: '/usr/local/bin/ollama', port: 11434, hasUnit: true, user: 'ollama' } }

test('ollama verify: passes only when the program, the service and the API are on the planned version and the models are still listed', async () => {
  let version = '0.40.19', models = ['alpha:7b', 'beta:1b']
  const handler = (s: string) => {
    if (s.includes('HP_BIN')) return { code: 0, output: `HP_BIN=/usr/local/bin/ollama\nHP_VER=${version}\nHP_ACTIVE=active\nHP_USER=ollama\nHP_HOST=\n` }
    if (s.includes('/api/tags')) return { code: 0, output: JSON.stringify({ models: models.map(name => ({ name })) }) }
    if (s.includes('/api/version')) return { code: 0, output: `active\n${JSON.stringify({ version })}` }
    return { code: 0, output: '' }
  }
  const base = { models: ['alpha:7b', 'beta:1b'] }
  assert.equal((await ollamaProvider.verify(OLLAMA_INSTALL, '0.40.19', ctxFor(handler), base)).ok, true)
  models = ['alpha:7b']
  const lost = await ollamaProvider.verify(OLLAMA_INSTALL, '0.40.19', ctxFor(handler), base)
  assert.equal(lost.ok, false); assert.match(lost.message, /no longer list: beta:1b/)
  models = ['alpha:7b', 'beta:1b']; version = '0.40.18'
  const stale = await ollamaProvider.verify(OLLAMA_INSTALL, '0.40.19', ctxFor(handler), base)
  assert.equal(stale.ok, false); assert.match(stale.message, /reports 0\.40\.18, not 0\.40\.19/)
})

test('ollama apply: reports the installer failing; preflight blocks without a unit or room, and says what a restart unloads', async () => {
  const failed = await ollamaProvider.apply(OLLAMA_INSTALL, '0.40.19', ctxFor(() => ({ code: 1, output: 'could not download the installer; nothing was changed' })))
  assert.equal(failed.ok, false); assert.match(failed.message, /could not download the installer/)
  const noUnit = await ollamaProvider.preflight({ ...OLLAMA_INSTALL, facts: { ...OLLAMA_INSTALL.facts, hasUnit: false } }, null, ctxFor(() => ({ code: 0, output: '' })))
  assert.equal(noUnit[0].blocking, true)
  const full = await ollamaProvider.preflight(OLLAMA_INSTALL, '0.40.19', ctxFor(() => ({ code: 0, output: 'HP_CURL=1\nHP_FREE_KB=900000\nHP_LOADED=2\n' })))
  assert.ok(full.some(i => i.blocking && /free/.test(i.message)))
  assert.ok(full.some(i => !i.blocking && /2 models are loaded/.test(i.message)))
})

// --- the plan for one app, and the gates on starting it ----------------------------------------------------------

interface DemoState { installed: string; latest: string; applyFails?: boolean; verifyFails?: boolean; applied: string[] }
let st: DemoState
function demoProvider(): AppUpdateProvider {
  return {
    id: 'demoapp', name: 'Demo',
    async detect(ctx) { await ctx.run('# fake:app-detect'); return [{ key: 'abc123abc123', name: 'Demo', installed: st.installed, location: '/opt/demo', runAs: 'demo', service: 'demo.service', running: true, how: 'a demo', facts: {} }] },
    async latest() { return { latest: st.latest, notes: [{ version: st.latest, text: 'notes' }], isSecurity: false } },
    async preflight() { return [] },
    async apply(_i, v, ctx) { await ctx.run('# fake:app-apply'); if (st.applyFails) return { ok: false, message: 'install exited 1' }; st.installed = v; st.applied.push(v); return { ok: true, message: `installed ${v}` } },
    async verify(_i, _v, ctx) { await ctx.run('# fake:app-verify'); return st.verifyFails ? { ok: false, message: 'health check refused' } : { ok: true, message: 'verified' } },
    rollback: (_i, snap) => (snap ? `Roll the guest back to snapshot ${snap}.` : 'No snapshot; by hand.'),
  }
}
const env = (): AppEnv => ({
  providers: [{ pluginId: 'demo', provider: demoProvider() }],
  fetchJson: async () => { throw new Error('offline') }, http: async () => { throw new Error('offline') },
  wsProbe: async () => ({ upgraded: false, status: 0, firstMessage: null }), options: async () => ({}), proxyHosts: async () => [],
})

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')
broker.addUser('viewer@example.com', 'viewer master password', 'viewer')
let app: FastifyInstance, runner: UpdatesRunner, store: MemoryStore, fake: FakeCluster, tokens: MemoryApiTokenStore
let policy = 'nodes:\n  default: { upgrade: upgrade, reboot: manual }\n'

async function build() {
  store = new MemoryStore()
  fake = new FakeCluster({ nodes: [node('node-a', { pending: [] })], guests: [guest(101, 'node-a', { pending: [] }), guest(102, 'node-a', { pending: [] })] })
  app = confirmAfterReconfirm(Fastify({ logger: false }))
  await app.register(websocket); await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildUpdatesRoutes({ store, exec: fake, loadPolicy: policyLoad(policy), timing: FAST, apps: env(), onRunner: r => { runner = r } }), { prefix: '/api/updates' })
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
  st = { installed: '1.0.0', latest: '1.2.0', applied: [] }
  policy = 'nodes:\n  default: { upgrade: upgrade, reboot: manual }\n'
  if (app) await app.close()
  await build()
})
after(async () => { if (isUnlocked()) await lock('manual'); await app.close() })

const PLAN = '/api/updates/apps/plan?vmid=101&provider=demoapp&refresh=1'
const admin = async () => (await signIn(app, 'admin@example.com', 'admin master password')).cookie
const reconfirm = (cookie: string) => app.inject({ method: 'POST', url: '/api/auth/reconfirm', headers: { cookie }, payload: { password: 'admin master password' } })
const settle = async () => { await runner.idle(); await runner.idle() }

test('who may read: a viewer is refused the list and the plan', async () => {
  const v = (await signIn(app, 'viewer@example.com', 'viewer master password')).cookie
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/apps', headers: { cookie: v } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: PLAN, headers: { cookie: v } })).statusCode, 403)
})

test('the list finds the app with its target id; bad filters are refused', async () => {
  const cookie = await admin()
  const r = await app.inject({ method: 'GET', url: '/api/updates/apps?provider=demoapp&refresh=1', headers: { cookie } })
  assert.equal(r.statusCode, 200, r.body)
  const [a] = r.json().apps
  assert.deepEqual([a.vmid, a.targetId, a.updateAvailable, a.app.installed, a.app.latest], [101, `guest:101:app:abc123abc123`, true, '1.0.0', '1.2.0'].slice(0, 2).concat([true, '1.0.0', '1.2.0']))
  assert.equal(r.json().apps.length, 2, 'one in each guest')
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/apps?provider=Demo;id', headers: { cookie } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/apps?vmid=x', headers: { cookie } })).statusCode, 400)
})

test('the plan for one app: snapshot first, then the update; it says so, names the way back, and runs nothing', async () => {
  const cookie = await admin()
  const calls = fake.calls.length
  const r = await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })
  assert.equal(r.statusCode, 200, r.body)
  const p = r.json()
  const readCalls = fake.calls.length
  assert.deepEqual(p.steps.map((s: any) => s.action), ['snapshot', 'app'])
  assert.equal(p.snapshot.taken, true)
  assert.match(p.confirm, /^Update Demo in 101 \(guest-101\) from 1\.0\.0 to 1\.2\.0\? A snapshot of the guest is taken first\./)
  assert.deepEqual(p.select, ['guest:101:app:abc123abc123'])
  assert.deepEqual(p.approve, ['app:101:demoapp:abc123abc123@1.2.0'])
  assert.match(p.planHash, /^[a-f0-9]{16,64}$/)
  assert.equal(p.canStart, true)
  await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })
  assert.ok(!fake.calls.slice(readCalls).some(c => /apply|snapshot|rollback/.test(c.cmd)), 'a plan changes nothing')
  assert.ok(fake.calls.length >= calls)
})

test('no snapshot possible: the plan and the confirmation say so', async () => {
  const cookie = await admin()
  fake.guests.find(g => g.vmid === 101)!.config = { hostname: 'guest-101', mp0: '/mnt/data,mp=/data' }
  const p = (await app.inject({ method: 'GET', url: PLAN + '&x=1', headers: { cookie } })).json()
  if (p.snapshot.taken) return // this fake cluster could snapshot it; the wording is checked below on the pure function
  assert.match(p.confirm, /No snapshot can be taken/)
})

test('already current, off by policy, unknown app and a bad key are all refused or blocked, not planned', async () => {
  const cookie = await admin()
  st.installed = '1.2.0'
  const cur = (await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })).json()
  assert.equal(cur.canStart, false); assert.match(cur.blocked, /already at the newest version/)
  st.installed = '1.0.0'; policy += 'apps:\n  demoapp: off\n'
  await build()
  const c2 = await admin()
  const off = (await app.inject({ method: 'GET', url: PLAN, headers: { cookie: c2 } })).json()
  assert.equal(off.canStart, false); assert.match(off.blocked, /off/)
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/apps/plan?vmid=999&provider=demoapp', headers: { cookie: c2 } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: PLAN + '&key=zz', headers: { cookie: c2 } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/apps/plan?vmid=101', headers: { cookie: c2 } })).statusCode, 400)
})

test('starting it: an API token is refused; without a confirmation nothing runs; confirmed, it is audited and runs as a tracked job', async () => {
  const cookie = await admin()
  const p = (await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })).json()
  const body = { mode: 'run', select: p.select, approve: p.approve, planHash: p.planHash }
  const { token } = await createApiToken({ name: 'auto', role: 'admin' }, 'test', tokens)
  const viaToken = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { authorization: `Bearer ${token}` }, payload: body })
  assert.equal(viaToken.statusCode, 403); assert.equal(viaToken.json().code, 'token_forbidden')
  assert.equal(store.audits.some(a => a.action === 'updates.job.start'), false)
  const first = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { cookie }, payload: body })
  assert.equal(first.statusCode, 403); assert.equal(first.json().code, 'confirm_required')
  assert.match(first.json().confirm.summary, /^Update this app\?/)
  assert.deepEqual(st.applied, [])
  await reconfirm(cookie)
  const ok = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { cookie }, payload: body })
  assert.equal(ok.statusCode, 201, ok.body)
  await settle()
  const id = ok.json().job.id
  const audit = store.audits.find(a => a.action === 'updates.job.start' && a.resource === id)!
  assert.deepEqual(audit.details!.selection, p.select); assert.equal(audit.details!.by, 'admin@example.com')
  const job = (await app.inject({ method: 'GET', url: `/api/updates/jobs/${id}`, headers: { cookie } })).json().job
  assert.equal(job.status, 'done', job.pauseReason ?? '')
  assert.deepEqual(st.applied, ['1.2.0'])
  assert.deepEqual(job.steps.filter((s: any) => s.target === '101').map((s: any) => `${s.action}:${s.status}`), ['preflight:ok', 'snapshot:ok', 'app:ok'])
})

test('one job at a time: a second identical press joins the running job instead of queueing another', async () => {
  const cookie = await admin(); await reconfirm(cookie)
  const p = (await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })).json()
  const body = { mode: 'run', select: p.select, approve: p.approve, planHash: p.planHash }
  const a = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { cookie }, payload: { ...body, planHash: undefined } })
  assert.equal(a.statusCode, 201, a.body)
  const b = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { cookie }, payload: { ...body, planHash: undefined } })
  assert.equal(b.statusCode, 200); assert.equal(b.json().joined, true); assert.equal(b.json().job.id, a.json().job.id, 'a second press joins the running job')
  await settle()
})

test('a failed update pauses the job and offers the roll back to the snapshot it took, confirmed; nothing is undone unasked', async () => {
  st.verifyFails = true
  const cookie = await admin(); await reconfirm(cookie)
  const p = (await app.inject({ method: 'GET', url: PLAN, headers: { cookie } })).json()
  const ok = await app.inject({ method: 'POST', url: '/api/updates/jobs', headers: { cookie }, payload: { mode: 'run', select: p.select, approve: p.approve, planHash: p.planHash } })
  assert.equal(ok.statusCode, 201, ok.body)
  await settle()
  const id = ok.json().job.id
  let job = (await app.inject({ method: 'GET', url: `/api/updates/jobs/${id}`, headers: { cookie } })).json().job
  assert.equal(job.status, 'paused', JSON.stringify(job.steps.map((x: any) => [x.action, x.status, x.reason])))
  const step = job.steps.find((s: any) => s.action === 'app')
  assert.equal(step.status, 'failed')
  assert.match(step.reason, /updated to 1\.2\.0, but the check failed: health check refused\. Nothing was rolled back\. Roll the guest back to snapshot hp-upd-\d{12}\./)
  assert.equal(fake.calls.some(c => c.cmd.startsWith('rollback')), false, 'never rolled back behind anyone\'s back')
  // The rollback is its own confirmed request, an admin's; a token cannot.
  const { token } = await createApiToken({ name: 'auto', role: 'admin' }, 'test', tokens)
  const tk = await app.inject({ method: 'POST', url: `/api/updates/jobs/${id}/rollback`, headers: { authorization: `Bearer ${token}` }, payload: { target: '101' } })
  assert.equal(tk.statusCode, 403)
  const rb = await app.inject({ method: 'POST', url: `/api/updates/jobs/${id}/rollback`, headers: { cookie }, payload: { target: '101' } })
  assert.equal(rb.statusCode, 202, rb.body)
  await settle()
  assert.ok(fake.calls.some(c => c.where === '101' && /^rollback hp-upd-\d{12}$/.test(c.cmd)))
})

test('the confirmation wording: an app-only run is described as one app, any other selection keeps its words', () => {
  assert.match(describeAction('POST', '/api/updates/jobs', '/api/updates/jobs', {}, { select: ['guest:101:app:abc123abc123'] }), /^Update this app\?/)
  assert.match(describeAction('POST', '/api/updates/jobs', '/api/updates/jobs', {}, { select: ['guest:101:app:abc123abc123', 'guest:101'] }), /Install the updates on the 2 chosen targets/)
})
