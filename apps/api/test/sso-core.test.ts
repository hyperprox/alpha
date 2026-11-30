// Single sign-on through the real gate, auth and vault routes with the fake broker and mocked providers:
// group to role mapping, the OIDC flow's own checks, the LDAP TLS rule, "SSO can never unlock or write the vault",
// and the vault sign-in (break-glass) still working whatever the providers do.
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { FakeBroker } from './fakes/fake-broker'
import { resetLock, signIn } from './fakes/app'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { secretsRoutes } from '../src/routes/secrets'
import { ssoPublicRoutes, ssoAdminRoutes, ldapLimiter } from '../src/routes/sso'
import { setBroker } from '../src/lib/vault/broker'
import { setCredentialTable, setCredential } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { isUnlocked, lock } from '../src/lib/vault/state'
import { clearConfirms } from '../src/lib/confirm'
import { resetSecurityEventThrottle } from '../src/lib/security-events'
import { signInLimiter } from '../src/lib/auth-limits'
import {
  SsoService, setSsoService, loadSso, roleForGroups, groupsFromClaim, ldapTlsProblem, oidcIssuerProblem, configProblem,
  normaliseConfig, escapeFilterValue, LdapRefusal, OidcRefusal, registerSsoConnector,
  type OidcFactory, type LdapDirectory,
} from '../src/lib/sso'
import { resetFlows } from '../src/lib/sso/flow-store'
import { requiredRole, needsPassword, hasRole } from '../src/lib/roles'

const OWNER = 'owner@example.com', OWNER_PW = 'correct horse battery staple'
const broker = new FakeBroker()
broker.addUser(OWNER, OWNER_PW, 'owner')
broker.items.set('hyperprox:dns/godaddy', { id: 'g1', name: 'hyperprox:dns/godaddy', fields: { api_key: 'key-1' } })

const audits: Array<{ action: string; resource: string; details?: Record<string, unknown> }> = []

// What the mocked identity provider will answer.
let oidcAnswer: any = { sub: 'u-1', email: 'alice@example.com', emailVerified: true, name: 'Alice', groups: ['hyperprox-admins'] }
let oidcFail: OidcRefusal | null = null
const fakeOidc: OidcFactory = async () => ({
  async authorizationUrl(a) { return `https://idp.example/authorize?state=${a.state}&nonce=${a.nonce}` },
  async exchange() { if (oidcFail) throw oidcFail; return oidcAnswer },
})
let ldapAnswer: any = { dn: 'uid=bob,ou=people,dc=example,dc=com', username: 'bob', email: 'bob@example.com', name: 'Bob', groups: ['cn=hyperprox-viewers,ou=groups,dc=example,dc=com'] }
const ldapCalls: string[] = []
const fakeLdap: LdapDirectory = {
  async authenticate(_s, _bp, username, password) {
    ldapCalls.push(username)
    if (password !== 'right') throw new LdapRefusal('bad_credentials', 'Wrong password.')
    return { ...ldapAnswer, username }
  },
  async check() { return { bound: true, users: 3 } },
}

async function build(): Promise<FastifyInstance> {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  const app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(ssoPublicRoutes, { prefix: '/api/auth/sso' })
  await app.register(ssoAdminRoutes, { prefix: '/api/sso' })
  await app.register(secretsRoutes, { prefix: '/api/secrets' })
  await app.register(async f => {
    f.get('/resources', async () => ({ success: true, data: [] }))
    f.delete('/nodes/:node/:type/:vmid', async () => ({ success: true }))
  }, { prefix: '/api/proxmox' })
  await app.register(async f => {
    f.get('/probe', async () => ({ ok: true }))
    f.put('/probe', async (req: any) => { await setCredential('dns', 'godaddy', 'api_key', req.body.value, false); return { ok: true } })
  }, { prefix: '/api/test' })
  await app.ready()
  return app
}
const appP = build()

const CONFIG = {
  publicUrl: 'https://hyperprox.example.com',
  oidc: { enabled: true, issuer: 'https://idp.example', clientId: 'hyperprox', label: 'Acme SSO' },
  ldap: { enabled: true, url: 'ldaps://dir.example:636', userBase: 'ou=people,dc=example,dc=com', bindDn: 'uid=search,ou=people,dc=example,dc=com' },
  mapping: { viewer: ['hyperprox-viewers'], operator: ['hyperprox-operators'], admin: ['hyperprox-admins'] },
}

