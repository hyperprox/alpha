// Plex.tv identity: the reading of plex.tv's record (including the bad record a Home Assistant Plex integration once
// wrote), the alert, the restart fix and the Home Assistant repair with fakes, and the routes behind the real gate:
// operator for the restart, admin for the repair, no API tokens, a confirmation that names who is watching, nothing
// restarted without it, and Home Assistant entries deleted only when they are Plex ones the check flagged.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { buildPlexIdentityRoutes } from '../src/routes/plex-identity'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken } from '../src/lib/api-tokens'
import { requiredRole, needsConfirm } from '../src/lib/roles'
import { alertStep, assessIdentity, clean, emptyAlertState, flaggedEntries, parseResources, type AlertState } from '../src/lib/plex-identity/logic'
import { IdentityService, startIdentityWatch, type HaLink, type IdentityDeps, type PlexLink } from '../src/lib/plex-identity/service'
import { HttpHAClient } from '../src/lib/ha-control/client'
import { RESTART_SCRIPT } from '../src/lib/plex-identity/production'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'
import { injectConfirmed } from './fakes/confirm'

const MACHINE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const NOW = Date.UTC(2026, 11, 3)

// What plex.tv's /api/v2/resources said after Home Assistant's Plex integration overwrote the server's record.
const BAD_RECORD = { name: 'Example Server', product: 'Home Assistant', productVersion: '2026.11.4', platform: 'Home Assistant', platformVersion: '2026.11.4',
  device: 'Home Assistant', clientIdentifier: MACHINE, provides: 'controller', owned: true, presence: true, publicAddressMatches: false }
const GOOD_RECORD = { name: 'Example Server', product: 'Plex Media Server', productVersion: '1.43.5.11079-b3b13e506', platform: 'Linux', platformVersion: '6.1',
  device: 'PC', clientIdentifier: MACHINE, provides: 'server', owned: true, presence: true }
const OTHER = { name: 'Phone', product: 'Plex for Android', platform: 'Android', clientIdentifier: 'ffff0000ffff0000ffff', provides: 'player,pubsub-player', presence: false }

test('the good record is healthy', () => {
  const c = assessIdentity([OTHER, GOOD_RECORD], MACHINE, NOW)
  assert.equal(c.state, 'ok'); assert.deepEqual(c.problems, []); assert.equal(c.homeAssistantClash, false)
})

test('the bad Home Assistant record is a problem, said in plain words, and marked as Home Assistant\'s doing', () => {
  const c = assessIdentity([OTHER, BAD_RECORD], MACHINE, NOW)
  assert.equal(c.state, 'problem'); assert.equal(c.homeAssistantClash, true)
  assert.equal(c.headline, 'Plex.tv thinks your server is a Home Assistant remote, so the Plex website can\'t see it.')
  assert.deepEqual(c.problems.map(p => p.code).sort(), ['not_server', 'wrong_platform', 'wrong_product'])
  assert.equal(c.record?.provides, 'controller')
})

test('each rule alone: missing, not a server, wrong product, a client platform, offline', () => {
  assert.deepEqual(assessIdentity([OTHER], MACHINE, NOW).problems.map(p => p.code), ['missing'])
  assert.deepEqual(assessIdentity([], MACHINE, NOW).problems.map(p => p.code), ['missing'])
  assert.deepEqual(assessIdentity([{ ...GOOD_RECORD, provides: 'player' }], MACHINE, NOW).problems.map(p => p.code), ['not_server'])
  assert.deepEqual(assessIdentity([{ ...GOOD_RECORD, provides: 'client,server' }], MACHINE, NOW).state, 'ok', '"provides" is a list')
  assert.deepEqual(assessIdentity([{ ...GOOD_RECORD, product: 'Something Else' }], MACHINE, NOW).problems.map(p => p.code), ['wrong_product'])
  assert.deepEqual(assessIdentity([{ ...GOOD_RECORD, platform: 'Roku' }], MACHINE, NOW).problems.map(p => p.code), ['wrong_platform'])
  const off = assessIdentity([{ ...GOOD_RECORD, presence: false }], MACHINE, NOW)
  assert.deepEqual(off.problems.map(p => p.code), ['offline']); assert.match(off.headline, /offline, although it is running/)
  for (const platform of ['Linux', 'Windows', 'MacOSX', 'FreeBSD', 'Synology', 'QNAP']) assert.equal(assessIdentity([{ ...GOOD_RECORD, platform }], MACHINE, NOW).state, 'ok', platform)
})

