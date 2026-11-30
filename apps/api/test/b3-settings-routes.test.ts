// Settings batch: add your own secret, the address notifications link to, and the idle-lock length, through the real gate.
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { FakeBroker } from './fakes/fake-broker'
import { resetLock, signIn } from './fakes/app'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { secretsRoutes } from '../src/routes/secrets'
import { vaultSettingsRoutes } from '../src/routes/vault-settings'
import { auditRoutes } from '../src/routes/audit'
import { setBroker } from '../src/lib/vault/broker'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryWizardStore } from '../src/lib/catalogue-store'
import { idleLockMinutes, setSavedIdleLockMinutes } from '../src/lib/vault/config'
import { loadIdleLock, parseIdleMinutes, saveIdleLock } from '../src/lib/vault/idle-setting'
import { normalisePublicUrl, savePublicUrl, loadSavedPublicUrl, savedPublicUrl, resetSavedPublicUrl } from '../src/lib/notify/public-url'
import { setApiTokenStore, MemoryApiTokenStore } from '../src/lib/api-tokens'

const OWNER = 'owner@example.com', OWNER_PW = 'correct horse battery staple'
const ADMIN = 'admin@example.com', ADMIN_PW = 'admin master password'

const broker = new FakeBroker()
broker.addUser(OWNER, OWNER_PW, 'owner')
broker.addUser(ADMIN, ADMIN_PW, 'admin')
const audits: Array<{ action: string; resource: string; details?: Record<string, unknown> }> = []

async function build(): Promise<FastifyInstance> {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  const app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(secretsRoutes, { prefix: '/api/secrets' })
  await app.register(vaultSettingsRoutes, { prefix: '/api/settings/vault' })
  await app.ready()
  return app
}
const appP = build()
let auditFails = false
beforeEach(async () => {
  await resetLock()
  audits.length = 0
  auditFails = false
  setApiTokenStore(new MemoryApiTokenStore())
  setSavedIdleLockMinutes(undefined)
  setAuditSink({ async write(r) { if (auditFails) throw new Error('db down'); audits.push(r) } })
})
after(async () => { await resetLock(); setApiTokenStore(null); setAuditSink(null); setSavedIdleLockMinutes(undefined); await (await appP).close() })

async function cookieFor(email: string, pw: string) {
  const r = await signIn(await appP, email, pw)
  assert.equal(r.res.statusCode, 200, r.res.body)
  return r.cookie
}

test('adding a secret stores what was typed, audits the name and length (never the value), and returns no value', async () => {
  const app = await appP
  const cookie = await cookieFor(ADMIN, ADMIN_PW)
  const r = await app.inject({ method: 'POST', url: '/api/secrets/add', headers: { cookie }, payload: { name: 'my-api-key', purpose: 'Backups', value: 'S3cr3t-value-xyz' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(!r.body.includes('S3cr3t-value-xyz'))
  const row = audits.find(a => a.action === 'secret.add')
  assert.ok(row)
  assert.equal(row!.details?.valueLength, 16)
  assert.ok(!JSON.stringify(row).includes('S3cr3t-value-xyz'))
  const again = await app.inject({ method: 'POST', url: '/api/secrets/add', headers: { cookie }, payload: { name: 'my-api-key', purpose: 'x', value: 'y' } })
  assert.equal(again.statusCode, 409)
})

test('adding a secret needs all three fields, refuses reserved names, and is not saved when the audit row cannot be written', async () => {
  const app = await appP
  const cookie = await cookieFor(ADMIN, ADMIN_PW)
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/secrets/add', headers: { cookie }, payload })
  assert.equal((await post({ name: 'a', purpose: 'b' })).statusCode, 400)
  assert.equal((await post({ name: 'hyperprox:x', purpose: 'b', value: 'v' })).statusCode, 400)
  auditFails = true
  const r = await post({ name: 'unaudited', purpose: 'b', value: 'v' })
  assert.equal(r.statusCode, 503)
  assert.equal(broker.items.has('unaudited'), false)
})

test('the saved HyperProx address: only http(s) origins, saved and cleared, read back', async () => {
  assert.equal(normalisePublicUrl('https://hp.example.com/path/?q=1'), 'https://hp.example.com')
  assert.equal(normalisePublicUrl('javascript:alert(1)'), null)
  assert.equal(normalisePublicUrl('https://user:pw@hp.example.com'), null)
  assert.equal(normalisePublicUrl('hp.example.com'), null)
  const store = new MemoryWizardStore()
  resetSavedPublicUrl()
  assert.equal(await savePublicUrl('https://hp.example.com:8443/', 'sam@example.com', store), 'https://hp.example.com:8443')
  resetSavedPublicUrl()
  assert.equal(await loadSavedPublicUrl(store), 'https://hp.example.com:8443')
  await assert.rejects(savePublicUrl('ftp://x', 'a', store))
  assert.equal(await savePublicUrl('', 'a', store), undefined)
  assert.equal(savedPublicUrl(), undefined)
})

test('the idle-lock length: whole minutes from 5 to 240, saved over the environment, loaded at start-up', async () => {
  assert.equal(parseIdleMinutes(4), null)
  assert.equal(parseIdleMinutes(241), null)
  assert.equal(parseIdleMinutes(1.5), null)
  assert.equal(parseIdleMinutes('45'), 45)
  const store = new MemoryWizardStore()
  assert.equal(idleLockMinutes().source === 'saved', false)
  await saveIdleLock(45, 'sam@example.com', store)
  assert.deepEqual([idleLockMinutes().minutes, idleLockMinutes().source], [45, 'saved'])
  setSavedIdleLockMinutes(undefined)
  assert.equal(await loadIdleLock(store), 45)
})

test('only the owner changes the idle lock; it is audited; an admin may read it', async () => {
  const app = await appP
  const admin = await cookieFor(ADMIN, ADMIN_PW)
  const g = await app.inject({ method: 'GET', url: '/api/settings/vault/idle-lock', headers: { cookie: admin } })
  assert.equal(g.statusCode, 200)
  assert.equal(g.json().data.min, 5)
  const denied = await app.inject({ method: 'PUT', url: '/api/settings/vault/idle-lock', headers: { cookie: admin }, payload: { minutes: 10 } })
  assert.equal(denied.statusCode, 403)
  await resetLock()
  const owner = await cookieFor(OWNER, OWNER_PW)
  // Saving settings is confirmed on the page first: the first answer carries the token, the second sends it back.
  const put = async (minutes: number) => {
    const first = await app.inject({ method: 'PUT', url: '/api/settings/vault/idle-lock', headers: { cookie: owner }, payload: { minutes } })
    assert.equal(first.json().code, 'confirm_required', first.body)
    return app.inject({ method: 'PUT', url: '/api/settings/vault/idle-lock', headers: { cookie: owner, 'x-hyperprox-confirm': first.json().confirm.token }, payload: { minutes } })
  }
  assert.equal((await put(1)).statusCode, 400)
  const ok = await put(20)
  assert.equal(ok.statusCode, 200, ok.body)
  assert.equal(idleLockMinutes().minutes, 20)
  assert.equal(audits.find(a => a.action === 'vault.idle-lock')?.details?.minutes, 20)
})