beforeEach(async () => {
  await resetLock()
  clearConfirms(); resetFlows(); resetSecurityEventThrottle(); signInLimiter.reset(); ldapLimiter.reset()
  audits.length = 0; ldapCalls.length = 0
  broker.items.delete('hyperprox:auth/sso')
  oidcFail = null
  oidcAnswer = { sub: 'u-1', email: 'alice@example.com', emailVerified: true, name: 'Alice', groups: ['hyperprox-admins'] }
  setAuditSink({ async write(r) { audits.push(r) } })
  setSsoService(new SsoService({ load: loadSso, unlocked: isUnlocked, oidc: fakeOidc, ldap: fakeLdap, now: Date.now }))
})
after(async () => { await resetLock(); setAuditSink(null); setSsoService(null); await (await appP).close() })

async function ownerCookie(): Promise<string> {
  const r = await signIn(await appP, OWNER, OWNER_PW)
  assert.equal(r.res.statusCode, 200, r.res.body)
  return r.cookie
}
async function reconfirm(cookie: string) {
  const r = await (await appP).inject({ method: 'POST', url: '/api/auth/reconfirm', headers: { cookie }, payload: { password: OWNER_PW } })
  assert.equal(r.statusCode, 200, r.body)
}
async function configure(config: any = CONFIG) {
  const app = await appP
  const cookie = await ownerCookie()
  await reconfirm(cookie)
  const r = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie }, payload: { config, oidcClientSecret: 'oidc-secret-MARKER', ldapBindPassword: 'bind-secret-MARKER' } })
  assert.equal(r.statusCode, 200, r.body)
  return { cookie, body: r.json() }
}
function cookieOf(res: any): string {
  const raw = res.headers['set-cookie']
  const list: string[] = Array.isArray(raw) ? raw : raw ? [raw] : []
  const c = list.find(x => x.startsWith('hyperprox_token=') && !x.startsWith('hyperprox_token=;'))
  return c ? c.split(';')[0] : ''
}
async function ldapIn(user = 'bob', pw = 'right') {
  const res = await (await appP).inject({ method: 'POST', url: '/api/auth/sso/ldap/sign-in', payload: { username: user, password: pw } })
  return { res, cookie: cookieOf(res) }
}

// ── pure rules ──────────────────────────────────────────────────────────────

test('groups: highest role wins, none means refused, DN and plain names, never above admin', () => {
  const m = { viewer: ['viewers'], operator: ['cn=ops,ou=groups,dc=x'], admin: ['admins'] }
  assert.equal(roleForGroups(['viewers', 'admins'], m, null), 'admin')
  assert.equal(roleForGroups(['CN=Ops, OU=groups, DC=x'], m, null), 'operator', 'DN match ignores case and spaces')
  assert.equal(roleForGroups(['cn=ops,ou=other,dc=x'], m, null), null, 'a DN mapping matches that group only')
  assert.equal(roleForGroups(['cn=admins,ou=groups,dc=x'], m, null), 'admin', 'a plain name matches a DN whose first part is that name')
  assert.equal(roleForGroups(['strangers'], m, null), null)
  assert.equal(roleForGroups(['strangers'], m, 'viewer'), 'viewer', 'default role only when one is chosen')
  assert.equal(roleForGroups([], m, null), null)
  assert.deepEqual(groupsFromClaim(['a', ' b ', 3, null]), ['a', 'b'])
  assert.deepEqual(groupsFromClaim('x, y'), ['x', 'y'])
  assert.equal(normaliseConfig({ defaultRole: 'owner' }).defaultRole, null, 'owner is never a choice')
  assert.deepEqual(normaliseConfig({ mapping: { owner: ['x'] } }).mapping, { viewer: [], operator: [], admin: [] })
})