test('text from plex.tv is cleaned, and an answer that is not a list is not a record', () => {
  assert.equal(clean('a\nb\u0000c  '), 'a b c')
  const c = assessIdentity([{ ...BAD_RECORD, platform: 'Home Assistant\n<script>' }], MACHINE, NOW)
  assert.ok(!/\n/.test(c.headline))
  assert.deepEqual(parseResources('not json'), []); assert.deepEqual(parseResources('{"a":1}'), []); assert.equal(parseResources(JSON.stringify([GOOD_RECORD])).length, 1)
})

const E = (id: string, title: string) => ({ entryId: id, title, source: 'user', state: 'loaded' })

test('which Home Assistant entries are blamed: only on a Home Assistant clash, by the server\'s name, never a guess among several', () => {
  const bad = assessIdentity([BAD_RECORD], MACHINE, NOW)
  assert.deepEqual(flaggedEntries(bad, [E('AAAAAAAAAA', 'Example Server'), E('BBBBBBBBBB', 'Other Plex')]).map(e => e.entryId), ['AAAAAAAAAA'])
  assert.deepEqual(flaggedEntries(bad, [E('AAAAAAAAAA', 'Renamed')]).map(e => e.entryId), ['AAAAAAAAAA'], 'one entry, no name match: that one')
  assert.deepEqual(flaggedEntries(bad, [E('AAAAAAAAAA', 'X'), E('BBBBBBBBBB', 'Y')]), [], 'several, none named like the server: nothing is guessed')
  assert.deepEqual(flaggedEntries(bad, []), [])
  assert.deepEqual(flaggedEntries(assessIdentity([GOOD_RECORD], MACHINE, NOW), [E('AAAAAAAAAA', 'Example Server')]), [])
  assert.deepEqual(flaggedEntries(assessIdentity([{ ...GOOD_RECORD, presence: false }], MACHINE, NOW), [E('AAAAAAAAAA', 'Example Server')]), [], 'a problem that is not Home Assistant\'s')
})

test('the alert: two bad looks in a row, once, and one all-clear; an unreadable look changes nothing', () => {
  let s: AlertState = emptyAlertState()
  const step = (st: 'ok' | 'problem' | 'unknown') => { const r = alertStep(s, st); s = r.next; return r }
  assert.equal(step('problem').fire, false)
  assert.equal(step('unknown').fire, false)
  assert.equal(step('problem').fire, true)
  assert.equal(step('problem').fire, false, 'once')
  assert.equal(step('unknown').clear, false)
  assert.equal(step('ok').clear, true)
  assert.equal(step('ok').clear, false)
  assert.equal(step('problem').fire, false, 'a fresh start counts again')
})

// ── the service, with fakes ─────────────────────────────────────────────────────────────────────

