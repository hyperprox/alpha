// The Deck on a remote server: pane ids, the two fixed scripts (run for real against a temp folder standing in for
// root's .ssh, including a link into a shared folder), setup and removal with their audit rows and their failure
// paths, the list a palette draws (unreachable servers in words), and the role gate.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeBroker } from './fakes/fake-broker'
import { buildTestApp, resetLock, signIn } from './fakes/app'
import { requestContext } from '../src/lib/auth'
import { setClusterStore, loadClusters, createRemote, updateCluster, ClusterRefusal } from '../src/lib/clusters/registry'
import { MemoryClusterStore } from '../src/lib/clusters/store'
import {
  parseRemoteTerminalId, remoteNodeId, remoteGuestId, guestCommand, installScript, removeScript, deckTag, manualRemoveCommand,
  setupDeckAccess, removeDeckAccess, remoteDeckCluster, deckKey, deckNodes, forgetDeckList, type DeckDeps,
} from '../src/lib/clusters/deck'
import { getCredential, setCredential, deleteCredential } from '../src/lib/credentials'
import { requiredRole, needsReconfirm } from '../src/lib/roles'
import { terminalIdProblem } from '../src/lib/terminal-targets'

const broker = new FakeBroker()
broker.addUser('owner@example.com', 'owner master password', 'owner')
const appP = buildTestApp(broker)
let sid = ''
const asOwner = <T>(fn: () => Promise<T>) => requestContext.run({ sid, email: 'owner@example.com', role: 'owner' }, fn)
let cid = ''
let home = ''
const audits: Array<{ action: string; details: any }> = []
const FP = Array(32).fill('AB').join(':')

before(async () => {
  const app = await appP
  await signIn(app, 'owner@example.com', 'owner master password')
  sid = [...broker.sessions.values()].at(-1)!.sid
  setClusterStore(new MemoryClusterStore()); await loadClusters()
  await asOwner(async () => {
    const c = await createRemote({ name: 'Remote server', address: '100.64.0.9', port: 8006, fingerprint: FP, tokenId: 'hyperprox@pve!main', tokenSecret: '12345678-aaaa-bbbb-cccc-1234567890ab', by: 'owner@example.com' })
    cid = c.id
    await updateCluster(cid, { nodeAddresses: { pve: '100.64.0.9' } })
  })
})
after(async () => { await resetLock(); await (await appP).close() })