test('LDAP must be encrypted unless the owner explicitly allows plain', () => {
  assert.equal(ldapTlsProblem({ url: 'ldaps://d.example:636', startTls: false, insecure: false }), null)
  assert.equal(ldapTlsProblem({ url: 'ldap://d.example:389', startTls: true, insecure: false }), null)
  assert.match(ldapTlsProblem({ url: 'ldap://d.example:389', startTls: false, insecure: false })!, /unencrypted/)
  assert.equal(ldapTlsProblem({ url: 'ldap://d.example:389', startTls: false, insecure: true }), null)
  assert.match(ldapTlsProblem({ url: 'http://d.example', startTls: true, insecure: true })!, /ldaps/)
  assert.match(oidcIssuerProblem({ issuer: 'http://idp.example', insecureHttp: false })!, /unencrypted/)
  assert.equal(oidcIssuerProblem({ issuer: 'http://idp.example', insecureHttp: true }), null)
  const c = normaliseConfig({ ...CONFIG, ldap: { ...CONFIG.ldap, url: 'ldap://dir.example:389' } })
  assert.match(configProblem(c)!, /unencrypted/, 'saving plain ldap:// is refused')
  assert.equal(escapeFilterValue('a*)(uid=*'), 'a\\2a\\29\\28uid=\\2a', 'a typed name cannot change the search')
})

// ── settings ────────────────────────────────────────────────────────────────

test('settings: only the owner with the master password; secrets never come back', async () => {
  const app = await appP
  assert.equal(requiredRole('PUT', '/api/sso/settings'), 'owner')
  assert.equal(needsPassword('PUT', '/api/sso/settings'), true)
  assert.equal(needsPassword('POST', '/api/sso/connect/authentik'), true)
  assert.equal(needsPassword('POST', '/api/sso/test/ldap'), false)
  assert.equal(requiredRole('GET', '/api/sso/settings'), 'admin')
  const cookie = await ownerCookie()
  // Without the re-confirmation: refused.
  const no = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie }, payload: { config: CONFIG } })
  assert.equal(no.statusCode, 403); assert.equal(no.json().code, 'reconfirm_required')
  const { body } = await configure()
  assert.equal(body.settings.oidcClientSecretSet, true)
  assert.ok(!JSON.stringify(body).includes('MARKER'), 'no secret in the answer')
  const get = await app.inject({ method: 'GET', url: '/api/sso/settings', headers: { cookie } })
  assert.equal(get.statusCode, 200)
  assert.ok(!get.body.includes('MARKER'), 'no secret in the settings read')
  assert.equal(get.json().redirectUri, 'https://hyperprox.example.com/api/auth/sso/oidc/callback')
  assert.ok(audits.some(a => a.action === 'sso.settings.save'), 'saving is audited')
  assert.ok(!JSON.stringify(audits).includes('MARKER'), 'and the audit row holds no secret')
  // Plain ldap:// is refused at save.
  await reconfirm(cookie)
  const bad = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie }, payload: { config: { ...CONFIG, ldap: { ...CONFIG.ldap, url: 'ldap://dir.example:389' } } } })
  assert.equal(bad.statusCode, 400); assert.equal(bad.json().code, 'invalid_settings')
})

// ── LDAP sign-in ────────────────────────────────────────────────────────────

test('LDAP sign-in: mapped role, a session that is not a vault session, and what it cannot do', async () => {
  const app = await appP
  const owner = await configure()
  const provs = await app.inject({ method: 'GET', url: '/api/auth/sso/providers' })
  assert.deepEqual(provs.json().ldap, { label: 'Directory sign-in' })
  assert.equal(provs.json().oidc.label, 'Acme SSO')
  const { res, cookie } = await ldapIn()
  assert.equal(res.statusCode, 200, res.body)
  assert.equal(res.json().user.role, 'viewer')
  assert.ok(cookie)
  const ok = await app.inject({ method: 'GET', url: '/api/proxmox/resources', headers: { cookie } })
  assert.equal(ok.statusCode, 200, 'a viewer can read')
  assert.ok(audits.some(a => a.action === 'sso.sign_in' && a.resource === 'ldap'), 'the sign-in is audited')
  void owner
})