interface World { records: any[]; sessions: any[]; restarts: number; restartOk: boolean; entries: Array<{ entryId: string; title: string; domain: string }>; removed: string[]; audits: Array<{ action: string; details: any }>; published: any[]; slept: number[]; alert: AlertState; haSet: boolean; tvStatus: number; sessionsFail: boolean }
function world(over: Partial<World> = {}): World {
  return { records: [BAD_RECORD], sessions: [], restarts: 0, restartOk: true, entries: [{ entryId: 'AAAAAAAAAA', title: 'Example Server', domain: 'plex' }, { entryId: 'ZZZZZZZZZZ', title: 'Example Server', domain: 'hue' }],
    removed: [], audits: [], published: [], slept: [], alert: emptyAlertState(), haSet: true, tvStatus: 200, sessionsFail: false, ...over }
}
function deps(w: World, extra: Partial<IdentityDeps> = {}): IdentityDeps {
  const plex: PlexLink = {
    async get(p) {
      if (p === '/identity') return { MediaContainer: { machineIdentifier: MACHINE } }
      if (p === '/status/sessions') { if (w.sessionsFail) throw new Error('down'); return { MediaContainer: { size: w.sessions.length, Metadata: w.sessions } } }
      throw new Error(`unexpected ${p}`)
    },
    async textAt(origin, p, _t, headers) {
      assert.equal(origin, 'https://plex.tv'); assert.match(p, /^\/api\/v2\/resources/)
      assert.equal(headers?.['X-Plex-Client-Identifier'], 'hyperprox-test-client')
      if (w.tvStatus !== 200) throw new Error(`plex.tv returned HTTP ${w.tvStatus}`)
      return JSON.stringify(w.records)
    },
  }
  const ha: HaLink = {
    async entries() { return { entries: w.entries.filter(e => e.domain === 'plex' && !w.removed.includes(e.entryId)).map(e => ({ entryId: e.entryId, title: e.title, source: 'user', state: 'loaded' })) } },
    async remove(id) { const e = w.entries.find(x => x.entryId === id); if (!e || e.domain !== 'plex') throw new Error('That is not a Plex entry in Home Assistant (any more), so nothing was removed.'); w.removed.push(id) },
  }
  return {
    plex: async () => plex, clientId: async () => 'hyperprox-test-client', ha: async () => (w.haSet ? ha : null),
    async restart() { w.restarts++; if (w.restartOk) w.records = [GOOD_RECORD]; return w.restartOk ? { ok: true, message: 'Plex was restarted.' } : { ok: false, message: 'The restart did not work.' } },
    async audit(action, details) { w.audits.push({ action, details }) },
    async publish(e) { w.published.push(e) },
    state: { load: () => w.alert, save: s => { w.alert = s } },
    now: () => NOW + w.slept.reduce((a, b) => a + b, 0), sleep: async ms => { w.slept.push(ms) }, unlocked: () => true,
    cacheMs: 0, ...extra,
  }
}
const settle = async (svc: IdentityService) => { for (let i = 0; i < 200 && svc.active; i++) await new Promise(r => setImmediate(r)) }
const session = (user: string, title: string) => ({ type: 'movie', title, User: { title: user }, Player: {}, duration: 10, viewOffset: 1 })

test('the check reads plex.tv with the server\'s machine id and says what it found', async () => {
  const w = world(); const svc = new IdentityService(deps(w))
  assert.equal((await svc.check(true)).state, 'problem')
  w.records = [GOOD_RECORD]; assert.equal((await svc.check(true)).state, 'ok')
  w.tvStatus = 401; const c = await svc.check(true)
  assert.equal(c.state, 'unknown'); assert.match(c.headline, /did not accept the Plex token/)
  w.tvStatus = 500; assert.match((await svc.check(true)).headline, /could not read plex\.tv just now \(plex\.tv answered HTTP 500\)/)
})

test('re-register now: restarts once, waits, checks again, audits before and after; healthy is refused and restarts nothing', async () => {
  const w = world(); const svc = new IdentityService(deps(w))
  await svc.reregister('now', 'op@example.com'); await settle(svc)
  assert.equal(w.restarts, 1)
  assert.deepEqual(w.slept, [60_000], 'about a minute, then the check')
  assert.equal(svc.jobNow?.result?.fixed, true); assert.match(svc.jobNow!.result!.message, /lists it as a server again/)
  assert.deepEqual(w.audits.map(a => a.action), ['plex.identity.reregister', 'plex.identity.restart', 'plex.identity.reregister.result'])
  assert.equal(w.audits[0].details.by, 'op@example.com')
  await assert.rejects(() => svc.reregister('now', 'op@example.com'), (e: any) => e.code === 'nothing_to_fix')
  assert.equal(w.restarts, 1, 'a healthy record is never restarted for')
})

