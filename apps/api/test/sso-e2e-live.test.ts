// Opt-in end-to-end check against a REAL LLDAP (a throwaway test guest). Skipped unless SSO_E2E_LLDAP_URL is set:
//   SSO_E2E_LLDAP_URL=http://host:17170 SSO_E2E_LLDAP_PASS=... SSO_E2E_USER_PASS=... SSO_E2E_PHASE=1|2 node --import tsx --test test/sso-e2e-live.test.ts
// Phase 1 makes the groups and two people; set their passwords with LLDAP's own tool; phase 2 signs them in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lldapIo, installLldapConnector, LldapService } from '../src/lib/lldap'
import { ssoConnector, applyConnectorResult, DEFAULT_CONFIG, SsoService, configProblem, type LoadedSso } from '../src/lib/sso'
import { productionLdap } from '../src/lib/sso/ldap'

const URL_ = process.env.SSO_E2E_LLDAP_URL, ADMIN_PASS = process.env.SSO_E2E_LLDAP_PASS ?? '', USER_PASS = process.env.SSO_E2E_USER_PASS ?? ''
const PHASE = process.env.SSO_E2E_PHASE ?? '1'
const skip = !URL_
const settings = () => ({ url: URL_!, username: 'admin', password: ADMIN_PASS, base_dn: 'dc=example,dc=com', ldap_url: `ldap://${new URL(URL_ ?? 'http://x').hostname}:3890` })
const svc = () => new LldapService({ io: async () => lldapIo(settings()), admin: async () => ({ user: 'admin', weakPassword: false }), signInConnected: async () => false, audit: async () => {} })

test('LLDAP plug-in: the HyperProx groups, two people, one in the admin group', { skip, timeout: 60_000 }, async () => {
  if (PHASE !== '1') return
  const s = svc()
  await s.run({ action: 'create-sso-groups' }, 'e2e')
  for (const [id, mail] of [['alice', 'alice@example.com'], ['bob', 'bob@example.com']] as const) {
    try { await s.run({ action: 'add-user', username: id, email: mail, displayName: id }, 'e2e') } catch (e: any) { if (!/exist|already|unique/i.test(String(e?.message))) throw e }
  }
  await s.run({ action: 'add-to-group', userId: 'alice', group: 'hyperprox-admins' }, 'e2e')
  const o = await s.overview()
  assert.ok(o.users.some(u => u.id === 'alice' && u.groups.includes('hyperprox-admins')))
  assert.ok(o.groups.some(g => g.name === 'hyperprox-viewers'))
  assert.ok(!JSON.stringify(o).includes(ADMIN_PASS), 'the overview holds no password')
})

test('LDAP sign-in against real LLDAP through the connector result and the real directory code', { skip, timeout: 90_000 }, async () => {
  if (PHASE !== '2') return
  installLldapConnector(() => svc(), async () => settings())
  const conn = ssoConnector('lldap')!
  // Plain ldap:// is refused until the owner says so.
  await assert.rejects(conn.connect({ publicUrl: 'https://hyperprox.example.com', redirectUri: 'x', body: { useAdmin: true }, actor: 'e2e' }), /unencrypted|tls/i)
  const r = await conn.connect({ publicUrl: 'https://hyperprox.example.com', redirectUri: 'x', body: { useAdmin: true, insecure: true }, actor: 'e2e' })
  const config = applyConnectorResult({ ...DEFAULT_CONFIG, publicUrl: 'https://hyperprox.example.com' }, r)
  assert.equal(configProblem(config), null)
  assert.equal(config.ldap.enabled, true); assert.equal(config.oidc.enabled, false)
  const loaded: LoadedSso = { config, secrets: { oidcClientSecret: '', ldapBindPassword: r.ldapBindPassword ?? '' } }
  const sso = new SsoService({ load: async () => loaded, unlocked: () => true, oidc: async () => { throw new Error('no oidc here') }, ldap: productionLdap, now: Date.now })
  const alice = await sso.ldapSignIn('alice', USER_PASS)
  assert.equal(alice.role, 'admin'); assert.equal(alice.email, 'alice@example.com'); assert.ok(alice.sid.startsWith('sso:'))
  await assert.rejects(sso.ldapSignIn('alice', USER_PASS + 'x'), (e: any) => e.code === 'bad_credentials')
  await assert.rejects(sso.ldapSignIn('bob', USER_PASS), (e: any) => e.code === 'no_group')
  await assert.rejects(sso.ldapSignIn('nobody', USER_PASS), (e: any) => e.code === 'bad_credentials')
  await assert.rejects(sso.ldapSignIn('*', USER_PASS), (e: any) => e.code === 'bad_credentials', 'a wildcard name finds nobody')
  await assert.rejects(sso.ldapSignIn('alice)(uid=*', USER_PASS), (e: any) => e.code === 'bad_credentials', 'filter injection finds nobody')
  await assert.rejects(sso.ldapSignIn('alice', ''), (e: any) => e.code === 'bad_credentials', 'an empty password never reaches the directory')
  // The same settings with plain LDAP not allowed are refused before any connection.
  const strict: LoadedSso = { ...loaded, config: { ...config, ldap: { ...config.ldap, insecure: false } } }
  await assert.rejects(new SsoService({ load: async () => strict, unlocked: () => true, oidc: async () => { throw new Error('x') }, ldap: productionLdap, now: Date.now }).ldapSignIn('alice', USER_PASS), (e: any) => e.code === 'tls_required')
})
