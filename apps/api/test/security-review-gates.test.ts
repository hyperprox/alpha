// Security review 2026-11: raw guest creation and snapshot discard/rollback are confirmed on the page (never an API
// token's), the assistant's plan runner is closed to tokens, and the raw create form's fields are checked for shape.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken, tokenForbidden } from '../src/lib/api-tokens'
import { needsConfirm, needsPassword } from '../src/lib/roles'
import { describeAction } from '../src/lib/confirm-text'
import { guestCreateProblem } from '../src/lib/guest-create-guard'
import { FakeBroker } from './fakes/fake-broker'
import { signIn } from './fakes/app'

const broker = new FakeBroker()
broker.addUser('admin@example.com', 'admin master password', 'admin')
const tokens = new MemoryApiTokenStore()
let app: FastifyInstance
const hits: string[] = []

before(async () => {
  setBroker(broker)
  setApiTokenStore(tokens)
  setAuditSink({ async write() {} })
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
  app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: '/api/auth' })
  const ran = (what: string) => async () => { hits.push(what); return { ok: true } }
  await app.register(async f => {
    f.post('/lxc', ran('create-lxc'))
    f.post('/vm', ran('create-vm'))
  }, { prefix: '/api/proxmox' })
  await app.register(async f => {
    f.post('/vms/:node/:vmid/:type/snapshots/:snapname/rollback', ran('rollback'))
    f.delete('/vms/:node/:vmid/:type/snapshots/:snapname', ran('discard'))
    f.post('/vms/:node/:vmid/:type/snapshots', ran('snapshot'))
  }, { prefix: '/api/infra' })
  await app.register(async f => { f.post('/wizard/execute', ran('wizard-execute')) }, { prefix: '/api/ai' })
  await app.ready()
})
after(async () => { setApiTokenStore(null); setAuditSink(null); if (isUnlocked()) await lock('manual'); await app.close() })

const SNAP = '/api/infra/vms/n1/101/lxc/snapshots/before-upgrade'

test('rules: creating a guest from the raw form and discarding or rewinding a snapshot are confirmed on the page', () => {
  for (const [m, p] of [['POST', '/api/proxmox/lxc'], ['POST', '/api/proxmox/vm'], ['DELETE', SNAP], ['POST', `${SNAP}/rollback`]] as const) {
    assert.equal(needsConfirm(m, p), true, `${m} ${p}`)
    assert.equal(needsPassword(m, p), false, `${m} ${p} needs no master password`)
  }
  // Taking a snapshot loses nothing and stays as it was.
  assert.equal(needsConfirm('POST', '/api/infra/vms/n1/101/lxc/snapshots'), false)
  assert.equal(needsConfirm('GET', SNAP), false)
  // A trailing slash is the same route.
  assert.equal(needsConfirm('POST', '/api/proxmox/lxc/'), true)
})

test('tokens: the assistant plan runner is closed to them, a read of it is not a route', () => {
  assert.equal(tokenForbidden('POST', '/api/ai/wizard/execute'), true)
  assert.equal(tokenForbidden('POST', '/api/ai/wizard/plan'), false, 'planning only prepares')
})

test('the gate: a token is refused on every one of them, nothing runs; a signed-in admin is asked to confirm first', async () => {
  const { cookie } = await signIn(app, 'admin@example.com', 'admin master password')
  const made = await createApiToken({ name: 'review-walk', role: 'admin' }, 'test', tokens)
  const bearer = { authorization: `Bearer ${made.token}` }
  const calls: Array<[string, string]> = [['POST', '/api/proxmox/lxc'], ['POST', '/api/proxmox/vm'], ['DELETE', SNAP], ['POST', `${SNAP}/rollback`], ['POST', '/api/ai/wizard/execute']]
  hits.length = 0
  for (const [method, url] of calls) {
    const t = await app.inject({ method, url, headers: bearer, payload: method === 'DELETE' ? undefined : {} })
    assert.equal(t.statusCode, 403, `${method} ${url}`)
    assert.equal(t.json().code, 'token_forbidden', `${method} ${url}`)
    const p = await app.inject({ method, url, headers: { cookie }, payload: method === 'DELETE' ? undefined : {} })
    if (url === '/api/ai/wizard/execute') { assert.equal(p.statusCode, 200, 'a person is not asked here: the assistant\'s card is their confirmation'); continue }
    assert.equal(p.statusCode, 403, `${method} ${url}`)
    assert.equal(p.json().code, 'confirm_required', `${method} ${url}`)
  }
  assert.deepEqual(hits, ['wizard-execute'], 'nothing ran for a token, and nothing ran for an unconfirmed person')
})