test('re-register: a restart that fails, and a record that stays wrong, are said plainly; an unreadable record is not restarted for', async () => {
  const w = world({ restartOk: false }); const svc = new IdentityService(deps(w))
  await svc.reregister('now', 'op'); await settle(svc)
  assert.equal(svc.jobNow?.result?.fixed, false); assert.equal(svc.jobNow?.result?.message, 'The restart did not work.')
  const w2 = world(); const d2 = deps(w2); d2.restart = async () => { w2.restarts++; return { ok: true, message: 'ok' } }
  const s2 = new IdentityService(d2)
  await s2.reregister('now', 'op'); await settle(s2)
  assert.equal(s2.jobNow?.result?.fixed, false); assert.match(s2.jobNow!.result!.message, /still shows the wrong record/)
  assert.deepEqual(w2.slept, [60_000, 30_000, 30_000], 'a few looks, then it says so')
  const w3 = world({ tvStatus: 500 }); const s3 = new IdentityService(deps(w3))
  await assert.rejects(() => s3.reregister('now', 'op'), (e: any) => e.code === 'unknown'); assert.equal(w3.restarts, 0)
})

test('when nobody is watching: waits while anyone is, restarts at zero, never when the look fails, gives up at the cap, can be cancelled', async () => {
  const w = world({ sessions: [session('ann', 'Paper Moons')] }); let looks = 0
  const d = deps(w, { async sleep(ms) { w.slept.push(ms); if (++looks === 3) w.sessions = [] } })
  const svc = new IdentityService(d)
  await svc.reregister('idle', 'op'); await settle(svc)
  assert.equal(w.restarts, 1); assert.deepEqual(w.slept.slice(0, 3), [30_000, 30_000, 30_000], 'it looked every 30 seconds'); assert.equal(svc.jobNow?.result?.fixed, true)

  const w2 = world({ sessions: [session('ann', 'x')] }); const s2 = new IdentityService(deps(w2, { idleCapMs: 100_000 }))
  await s2.reregister('idle', 'op'); await settle(s2)
  assert.equal(w2.restarts, 0); assert.match(s2.jobNow!.result!.message, /was not restarted/)

  const w3 = world({ sessionsFail: true }); const s3 = new IdentityService(deps(w3, { idleCapMs: 100_000 }))
  await s3.reregister('idle', 'op'); await settle(s3)
  assert.equal(w3.restarts, 0, 'a look that fails is not "nobody"')

  const w4 = world({ sessions: [session('ann', 'x')] }); const s4 = new IdentityService(deps(w4, { sleep: async () => { await new Promise(r => setImmediate(r)) } }))
  await s4.reregister('idle', 'op'); assert.equal(s4.active?.phase, 'waiting-idle')
  assert.equal(s4.cancel('op'), true); await settle(s4)
  assert.equal(w4.restarts, 0); assert.equal(s4.cancel('op'), false)
})

test('Home Assistant repair: deletes only the flagged Plex entry, proves it is gone, then re-registers; the manual step is one line', async () => {
  const w = world(); const svc = new IdentityService(deps(w))
  const r = await svc.repair('now', 'admin@example.com'); await settle(svc)
  assert.deepEqual(w.removed, ['AAAAAAAAAA'], 'the other integration is never touched')
  assert.deepEqual(r.removed, ['Example Server'])
  assert.equal(r.nextStep, 'In Home Assistant: Add integration → Plex → sign in.')
  assert.equal(w.restarts, 1); assert.equal(svc.jobNow?.result?.fixed, true)
  assert.deepEqual(w.audits.map(a => a.action), ['plex.identity.ha.delete', 'plex.identity.ha.delete.result', 'plex.identity.reregister', 'plex.identity.restart', 'plex.identity.reregister.result'])
})