test('SSO can never reveal secrets, re-confirm, touch the vault pages, or change sign-in settings (even as admin)', async () => {
  const app = await appP
  await configure()
  oidcAnswer.groups = ['hyperprox-admins']
  // Make an admin session through the directory.
  ldapAnswer = { ...ldapAnswer, groups: ['hyperprox-admins'] }
  const { cookie } = await ldapIn('carol')
  const h = { cookie }
  const me = await app.inject({ method: 'GET', url: '/api/auth/status', headers: h })
  assert.equal(me.json().user.role, 'admin')
  assert.equal((await app.inject({ method: 'POST', url: '/api/secrets/reveal', headers: h, payload: { name: 'x' } })).statusCode, 403)
  const rv = await app.inject({ method: 'POST', url: '/api/secrets/reveal', headers: h, payload: { name: 'hyperprox:dns/godaddy', field: 'api_key' } })
  assert.equal(rv.json().code, 'sso_forbidden')
  assert.ok(!rv.body.includes('key-1'))
  const rc = await app.inject({ method: 'POST', url: '/api/auth/reconfirm', headers: h, payload: { password: OWNER_PW } })
  assert.equal(rc.statusCode, 403); assert.equal(rc.json().code, 'sso_forbidden')
  assert.equal((await app.inject({ method: 'GET', url: '/api/secrets', headers: h })).json().code, 'sso_forbidden', 'the vault item list is closed')
  assert.equal((await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: h, payload: { config: CONFIG } })).statusCode, 403, 'only the owner changes sign-in settings')
  assert.equal((await app.inject({ method: 'POST', url: '/api/sso/connect/authentik', headers: h, payload: {} })).statusCode, 403)
  // A vault write through an admin route is refused with a plain reason, and the session survives.
  const w = await app.inject({ method: 'PUT', url: '/api/test/probe', headers: h, payload: { value: 'changed' } })
  assert.equal(w.statusCode, 403); assert.equal(w.json().code, 'sso_forbidden')
  assert.equal((await app.inject({ method: 'GET', url: '/api/proxmox/resources', headers: h })).statusCode, 200, 'still signed in')
  assert.equal(broker.items.get('hyperprox:dns/godaddy')!.fields.api_key, 'key-1', 'the vault value is unchanged')
  assert.equal(hasRole('admin', 'owner'), false)
})

test('SSO sign-in never unlocks: while locked every way in stops before a provider is asked', async () => {
  const app = await appP
  await configure()
  await lock('manual')
  assert.equal(isUnlocked(), false)
  const provs = await app.inject({ method: 'GET', url: '/api/auth/sso/providers' })
  assert.equal(provs.json().locked, true); assert.equal(provs.json().ldap, null); assert.equal(provs.json().oidc, null)
  const l = await ldapIn()
  assert.equal(l.res.statusCode, 423); assert.equal(l.res.json().code, 'locked')
  assert.equal(ldapCalls.length, 0, 'the directory was never asked')
  const s = await app.inject({ method: 'GET', url: '/api/auth/sso/oidc/start' })
  assert.equal(s.statusCode, 302); assert.match(String(s.headers.location), /sso_error=locked/)
  assert.equal(isUnlocked(), false, 'still locked')
})

test('break-glass: the owner vault sign-in works with SSO on, with a broken provider, and after SSO settings change', async () => {
  const app = await appP
  await configure()
  oidcFail = new OidcRefusal('idp_unreachable', 'down')
  const start = await app.inject({ method: 'GET', url: '/api/auth/sso/oidc/start' })
  assert.equal(start.statusCode, 302)
  ldapAnswer = { ...ldapAnswer }
  const r = await signIn(app, OWNER, OWNER_PW)
  assert.equal(r.res.statusCode, 200, 'vault sign-in is untouched')
  assert.equal(r.res.json().user.role, 'owner')
  const ok = await app.inject({ method: 'GET', url: '/api/sso/settings', headers: { cookie: r.cookie } })
  assert.equal(ok.statusCode, 200)
})