test('wording: the confirmation says what will happen', () => {
  assert.match(describeAction('POST', '/api/proxmox/lxc', '/api/proxmox/lxc', {}, { node: 'n1', params: { hostname: 'web', vmid: 120 } }), /^Create a container "web" on n1 with ID 120\?/)
  assert.match(describeAction('POST', '/api/proxmox/vm', '/api/proxmox/vm', {}, { node: 'n2', params: { name: 'win', vmid: 130 } }), /^Create a virtual machine "win" on n2/)
  assert.match(describeAction('DELETE', SNAP, SNAP, {}, undefined), /^Delete the snapshot "before-upgrade" of container 101 on n1\? You can no longer roll back/)
  assert.match(describeAction('POST', `${SNAP}/rollback`, `${SNAP}/rollback`, {}, undefined), /^Roll container 101 on n1 back to "before-upgrade"\? Everything since that snapshot is lost/)
})

// ── The raw create form's fields ───────────────────────────────────────────────────────────────

const lxc = (over: Record<string, unknown> = {}) => ({
  vmid: 150, hostname: 'web-1', ostemplate: 'QNAP:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst', storage: 'titan-nvme', rootfs_size: 8,
  memory: 1024, swap: 512, cores: 2, net0: 'name=eth0,bridge=vmbr0,ip=192.0.2.50/24,gw=192.0.2.1', unprivileged: true, start: false, ...over,
})
const vm = (over: Record<string, unknown> = {}) => ({ vmid: 151, name: 'vm-1', memory: 2048, cores: 2, storage: 'titan-nvme', disk_size: 32, iso: 'QNAP:iso/debian-13.iso', net0: 'virtio,bridge=vmbr0', ...over })

test('create form: an ordinary request passes', () => {
  assert.equal(guestCreateProblem('lxc', 'titan1', lxc()), null)
  assert.equal(guestCreateProblem('lxc', 'titan1', lxc({ features: 'nesting=1,keyctl=1', ssh_public_keys: 'ssh-ed25519 AAAAC3Nza example\n', password: 'anything at all' })), null)
  assert.equal(guestCreateProblem('vm', 'titan1', vm()), null)
  assert.equal(guestCreateProblem('vm', 'titan1', vm({ iso: undefined })), null)
})

test('create form: a path, a second option or a stray character in a field that is put in a Proxmox property string is refused', () => {
  const bad: Array<[string, 'lxc' | 'vm', unknown, unknown]> = [
    ['storage is a host folder', 'lxc', 'titan1', lxc({ storage: '/' })],
    ['storage carries a second option', 'lxc', 'titan1', lxc({ storage: 'local-lvm,mp=/mnt' })],
    ['template is a path', 'lxc', 'titan1', lxc({ ostemplate: '/var/lib/vz/template/cache/x.tar.zst' })],
    ['template climbs out', 'lxc', 'titan1', lxc({ ostemplate: 'QNAP:vztmpl/../../etc/passwd' })],
    ['features carry a space', 'lxc', 'titan1', lxc({ features: 'nesting=1 mount=nfs' })],
    ['net0 carries a quote', 'lxc', 'titan1', lxc({ net0: "name=eth0';" })],
    ['hostname with a slash', 'lxc', 'titan1', lxc({ hostname: 'a/b' })],
    ['node name', 'lxc', 'titan1/../x', lxc()],
    ['node missing', 'lxc', undefined, lxc()],
    ['no settings', 'lxc', 'titan1', undefined],
    ['id too low', 'lxc', 'titan1', lxc({ vmid: 5 })],
    ['id not a number', 'lxc', 'titan1', lxc({ vmid: 'abc' })],
    ['disk not a number', 'lxc', 'titan1', lxc({ rootfs_size: 'big' })],
    ['keys with a control character', 'lxc', 'titan1', lxc({ ssh_public_keys: 'ssh-rsa A\u0000B' })],
    ['iso is a path', 'vm', 'titan1', vm({ iso: '/root/x.iso' })],
    ['iso carries a second option', 'vm', 'titan1', vm({ iso: 'QNAP:iso/x.iso,media=disk' })],
    ['vm storage with a comma', 'vm', 'titan1', vm({ storage: 'a,b' })],
    ['vm name', 'vm', 'titan1', vm({ name: 'bad name' })],
  ]
  for (const [why, kind, node, params] of bad) assert.ok(guestCreateProblem(kind, node, params), `refused: ${why}`)
})