test('Home Assistant repair refuses without a Home Assistant clash, without a Home Assistant, or when it cannot tell which entry; a failed delete stops before the restart', async () => {
  const healthy = world({ records: [GOOD_RECORD] }); await assert.rejects(() => new IdentityService(deps(healthy)).repair('now', 'a'), (e: any) => e.code === 'no_clash')
  assert.deepEqual(healthy.removed, [])
  const noHa = world({ haSet: false }); await assert.rejects(() => new IdentityService(deps(noHa)).repair('now', 'a'), (e: any) => e.code === 'no_ha')
  const many = world({ entries: [{ entryId: 'AAAAAAAAAA', title: 'One', domain: 'plex' }, { entryId: 'BBBBBBBBBB', title: 'Two', domain: 'plex' }] })
  await assert.rejects(() => new IdentityService(deps(many)).repair('now', 'a'), (e: any) => e.code === 'cannot_tell'); assert.deepEqual(many.removed, []); assert.equal(many.restarts, 0)
  const w = world(); const d = deps(w); const real = (await d.ha())!
  d.ha = async () => ({ entries: real.entries, async remove() { throw new Error('Home Assistant refused the token.') } })
  await assert.rejects(() => new IdentityService(d).repair('now', 'a'), (e: any) => e.code === 'ha_failed' && /Plex was not restarted/.test(e.message)); assert.equal(w.restarts, 0)
})

test('the watch raises one alert after two bad looks, and one all-clear; it stays quiet during a fix, when locked, and for an unreadable look', async () => {
  const w = world(); const svc = new IdentityService(deps(w))
  await svc.tick(); assert.equal(w.published.length, 0)
  await svc.tick(); assert.equal(w.published.length, 1)
  const e = w.published[0]
  assert.equal(e.type, 'plex.identity'); assert.equal(e.severity, 'warning'); assert.equal(e.fingerprint, 'plex-identity')
  assert.match(e.lines[0], /Home Assistant remote/); assert.match(e.lines[1], /Repair Plex link/)
  await svc.tick(); assert.equal(w.published.length, 1, 'once')
  w.tvStatus = 500; await svc.tick(); assert.equal(w.published.length, 1)
  w.tvStatus = 200; w.records = [GOOD_RECORD]; await svc.tick()
  assert.equal(w.published.length, 2); assert.equal(w.published[1].resolved, true)
  const locked = world(); await new IdentityService(deps(locked, { unlocked: () => false })).tick(); assert.equal(locked.published.length, 0)
  const stop = startIdentityWatch({ tick: async () => {} }, undefined, 1_000_000, 1_000_000); stop()
})

test('the Home Assistant client deletes only a domain "plex" entry that Home Assistant lists right now', async () => {
  const c = new HttpHAClient({ url: 'http://ha.example:8123', token: 'x', insecureTLS: false })
  const calls: string[] = []
  ;(c as any).ws = async (cmds: any[]) => { calls.push(`ws ${cmds[0].type} ${cmds[0].domain}`); return [[
    { entry_id: 'AAAAAAAAAA', domain: 'plex', title: 'Example Server', source: 'user', state: 'loaded' },
    { entry_id: 'ZZZZZZZZZZ', domain: 'hue', title: 'Hue', source: 'user', state: 'loaded' },
    { entry_id: 'bad id', domain: 'plex', title: 'x' }] ] }
  ;(c as any).json = async (method: string, path: string) => { calls.push(`${method} ${path}`); return { require_restart: false } }
  assert.deepEqual((await c.plexEntries()).map(e => e.entryId), ['AAAAAAAAAA'], 'only plex, only well-formed ids')
  await assert.rejects(() => c.deletePlexEntry('ZZZZZZZZZZ'), /not a Plex entry/)
  await assert.rejects(() => c.deletePlexEntry('../../auth'), /not a Home Assistant entry id/)
  await assert.rejects(() => c.deletePlexEntry('QQQQQQQQQQ'), /not a Plex entry/)
  assert.ok(!calls.some(x => x.startsWith('DELETE')), 'nothing was deleted so far')
  await c.deletePlexEntry('AAAAAAAAAA')
  assert.deepEqual(calls.filter(x => x.startsWith('DELETE')), ['DELETE /api/config/config_entries/entry/AAAAAAAAAA'])
  ;(c as any).ws = async () => [null]
  await assert.rejects(() => c.plexEntries(), /not an administrator/)
})