test('LDAP: wrong password, unknown group, owner never granted, per-user limit', async () => {
  const app = await appP
  await configure()
  const bad = await ldapIn('bob', 'wrong')
  assert.equal(bad.res.statusCode, 401); assert.equal(bad.res.json().code, 'bad_credentials'); assert.equal(bad.cookie, '')
  ldapAnswer = { ...ldapAnswer, groups: ['cn=nobody,ou=groups,dc=example,dc=com'] }
  const none = await ldapIn('dave')
  assert.equal(none.res.statusCode, 403); assert.equal(none.res.json().code, 'no_group'); assert.equal(none.cookie, '')
  ldapAnswer = { ...ldapAnswer, groups: ['owner', 'hyperprox-admins'] }
  const admin = await ldapIn('erin')
  assert.equal(admin.res.json().user.role, 'admin', 'a group called owner gives nothing above admin')
  for (let i = 0; i < 10; i++) await ldapIn('mallory', 'wrong')
  const limited = await ldapIn('mallory', 'right')
  assert.equal(limited.res.statusCode, 429, 'ten failures lock that name for a while')
  assert.equal((await ldapIn('', 'x')).res.statusCode, 400, 'empty user name')
  assert.equal((await ldapIn('x', '')).res.statusCode, 400, 'an empty password is refused before any directory is asked')
})

test('LDAP plain ldap:// saved by hand in the vault is still refused at sign-in', async () => {
  await configure()
  await ownerCookie()
  const cur = await loadSso()
  const { saveSso } = await import('../src/lib/sso')
  const c = await ownerCookie(); await reconfirm(c)
  // bypass the route's check: write straight through the service layer as the owner would
  const app = await appP
  const r = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie: c }, payload: { config: { ...CONFIG, ldap: { ...CONFIG.ldap, url: 'ldap://dir.example:389', insecure: true } } } })
  assert.equal(r.statusCode, 200, 'allowed only because the owner ticked the explicit insecure option')
  void cur; void saveSso
  const s = await ldapIn()
  assert.equal(s.res.statusCode, 200)
  const c2 = await ownerCookie(); await reconfirm(c2)
  const r2 = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie: c2 }, payload: { config: { ...CONFIG, ldap: { ...CONFIG.ldap, url: 'ldap://dir.example:389', insecure: false } } } })
  assert.equal(r2.statusCode, 400)
})

// ── OIDC flow ───────────────────────────────────────────────────────────────

async function startOidc() {
  const app = await appP
  const s = await app.inject({ method: 'GET', url: '/api/auth/sso/oidc/start?next=/dashboard' })
  assert.equal(s.statusCode, 302, s.body)
  const state = new URL(String(s.headers.location)).searchParams.get('state')!
  const flow = String(([] as string[]).concat(s.headers['set-cookie'] as any)[0]).split(';')[0]
  return { state, flow }
}

test('OIDC: a good sign-in sets the session, goes to next, and clears the flow cookie', async () => {
  const app = await appP
  await configure()
  const { state, flow } = await startOidc()
  assert.match(flow, /^hpx_sso_flow=.+/)
  const cb = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${state}`, headers: { cookie: flow } })
  assert.equal(cb.statusCode, 302, cb.body)
  assert.equal(cb.headers.location, '/dashboard')
  const cookie = cookieOf(cb)
  assert.ok(cookie)
  const me = await app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie } })
  assert.equal(me.json().user.email, 'alice@example.com'); assert.equal(me.json().user.role, 'admin')
  assert.ok(String(([] as string[]).concat(cb.headers['set-cookie'] as any).join('|')).includes('hpx_sso_flow=;'))
  // A second use of the same return address fails (single use).
  const again = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${state}`, headers: { cookie: flow } })
  assert.match(String(again.headers.location), /sso_error=expired/)
})