/** A node: root's .ssh in a temp folder. The scripts are run by bash, with that folder in place of /root/.ssh. */
function fakeNode(opts: { linked?: boolean; down?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hpx-deck-'))
  const ssh = join(dir, 'ssh'); mkdirSync(ssh)
  const shared = join(dir, 'shared-ak')
  if (opts.linked) { writeFileSync(shared, 'ssh-ed25519 AAAAother someone@else\n'); symlinkSync(shared, join(ssh, 'authorized_keys')) }
  else writeFileSync(join(ssh, 'authorized_keys'), 'ssh-ed25519 AAAAother someone@else\n')
  const ran: Array<{ as: string; script: string }> = []
  let nodeLoginPresent = true
  const deps: DeckDeps = {
    run: async (_c, _n, cred, script) => {
      ran.push({ as: cred.privateKey ? 'key' : cred.password ? 'password' : 'other', script })
      if (opts.down) throw new Error('connect ETIMEDOUT')
      const out = execFileSync('bash', ['-s'], { input: script.replaceAll('/root/.ssh', ssh).replace(/^hostname$/m, 'echo fake-node') }).toString()
      return { code: 0, output: out }
    },
    nodeLogin: async () => nodeLoginPresent ? { username: 'root', port: 22, password: 'saved-pw' } as any : null,
    getKey: (c, n) => deckKey(c, n),
    saveKey: (c, n, k) => setCredential('cluster-ssh', c, `deck-${n}`, JSON.stringify(k), true),
    deleteKey: (c, n) => deleteCredential('cluster-ssh', c, `deck-${n}`),
    audit: async (action, _r, details) => { audits.push({ action, details }) },
  }
  return { ssh, shared, ran, deps, lines: () => readFileSync(join(ssh, 'authorized_keys'), 'utf8').trim().split('\n'), noLogin: () => { nodeLoginPresent = false } }
}

test('pane ids: a node, a container and a VM on a remote server, and nothing else', () => {
  assert.deepEqual(parseRemoteTerminalId(remoteNodeId('c0123456789', 'pve-1')), { cluster: 'c0123456789', kind: 'node', node: 'pve-1' })
  assert.deepEqual(parseRemoteTerminalId(remoteGuestId('c0123456789', 'lxc', 201)), { cluster: 'c0123456789', kind: 'lxc', vmid: 201 })
  assert.deepEqual(parseRemoteTerminalId('rc-c0123456789-qemu-7'), { cluster: 'c0123456789', kind: 'qemu', vmid: 7 })
  for (const bad of ['rc-c0123456789-node-', 'rc-c0123456789-node-a;b', 'rc-c0123456789-lxc-x', 'rc-home-lxc-1', 'rc-c0123456789-lxc-1 ', 'lxc-101', 'node-pve', 'rc-c0123456789-node-../x'])
    assert.equal(parseRemoteTerminalId(bad), null, bad)
  assert.equal(guestCommand('lxc', 201), 'pct enter 201')
  assert.equal(guestCommand('qemu', 7), 'qm terminal 7')
  assert.throws(() => guestCommand('lxc', 0))
  assert.throws(() => guestCommand('lxc', '1; id' as any))
  // The home Terminal's credential routes never take one of these ids.
  assert.ok(terminalIdProblem('rc-c0123456789-node-pve'))
})

test('the scripts take only a valid key and label', () => {
  const tag = deckTag('c0123456789', 'pve')
  assert.match(installScript(tag, 'ssh-ed25519 AAAAC3Nza comment'), /printf '%s\\n' 'ssh-ed25519 AAAAC3Nza hyperprox-deck:c0123456789:pve'/)
  assert.throws(() => installScript(tag, 'ssh-rsa AAAA x'))
  assert.throws(() => installScript(tag, "ssh-ed25519 AAAA'; rm -rf / #"))
  assert.throws(() => installScript('hyperprox-deck:x;id:pve', 'ssh-ed25519 AAAA'))
  assert.throws(() => removeScript("hyperprox-deck:c0123456789:pve'; id"))
  assert.match(manualRemoveCommand(tag), /grep -v ' hyperprox-deck:c0123456789:pve\$'/)
  assert.ok(!/\/etc\/pve|corosync/.test(installScript(tag, 'ssh-ed25519 AAAA')), 'the script guard would refuse it otherwise')
})

test('set up adds exactly one labelled line, proves the key, keeps it in the vault, audits, and is idempotent', async () => {
  audits.length = 0
  const n = fakeNode()
  await asOwner(async () => {
    const r = await setupDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    assert.equal(r.label, `hyperprox-deck:${cid}:pve`)
    const lines = n.lines()
    assert.equal(lines.length, 2, 'the other key is still there')
    assert.equal(lines.filter(l => l.endsWith(` hyperprox-deck:${cid}:pve`)).length, 1)
    assert.match(lines[1], /^ssh-ed25519 [A-Za-z0-9+/=]+ hyperprox-deck:/)
    assert.deepEqual(n.ran.map(x => x.as), ['password', 'key'], 'added with the saved login, then proven with the new key')
    const key = await deckKey(cid, 'pve')
    assert.match(key!.privateKey!, /BEGIN OPENSSH PRIVATE KEY/)
    assert.ok(!lines.join('').includes('PRIVATE'), 'only the public half goes to the server')
    assert.ok((await deckNodes(cid)).has('pve'))
    // Setting up again replaces the line, never adds a second.
    await setupDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    assert.equal(n.lines().filter(l => l.includes('hyperprox-deck:')).length, 1)
    assert.equal(n.lines().length, 2)
    const a = audits.find(x => x.action === 'cluster.deck_access.setup')!
    assert.equal(a.details.by, 'owner@example.com'); assert.equal(a.details.node, 'pve')
    assert.ok(!JSON.stringify(audits).includes('PRIVATE KEY') && !JSON.stringify(audits).includes('saved-pw'))
  })
})

test('remove takes exactly that line out, forgets the key, audits; others stay', async () => {
  audits.length = 0
  const n = fakeNode()
  await asOwner(async () => {
    await setupDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    const r = await removeDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    assert.equal(r.removedOnServer, true)
    assert.deepEqual(n.lines(), ['ssh-ed25519 AAAAother someone@else'])
    assert.equal(await deckKey(cid, 'pve'), null)
    assert.equal(audits.at(-1)!.action, 'cluster.deck_access.remove')
    assert.equal(n.ran.at(-1)!.as, 'key', 'the key takes its own line out')
    await assert.rejects(removeDeckAccess({ cluster: cid, node: 'pve', by: 'x' }, n.deps), /no terminal access/i)
  })
})

test('a link into a shared folder stays a link (the file is rewritten in place)', async () => {
  const n = fakeNode({ linked: true })
  await asOwner(async () => {
    await setupDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    assert.ok(lstatSync(join(n.ssh, 'authorized_keys')).isSymbolicLink())
    assert.equal(readFileSync(n.shared, 'utf8').split('\n').filter(l => l.includes('hyperprox-deck:')).length, 1)
    await removeDeckAccess({ cluster: cid, node: 'pve', by: 'owner@example.com' }, n.deps)
    assert.ok(lstatSync(join(n.ssh, 'authorized_keys')).isSymbolicLink())
    assert.equal(readFileSync(n.shared, 'utf8').trim(), 'ssh-ed25519 AAAAother someone@else')
  })
})

test('failures: no login, a key that will not sign in, and an unreachable server keep nothing (or keep the key)', async () => {
  await asOwner(async () => {
    const a = fakeNode(); a.noLogin()
    await assert.rejects(setupDeckAccess({ cluster: cid, node: 'pve', by: 'x' }, a.deps), /no login for pve/)
    assert.equal(a.ran.length, 0)
    await assert.rejects(setupDeckAccess({ cluster: cid, node: 'pve', by: 'x', login: { username: 'bob', password: 'p' } }, a.deps), /has to be root/)
    await assert.rejects(setupDeckAccess({ cluster: cid, node: 'nope', by: 'x' }, a.deps), /No address/)

    // A key the server will not accept: the line is taken out again, nothing is kept.
    const b = fakeNode()
    const real = b.deps.run
    b.deps.run = async (c, nn, cred, s) => { if (cred.privateKey && !/DECK-COUNT/.test(s)) return { code: 255, output: '' }; return real(c, nn, cred, s) }
    await assert.rejects(setupDeckAccess({ cluster: cid, node: 'pve', by: 'x' }, b.deps), /did not sign in/)
    assert.deepEqual(b.lines(), ['ssh-ed25519 AAAAother someone@else'])
    assert.equal(await deckKey(cid, 'pve'), null)

    // Server down at removal: the key is kept unless the person says forget anyway.
    const c = fakeNode(); await setupDeckAccess({ cluster: cid, node: 'pve', by: 'x' }, c.deps)
    const down = fakeNode({ down: true }); down.deps.getKey = c.deps.getKey
    await assert.rejects(removeDeckAccess({ cluster: cid, node: 'pve', by: 'x' }, down.deps), /kept the key.*Forget anyway/s)
    assert.ok(await deckKey(cid, 'pve'))
    const f = await removeDeckAccess({ cluster: cid, node: 'pve', by: 'x', forgetLocal: true }, down.deps)
    assert.equal(f.removedOnServer, false); assert.match(f.manual!, /grep -v/)
    assert.equal(await deckKey(cid, 'pve'), null)
  })
})

test('the list: nodes and guests under the server, access per node, no templates; down is words, not an error', async () => {
  forgetDeckList()
  const res = [
    { type: 'node', node: 'pve', status: 'online' },
    { type: 'lxc', node: 'pve', vmid: 201, name: 'web', status: 'running' },
    { type: 'qemu', node: 'pve', vmid: 101, name: 'ha', status: 'stopped' },
    { type: 'qemu', node: 'pve', vmid: 9000, name: 'tpl', status: 'stopped', template: 1 },
    { type: 'lxc', node: 'gone', vmid: 5, name: 'orphan', status: 'running' },
  ]
  const ok = await remoteDeckCluster({ id: cid, name: 'Remote server' }, { resources: async () => res, accessNodes: async () => new Set(['pve']) })
  assert.equal(ok.reachable, true)
  assert.deepEqual(ok.hosts.map(h => [h.id, h.type, h.access]), [[`rc-${cid}-node-pve`, 'node', true], [`rc-${cid}-qemu-101`, 'qemu', true], [`rc-${cid}-lxc-201`, 'lxc', true]])
  assert.ok(!JSON.stringify(ok).includes('100.64.0.9'), 'no addresses in the list')
  forgetDeckList()
  const none = await remoteDeckCluster({ id: cid, name: 'Remote server' }, { resources: async () => res, accessNodes: async () => new Set() })
  assert.ok(none.hosts.every(h => h.access === false))
  forgetDeckList()
  const down = await remoteDeckCluster({ id: cid, name: 'Remote server' }, { resources: async () => { throw Object.assign(new Error('connect ECONNREFUSED 100.64.0.9:8006'), { code: 'ECONNREFUSED' }) }, accessNodes: async () => new Set() })
  assert.equal(down.reachable, false)
  assert.ok(down.reason && !/ECONNREFUSED|100\.64/.test(down.reason), down.reason)
  forgetDeckList()
})

test('roles: setting up and removing access are admin and re-confirmed; the list is a read; panes need operator', () => {
  const url = `/api/clusters/${'c0123456789'}/deck/pve`
  for (const m of ['POST', 'DELETE']) { assert.equal(requiredRole(m, url), 'admin'); assert.equal(needsReconfirm(m, url), true) }
  assert.equal(requiredRole('GET', '/api/terminal/remote-clusters'), 'viewer')
  assert.equal(requiredRole('GET', '/ws/terminal/term'), 'operator')
})
