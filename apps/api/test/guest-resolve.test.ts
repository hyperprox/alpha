// Which guest runs a plug-in's service: a pick wins, loopback is HyperProx's own guest, a fixed or a reported address
// (DHCP, a VM's agent) finds it, a name resolves, two guests with one address are never guessed between.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveGuest, guestChoices, validatePick, isLoopback, type ClusterAccess, type ResolveDeps } from '../src/lib/guest-resolve'
import type { ClusterGuest } from '../src/lib/pve/guests'

const g = (vmid: number, name: string, over: Partial<ClusterGuest> = {}): ClusterGuest => ({ type: 'lxc', vmid, node: 'n1', name, running: true, tags: [], template: false, raw: {}, ...over })

function cluster(id: string, guests: ClusterGuest[], cfg: Record<number, Record<string, unknown>> = {}, live: Record<number, unknown> = {}): ClusterAccess {
  return { id, guests: async () => guests, config: async x => cfg[x.vmid] ?? {}, live: async x => live[x.vmid] ?? null }
}
const deps = (clusters: ClusterAccess[], over: Partial<ResolveDeps> = {}): ResolveDeps => ({
  clusters: () => clusters, dns: async () => null, picked: async () => null, self: async () => 751, ...over,
})
const lxcLive = (ip: string) => [{ name: 'eth0', inet: `${ip}/24` }]
const agentLive = (ip: string) => ({ result: [{ name: 'eth0', 'ip-addresses': [{ 'ip-address-type': 'ipv4', 'ip-address': ip }] }] })

test('a fixed address in the config finds the guest', async () => {
  const c = cluster('home', [g(100, 'a'), g(101, 'b')], { 101: { net0: 'name=eth0,bridge=vmbr0,ip=192.0.2.31/24' } })
  const r = await resolveGuest('http://192.0.2.31:11434', 'ollama', deps([c]))
  assert.deepEqual([r.guest?.vmid, r.how, r.cluster], [101, 'config', null])
})

test('a DHCP container is found by the address it reports; a VM through its guest agent', async () => {
  const c = cluster('home', [g(100, 'dhcp'), g(200, 'vm', { type: 'qemu' })], { 100: { net0: 'name=eth0,ip=dhcp' }, 200: { net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0' } }, { 100: lxcLive('192.0.2.50'), 200: agentLive('192.0.2.60') })
  assert.deepEqual([(await resolveGuest('http://192.0.2.50:1', 'x', deps([c]))).guest?.vmid, (await resolveGuest('http://192.0.2.50:1', 'x', deps([c]))).how], [100, 'live'])
  assert.equal((await resolveGuest('http://192.0.2.60:1', 'x', deps([c]))).guest?.vmid, 200)
})

test('Docker in a container is the container: the published port sits on the container\'s own address', async () => {
  const c = cluster('home', [g(310, 'docker-host')], { 310: { net0: 'name=eth0,ip=192.0.2.80/24' } })
  assert.equal((await resolveGuest('http://192.0.2.80:11434', 'ollama', deps([c]))).guest?.name, 'docker-host')
})

test('loopback is the guest HyperProx runs in', async () => {
  const c = cluster('home', [g(751, 'hyperprox'), g(100, 'a')])
  for (const u of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434']) {
    const r = await resolveGuest(u, 'ollama', deps([c]))
    assert.deepEqual([r.guest?.vmid, r.how], [751, 'self'], u)
  }
  assert.equal(isLoopback('localhost'), true); assert.equal(isLoopback('192.0.2.1'), false)
  const none = await resolveGuest('http://127.0.0.1:1', 'ollama', deps([c], { self: async () => null }))
  assert.equal(none.guest, null); assert.match(none.why!, /could not tell which guest/)
})

test('a host name resolves through DNS, then by a guest of that name', async () => {
  const c = cluster('home', [g(100, 'a'), g(101, 'llm')], { 100: { net0: 'ip=192.0.2.70/24' } })
  assert.equal((await resolveGuest('http://ai.example.test:1', 'x', deps([c], { dns: async () => '192.0.2.70' }))).guest?.vmid, 100)
  const byName = await resolveGuest('http://llm.example.test:1', 'x', deps([c]))
  assert.deepEqual([byName.guest?.vmid, byName.how], [101, 'name'])
})

test('two guests with one address are never guessed between; the choices still list both', async () => {
  const c = cluster('home', [g(100, 'a'), g(101, 'b')], { 100: { net0: 'ip=192.0.2.9/24' }, 101: { net0: 'ip=192.0.2.9/24' } })
  const r = await resolveGuest('http://192.0.2.9:1', 'x', deps([c]))
  assert.equal(r.guest, null); assert.match(r.why!, /will not guess/)
  assert.deepEqual((await guestChoices(deps([c]))).map(x => x.vmid), [100, 101])
})

test('a pick wins over the address, and is ignored once its guest is gone', async () => {
  const c = cluster('home', [g(100, 'a'), g(101, 'b')], { 100: { net0: 'ip=192.0.2.9/24' } })
  const picked = await resolveGuest('http://192.0.2.9:1', 'x', deps([c], { picked: async () => ({ vmid: 101, cluster: null }) }))
  assert.deepEqual([picked.guest?.vmid, picked.how], [101, 'picked'])
  const gone = await resolveGuest('http://192.0.2.9:1', 'x', deps([c], { picked: async () => ({ vmid: 999, cluster: null }) }))
  assert.deepEqual([gone.guest?.vmid, gone.how], [100, 'config'])
})

test('a remote cluster is searched when the home cluster has no such guest, and says which', async () => {
  const home = cluster('home', [g(100, 'a')], { 100: { net0: 'ip=192.0.2.1/24' } })
  const far = cluster('branch', [g(500, 'far')], { 500: { net0: 'ip=198.51.100.7/24' } })
  const r = await resolveGuest('http://198.51.100.7:1', 'x', deps([home, far]))
  assert.deepEqual([r.guest?.vmid, r.cluster], [500, 'branch'])
  const choices = await guestChoices(deps([home, far]))
  assert.deepEqual(choices.map(c => [c.vmid, c.cluster]), [[100, null], [500, 'branch']])
})

test('a pick is checked against the cluster before it is remembered', async () => {
  const c = cluster('home', [g(100, 'a'), g(110, 'tpl', { template: true })])
  assert.deepEqual(await validatePick(100, null, deps([c])), { vmid: 100, cluster: null, name: 'a' })
  assert.equal(await validatePick(110, null, deps([c])), null, 'a template is not a machine')
  assert.equal(await validatePick(999, null, deps([c])), null)
  assert.equal(await validatePick('100; rm', null, deps([c])), null)
})