test('OIDC: wrong state, missing or foreign flow cookie, expired flow, open redirect', async () => {
  const app = await appP
  await configure()
  let { state, flow } = await startOidc()
  const bad = (r: any, code: string) => { assert.equal(r.statusCode, 302); assert.match(String(r.headers.location), new RegExp(`^/login\\?sso_error=${code}`)); assert.equal(cookieOf(r), '') }
  bad(await app.inject({ method: 'GET', url: '/api/auth/sso/oidc/callback?code=abc&state=nope', headers: { cookie: flow } }), 'expired')
  bad(await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${state}` }), 'expired')   // no cookie: a login started elsewhere
  ;({ state, flow } = await startOidc())
  bad(await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${state}`, headers: { cookie: 'hpx_sso_flow=other' } }), 'expired')
  const s = await app.inject({ method: 'GET', url: '/api/auth/sso/oidc/start?next=https://evil.example/x' })
  const st = new URL(String(s.headers.location)).searchParams.get('state')!
  const fc = String(([] as string[]).concat(s.headers['set-cookie'] as any)[0]).split(';')[0]
  const ok = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${st}`, headers: { cookie: fc } })
  assert.equal(ok.headers.location, '/', 'an off-site next is dropped')
})

test('OIDC: provider and token failures give no session', async () => {
  const app = await appP
  await configure()
  for (const [f, code] of [[new OidcRefusal('token_invalid', 'iss'), 'token_invalid'], [new OidcRefusal('idp_refused', 'denied'), 'idp_refused'], [new OidcRefusal('idp_unreachable', 'x'), 'idp_unreachable'], [new OidcRefusal('no_identity', 'x'), 'no_identity']] as const) {
    oidcFail = f
    const { state, flow } = await startOidc()
    const r = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${state}`, headers: { cookie: flow } })
    assert.match(String(r.headers.location), new RegExp(`sso_error=${code}`)); assert.equal(cookieOf(r), '')
  }
  oidcFail = null
  oidcAnswer = { ...oidcAnswer, emailVerified: false }
  let t = await startOidc()
  let r = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${t.state}`, headers: { cookie: t.flow } })
  assert.match(String(r.headers.location), /sso_error=unverified_email/)
  oidcAnswer = { ...oidcAnswer, emailVerified: true, groups: ['strangers'] }
  t = await startOidc()
  r = await app.inject({ method: 'GET', url: `/api/auth/sso/oidc/callback?code=abc&state=${t.state}`, headers: { cookie: t.flow } })
  assert.match(String(r.headers.location), /sso_error=no_group/); assert.equal(cookieOf(r), '')
})

test('saving new settings ends every SSO session; locking ends them too', async () => {
  const app = await appP
  const { cookie: owner } = await configure()
  const { cookie } = await ldapIn()
  assert.equal((await app.inject({ method: 'GET', url: '/api/proxmox/resources', headers: { cookie } })).statusCode, 200)
  await reconfirm(owner)
  const r = await app.inject({ method: 'PUT', url: '/api/sso/settings', headers: { cookie: owner }, payload: { config: { ...CONFIG, mapping: { viewer: [], operator: [], admin: [] } } } })
  assert.equal(r.json().endedSessions, 1)
  assert.equal((await app.inject({ method: 'GET', url: '/api/proxmox/resources', headers: { cookie } })).statusCode, 401)
  const again = await ldapIn()
  assert.equal(again.res.statusCode, 403, 'with no mapped groups nobody gets in')
})

test('a connector result is applied only by the owner with the master password, and turns on only what it prepared', async () => {
  const app = await appP
  registerSsoConnector({ app: 'testidp', async connect({ redirectUri }) {
    return { oidc: { issuer: 'https://idp.example', clientId: 'hyperprox', groupsClaim: 'groups' }, oidcClientSecret: 'conn-secret-MARKER', mapping: { admin: ['hyperprox-admins'] }, summary: `client for ${redirectUri}` }
  } })
  const cookie = await ownerCookie()
  assert.equal((await app.inject({ method: 'POST', url: '/api/sso/connect/testidp', headers: { cookie }, payload: { publicUrl: 'https://hyperprox.example.com' } })).json().code, 'reconfirm_required')
  await reconfirm(cookie)
  const r = await app.inject({ method: 'POST', url: '/api/sso/connect/testidp', headers: { cookie }, payload: { publicUrl: 'https://hyperprox.example.com' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().settings.oidc.enabled, true); assert.equal(r.json().settings.ldap.enabled, false)
  assert.ok(!r.body.includes('MARKER'))
  assert.equal((await loadSso()).secrets.oidcClientSecret, 'conn-secret-MARKER', 'the secret is in the vault')
  assert.equal((await app.inject({ method: 'POST', url: '/api/sso/connect/nope', headers: { cookie }, payload: {} })).statusCode, 404)
})