test('the restart script touches only the plexmediaserver service', () => {
  assert.match(RESTART_SCRIPT, /systemctl restart plexmediaserver\.service/)
  assert.ok(!/docker|rm |kill|pct |reboot/.test(RESTART_SCRIPT))
})

// ── the routes, behind the real gate ───────────────────────────────────────────────────────────────

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')
broker.addUser('op@example.com', 'operator master password', 'operator')
broker.addUser('viewer@example.com', 'viewer master password', 'viewer')
const tokens = new MemoryApiTokenStore()
let app: FastifyInstance
let W = world()
let SVC: IdentityService
const auditRows: Array<{ action: string; details?: any }> = []

before(async () => {
  setBroker(broker); setApiTokenStore(tokens)
  setAuditSink({ async write(r) { auditRows.push(r) } })
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  W = world({ sessions: [session('ann', 'Paper Moons'), session('bo', 'Harbour Lights')] })
  SVC = new IdentityService(deps(W))
  app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(buildPlexIdentityRoutes({ service: () => SVC }), { prefix: '/api/plugins/plex' })
  await app.ready()
})
after(async () => { setApiTokenStore(null); setAuditSink(null); if (isUnlocked()) await lock('manual'); await app.close() })

const BASE = '/api/plugins/plex/identity'

test('the role matrix: the read is a viewer\'s, the restart an operator\'s, the Home Assistant repair an admin\'s; the route asks for the confirmation itself', () => {
  assert.equal(requiredRole('GET', BASE), 'viewer')
  assert.equal(requiredRole('POST', `${BASE}/reregister`), 'operator')
  assert.equal(requiredRole('POST', `${BASE}/cancel`), 'operator')
  assert.equal(requiredRole('POST', `${BASE}/ha-repair`), 'admin')
  assert.equal(requiredRole('POST', `${BASE}/anything-else`), 'admin')
  assert.equal(needsConfirm('POST', `${BASE}/reregister`), false, 'the route confirms, with its own sentence')
})

test('a viewer reads the record and a count of who is watching, not their names; an operator sees names and Home Assistant', async () => {
  const v = await signIn(app, 'viewer@example.com', 'viewer master password')
  const r = await app.inject({ method: 'GET', url: BASE, headers: { cookie: v.cookie } })
  assert.equal(r.statusCode, 200, r.body)
  const d = r.json().data
  assert.equal(d.check.state, 'problem'); assert.equal(d.watching.count, 2); assert.deepEqual(d.watching.people, []); assert.equal(d.ha, null)
  const o = await signIn(app, 'op@example.com', 'operator master password')
  const d2 = (await app.inject({ method: 'GET', url: BASE, headers: { cookie: o.cookie } })).json().data
  assert.deepEqual(d2.watching.people.map((p: any) => p.user), ['ann', 'bo'])
  assert.equal(d2.ha.entries.find((e: any) => e.flagged).title, 'Example Server')
  assert.equal(d2.ha.entries.length, 1, 'only Plex entries are ever listed')
})

