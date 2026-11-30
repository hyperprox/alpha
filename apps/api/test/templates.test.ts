import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  ctTiles, searchTiles, parseVolid, guestsUsing, linkedClonesOf, validateUrlDownload, progressOf, checksumFromSums, rewriteVmNet,
  ctNet0, isPublicKey, forbiddenHost,
} from '../src/lib/templates/model'
import { generateSshKey, generatePassword } from '../src/lib/templates/keys'
import * as wiz from '../src/lib/templates/wizard'
import * as svc from '../src/lib/templates/service'
import { requiredRole, needsConfirm, needsPassword } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'
import { describeAction } from '../src/lib/confirm-text'

const APL = [
  { template: 'alpine-3.24-default_20261105_amd64.tar.xz', os: 'alpine', version: '3.24-default', section: 'system', type: 'lxc', architecture: 'amd64', headline: 'LXC default image for alpine' },
  { template: 'alpine-3.24-default_20261105_arm64.tar.xz', os: 'alpine', version: '3.24-default', section: 'system', type: 'lxc', architecture: 'arm64' },
  { template: 'debian-13-standard_13.1-2_amd64.tar.zst', os: 'debian-13', version: '13.1-2', section: 'system', type: 'lxc', architecture: 'amd64' },
  { template: 'debian-12-turnkey-wordpress_18.0-1_amd64.tar.gz', package: 'turnkey-wordpress', os: 'debian-12', version: '18.0-1', section: 'turnkeylinux', type: 'lxc', architecture: 'amd64', headline: 'TurnKey WordPress' },
  { template: 'bad name.tar.gz', os: 'x' },
]

test('tiles: one architecture, categories, search', () => {
  const t = ctTiles(APL as any, 'amd64')
  assert.equal(t.length, 3)
  assert.ok(t.every(x => x.arch === 'amd64'))
  assert.equal(t.find(x => x.template.startsWith('alpine'))!.category, 'alpine')
  assert.equal(t.find(x => x.template.includes('wordpress'))!.category, 'web')
  assert.equal(t.find(x => x.template.includes('wordpress'))!.name, 'WordPress')
  assert.equal(searchTiles(t, 'wordpress').length, 1)
  assert.equal(searchTiles(t, 'debian 13').length, 1)
})

test('volid parsing and usage', () => {
  assert.deepEqual(parseVolid('nas:iso/a.iso'), { storage: 'nas', content: 'iso', file: 'a.iso' })
  assert.equal(parseVolid('nas:iso/../a.iso'), null)
  assert.equal(parseVolid('x'), null)
  const guests = [{ vmid: 101, name: 'a', type: 'qemu', config: { ide2: 'nas:iso/a.iso,media=cdrom' } }, { vmid: 102, type: 'qemu', config: { ide2: 'none,media=cdrom' } }]
  assert.deepEqual(guestsUsing('nas:iso/a.iso', 'iso', guests), { usedBy: ['VM 101 (a)'], usageKnown: true })
  assert.equal(guestsUsing('nas:iso/a.iso', 'iso', [...guests, { vmid: 103, type: 'qemu', config: null }]).usageKnown, false)
  assert.equal(guestsUsing('nas:vztmpl/x.tar.xz', 'vztmpl', guests).usageKnown, false)
  const g2 = [{ vmid: 200, type: 'qemu', config: { scsi0: 'ceph:base-200-disk-0,size=8G' } }, { vmid: 201, type: 'qemu', config: { scsi0: 'ceph:base-200-disk-0/vm-201-disk-0,size=8G' } }, { vmid: 202, type: 'qemu', config: { scsi0: 'ceph:vm-202-disk-0' } }]
  assert.deepEqual(linkedClonesOf(200, g2), [201])
})