test('a viewer and an API token cannot restart Plex; nothing is restarted', async () => {
  const v = await signIn(app, 'viewer@example.com', 'viewer master password')
  assert.equal((await app.inject({ method: 'POST', url: `${BASE}/reregister`, headers: { cookie: v.cookie }, payload: { mode: 'now' } })).statusCode, 403)
  const t = (await createApiToken({ name: 'auto', role: 'admin' }, 'test', tokens)).token
  for (const [u, p] of [[`${BASE}/reregister`, { mode: 'now' }], [`${BASE}/ha-repair`, { mode: 'now' }]] as const) {
    const r = await app.inject({ method: 'POST', url: u, headers: { authorization: `Bearer ${t}` }, payload: p })
    assert.equal(r.statusCode, 403, u); assert.equal(r.json().code, 'token_forbidden')
  }
  assert.equal(W.restarts, 0)
})

test('an operator is asked first, with who is watching in the sentence, and nothing restarts until they confirm', async () => {
  const o = await signIn(app, 'op@example.com', 'operator master password')
  const first = await app.inject({ method: 'POST', url: `${BASE}/reregister`, headers: { cookie: o.cookie }, payload: { mode: 'now' } })
  assert.equal(first.statusCode, 403); assert.equal(first.json().code, 'confirm_required')
  const said = first.json().confirm.summary as string
  assert.match(said, /2 people are watching right now \(ann \(Paper Moons\), bo \(Harbour Lights\)\)/); assert.match(said, /Restart Plex now/)
  assert.equal(W.restarts, 0)
  const idle = await app.inject({ method: 'POST', url: `${BASE}/reregister`, headers: { cookie: o.cookie }, payload: { mode: 'idle' } })
  assert.match(idle.json().confirm.summary, /as soon as nobody is watching/)
  const bad = await app.inject({ method: 'POST', url: `${BASE}/reregister`, headers: { cookie: o.cookie }, payload: { mode: 'sometime' } })
  assert.equal(bad.statusCode, 400)
  const done = await injectConfirmed(app, { method: 'POST', url: `${BASE}/reregister`, headers: { cookie: o.cookie }, payload: { mode: 'now' } })
  assert.equal(done.statusCode, 200, done.body)
  await settle(SVC)
  assert.equal(W.restarts, 1)
  assert.ok(auditRows.some(a => a.action === 'action.confirmed' || a.action === 'plex.identity.reregister'), 'confirmed and audited')
  const again = await injectConfirmed(app, { method: 'POST', url: `${BASE}/reregister`, headers: { cookie: o.cookie }, payload: { mode: 'now' } })
  assert.equal(again.statusCode, 409, 'the record is healthy now: nothing to do'); assert.equal(again.json().code, 'nothing_to_fix')
  assert.equal(W.restarts, 1)
})

test('the Home Assistant repair is admin only, names the entry in the confirmation, and deletes it only after it', async () => {
  W.records = [BAD_RECORD]; W.removed = []; W.restarts = 0
  const o = await signIn(app, 'op@example.com', 'operator master password')
  assert.equal((await app.inject({ method: 'POST', url: `${BASE}/ha-repair`, headers: { cookie: o.cookie }, payload: { mode: 'now' } })).statusCode, 403)
  const a = await signIn(app, 'admin@example.com', 'admin master password')
  const first = await app.inject({ method: 'POST', url: `${BASE}/ha-repair`, headers: { cookie: a.cookie }, payload: { mode: 'now' } })
  assert.equal(first.statusCode, 403); assert.equal(first.json().code, 'confirm_required')
  assert.match(first.json().confirm.summary, /Remove the Plex entry "Example Server" from Home Assistant, then restart Plex now/)
  assert.deepEqual(W.removed, []); assert.equal(W.restarts, 0)
  const done = await injectConfirmed(app, { method: 'POST', url: `${BASE}/ha-repair`, headers: { cookie: a.cookie }, payload: { mode: 'now' } })
  assert.equal(done.statusCode, 200, done.body); await settle(SVC)
  assert.deepEqual(W.removed, ['AAAAAAAAAA']); assert.equal(W.restarts, 1)
  assert.equal(done.json().data.nextStep, 'In Home Assistant: Add integration → Plex → sign in.')
})