test('url download: checksum, host and file rules', () => {
  const sha = 'a'.repeat(64)
  assert.ok(validateUrlDownload('iso', { url: 'https://example.org/x/debian.iso', checksum: sha }).value)
  const v = validateUrlDownload('iso', { url: 'https://example.org/x/debian.iso', checksum: sha.toUpperCase() })
  assert.equal(v.value?.algorithm, 'sha256')
  assert.match(validateUrlDownload('iso', { url: 'https://example.org/x/debian.iso' }).errors.join(), /checksum/)
  assert.ok(validateUrlDownload('iso', { url: 'https://example.org/x/debian.iso', noChecksum: true }).value)
  assert.match(validateUrlDownload('iso', { url: 'http://example.org/x/debian.iso', noChecksum: true }).errors.join(), /http/)
  assert.ok(validateUrlDownload('iso', { url: 'http://example.org/x/debian.iso', checksum: sha }).value)
  assert.match(validateUrlDownload('iso', { url: 'https://user:pw@example.org/a.iso', checksum: sha }).errors.join(), /user name/)
  assert.match(validateUrlDownload('iso', { url: 'https://169.254.169.254/a.iso', checksum: sha }).errors.join(), /node itself/)
  assert.match(validateUrlDownload('iso', { url: 'file:///etc/passwd', checksum: sha }).errors.join(), /http/)
  assert.match(validateUrlDownload('iso', { url: 'https://example.org/a.exe', checksum: sha }).errors.join(), /file name/)
  assert.match(validateUrlDownload('iso', { url: 'https://example.org/a.iso', checksum: 'abc' }).errors.join(), /hexadecimal/)
  assert.match(validateUrlDownload('iso', { url: 'https://example.org/a.iso', checksum: 'a'.repeat(32), algorithm: 'md5' }).errors.join(), /sha256/)
  assert.ok(validateUrlDownload('vztmpl', { url: 'https://example.org/a.tar.zst', checksum: sha }).value)
  assert.equal(forbiddenHost('10.0.0.5'), false)
  assert.equal(forbiddenHost('localhost'), true)
})

test('progress, sums, network strings', () => {
  assert.equal(progressOf(['starting', '  12% 1M', ' 45%  3M 2s']), 45)
  assert.equal(progressOf(['nothing']), null)
  const sums = `${'b'.repeat(64)}  other.img\n${'c'.repeat(64)} *noble.img\n`
  assert.equal(checksumFromSums(sums, 'noble.img', 'sha256'), 'c'.repeat(64))
  assert.equal(checksumFromSums(sums, 'missing.img', 'sha256'), null)
  assert.equal(checksumFromSums(sums, 'noble.img', 'sha512'), null)
  assert.equal(rewriteVmNet('virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0,firewall=1', { bridge: 'vmbr1', vlan: 5 }), 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr1,tag=5')
  assert.equal(rewriteVmNet(undefined, { bridge: 'vmbr0' }), 'virtio,bridge=vmbr0')
  assert.equal(ctNet0({ bridge: 'vmbr0', ip: '192.0.2.5/24', gateway: '192.0.2.1' }), 'name=eth0,bridge=vmbr0,ip=192.0.2.5/24,gw=192.0.2.1,firewall=1')
  assert.equal(ctNet0({ bridge: 'vmbr0', ip: 'dhcp', gateway: '192.0.2.1' }), 'name=eth0,bridge=vmbr0,ip=dhcp,firewall=1')
  assert.equal(isPublicKey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabcdefghijklmnopqrstuvwxyz0123456789 me'), true)
  assert.equal(isPublicKey('ssh-ed25519 short'), false)
})

test('generated keys are real OpenSSH keys', () => {
  const k = generateSshKey('hyperprox-test')
  assert.ok(isPublicKey(k.publicKey))
  assert.equal(generatePassword().length, 24)
  const dir = mkdtempSync(path.join(tmpdir(), 'tplkey-'))
  const f = path.join(dir, 'k'); writeFileSync(f, k.privateKey); chmodSync(f, 0o600)
  let out = ''
  try { out = execFileSync('ssh-keygen', ['-y', '-f', f], { encoding: 'utf8' }).trim() } catch (e: any) { if (e.code === 'ENOENT') return; throw e }
  assert.equal(out.split(' ').slice(0, 2).join(' '), k.publicKey.split(' ').slice(0, 2).join(' '))
})

test('roles: admin only, confirmed, never a token', () => {
  for (const [m, p] of [['GET', '/api/templates/ct'], ['POST', '/api/templates/create/plan']] as const) assert.equal(requiredRole(m, p), 'admin')
  for (const p of ['/api/templates/ct/download', '/api/templates/download', '/api/templates/volumes/delete', '/api/templates/vm/convert', '/api/templates/create/apply', '/api/templates/cloud/apply']) {
    assert.equal(needsConfirm('POST', p), true, p); assert.equal(needsPassword('POST', p), false); assert.equal(tokenForbidden('POST', p), true)
  }
  assert.equal(needsConfirm('POST', '/api/templates/create/plan'), false)
  assert.equal(tokenForbidden('GET', '/api/templates/ct'), false)
  assert.match(describeAction('POST', '/api/templates/vm/convert', '/api/templates/vm/convert', {}, { vmid: 120 }), /one way/)
  assert.match(describeAction('POST', '/api/templates/download', '/api/templates/download', {}, { storage: 'nas', filename: 'a.iso' }), /NOT checked/)
})

// ── the wizard, against a fake cluster ───────────────────────────────────────

function fakeCluster(over: { vaultOpen?: boolean; usedIds?: number[] } = {}) {
  const calls: Array<{ path: string; method: string; body?: string }> = []
  const saved: Record<string, Record<string, string>> = {}
  const audits: string[] = []
  const state = { ha: [] as any[], jobs: [{ id: 'backup-1', vmid: '100,101', schedule: 'daily' }, { id: 'all-1', all: 1 }], busy: [] as number[] }
  const ends: string[] = []
  const view: any = {
    nodes: [{ node: 'n1', online: true, cores: 4, memTotalMb: 8000, memUsedMb: 1000, bridges: [{ iface: 'vmbr0', cidr: '192.0.2.2/24', prefix: 24, gateway: '192.0.2.1' }], haGuests: 0, address: '192.0.2.2' }],
    storages: [], guests: (over.usedIds ?? [100, 101]).map(v => ({ vmid: v, node: 'n1', type: 'lxc', name: `g${v}`, status: 'running', config: { net0: `name=eth0,ip=192.0.2.${v}/24` } })), partial: [], nextId: 102,
  }
  const pve: svc.Pve = {
    async fetchStrict(p: string, method = 'GET', body?: string): Promise<any> {
      calls.push({ path: p, method, body })
      if (p === '/cluster/resources?type=vm') return view.guests.map((g: any) => ({ vmid: g.vmid, type: 'lxc', node: 'n1', name: g.name, status: 'running' }))
      if (p === '/cluster/ha/resources' && method === 'GET') return state.ha
      if (p === '/cluster/ha/resources' && method === 'POST') { state.ha.push({ sid: new URLSearchParams(body).get('sid') }); return null }
      if (p === '/cluster/backup' && method === 'GET') return state.jobs
      if (p.startsWith('/cluster/backup/') && method === 'PUT') { state.jobs[0].vmid = new URLSearchParams(body).get('vmid')!; return null }
      if (/\/content\?content=vztmpl$/.test(p)) return [{ volid: 'nas:vztmpl/alpine.tar.xz' }]
      if (/\/storage\?content=rootdir$/.test(p)) return [{ storage: 'ceph', content: 'rootdir', active: 1, avail: 1e11, total: 2e11 }]
      if (p === '/nodes') return [{ node: 'n1', status: 'online' }]
      if (/\/lxc$/.test(p) && method === 'POST') { return 'UPID:n1:0001:0002:0003:vzcreate:105:root@pam:' }
      if (/status\/start$/.test(p)) return 'UPID:n1:0001:0002:0003:vzstart:105:root@pam:'
      if (/\/tasks\/.*\/status$/.test(p)) return { status: 'stopped', exitstatus: 'OK' }
      if (/\/tasks\/.*\/log/.test(p)) return []
      throw new Error(`unexpected ${method} ${p}`)
    },
  }
  const deps: wiz.TplDeps = {
    pve,
    cluster: async () => ({ view, live: { seen: [], unknown: [] }, rule: { kind: 'next-free' }, naming: null }),
    vaultOpen: async () => over.vaultOpen ?? true,
    saveSecrets: async (c, p, v) => { saved[`${c}/${p}`] = v },
    deleteSecrets: async (c, p) => { delete saved[`${c}/${p}`] },
    audit: async (a, r) => { audits.push(`${a} ${r}`) },
    fetchText: async () => '', sleep: async () => {},
    busy: (id) => { state.busy.push(1); return () => { ends.push(id) } }, busyGuests: () => [],
  }
  return { deps, calls, saved, audits, state, ends }
}
const CT = { kind: 'ct', node: 'n1', vmid: 105, name: 'test-ct', source: 'nas:vztmpl/alpine.tar.xz', cores: 1, memoryMb: 256, diskGb: 2, storage: 'ceph', bridge: 'vmbr0', ip: '192.0.2.105/24', gateway: '192.0.2.1', access: 'password', start: true, ha: false }

test('wizard: plan refuses a taken ID, a taken address and a locked vault', async () => {
  const c = fakeCluster()
  assert.match((await wiz.plan(c.deps, { ...CT, vmid: 101 }, 'a@b')).errors.join(), /already used/)
  assert.match((await wiz.plan(c.deps, { ...CT, ip: '192.0.2.101/24' }, 'a@b')).errors.join(), /101|configured/)
  const locked = fakeCluster({ vaultOpen: false })
  assert.match((await wiz.plan(locked.deps, CT, 'a@b')).errors.join(), /vault is locked/)
  assert.equal((await wiz.plan(c.deps, { ...CT, name: 'bad name' }, 'a@b')).errors.length, 1)
  assert.equal(c.calls.filter(x => x.method !== 'GET').length, 0)
})

test('wizard: plan then apply creates, saves the login first, starts, adds HA and the backup job', async () => {
  const c = fakeCluster()
  const r = await wiz.plan(c.deps, { ...CT, ha: true, backupJob: 'backup-1' }, 'a@b')
  assert.ok(r.plan, r.errors.join())
  assert.equal(wiz.getPlan(r.plan!.id, 'someone-else'), undefined)
  await assert.rejects(wiz.apply(c.deps, r.plan!.id, 'someone-else'), /No such plan/)
  const { job, done } = await wiz.apply(c.deps, r.plan!.id, 'a@b')
  await done
  assert.equal(job.status, 'done', job.error)
  assert.deepEqual(job.steps.map(s => s.status), ['done', 'done', 'done', 'done', 'done', 'done'])
  assert.ok(c.saved['apps/guest-ct-105'].root_password)
  const post = c.calls.find(x => x.method === 'POST' && /\/lxc$/.test(x.path))!
  const b = new URLSearchParams(post.body)
  assert.equal(b.get('password'), c.saved['apps/guest-ct-105'].root_password)
  assert.equal(b.get('net0'), 'name=eth0,bridge=vmbr0,ip=192.0.2.105/24,gw=192.0.2.1,firewall=1')
  assert.equal(b.get('start'), '0')
  assert.equal(b.get('unprivileged'), '1')
  assert.equal(c.state.ha[0].sid, 'ct:105')
  assert.equal(c.state.jobs[0].vmid, '100,101,105')
  assert.deepEqual(c.audits, ['templates.create.start ct:105', 'templates.create.done ct:105'])
  assert.equal(c.ends.length, 1)
  assert.ok(!job.log.join('\n').includes(c.saved['apps/guest-ct-105'].root_password))
  await assert.rejects(wiz.apply(c.deps, r.plan!.id, 'a@b'), /already run/)
})

test('wizard: a failed create removes the vault item it made, and leaves nothing half-owned', async () => {
  const c = fakeCluster()
  const orig = c.deps.pve.fetchStrict.bind(c.deps.pve)
  ;(c.deps.pve as any).fetchStrict = async (p: string, m?: string, b?: string) => { if (/\/lxc$/.test(p) && m === 'POST') throw new Error('storage full'); return orig(p, m, b) }
  const r = await wiz.plan(c.deps, CT, 'a@b')
  const { job, done } = await wiz.apply(c.deps, r.plan!.id, 'a@b'); await done
  assert.equal(job.status, 'failed')
  assert.match(job.error!, /storage full/)
  assert.deepEqual(c.saved, {})
  assert.equal(job.steps.find(s => s.id === 'start')!.status, 'skipped')
  assert.equal(c.audits.at(-1), 'templates.create.failed ct:105')
})

test('wizard: a busy guest refuses the apply', async () => {
  const c = fakeCluster(); c.deps.busyGuests = () => [105]
  const r = await wiz.plan(c.deps, CT, 'a@b')
  await assert.rejects(wiz.apply(c.deps, r.plan!.id, 'a@b'), /already working/)
})

test('service: deleting refuses an ISO a guest still uses', async () => {
  const pve: svc.Pve = { async fetchStrict(p: string): Promise<any> {
    if (p === '/nodes') return [{ node: 'n1', status: 'online' }]
    if (/\/storage\?content=iso$/.test(p)) return [{ storage: 'nas', content: 'iso', active: 1, shared: 1 }]
    if (/content\?content=iso$/.test(p)) return [{ volid: 'nas:iso/a.iso', size: 1, ctime: 1 }]
    if (p === '/cluster/resources?type=vm') return [{ vmid: 101, type: 'qemu', node: 'n1', name: 'x' }]
    if (/\/qemu\/101\/config$/.test(p)) return { ide2: 'nas:iso/a.iso,media=cdrom' }
    throw new Error(`unexpected ${p}`)
  } }
  await assert.rejects(svc.deleteVolume(pve, 'n1', 'nas:iso/a.iso', 'iso'), /still used by VM 101/)
})
