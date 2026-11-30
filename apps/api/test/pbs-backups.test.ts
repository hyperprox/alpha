// Proxmox Backup Server, backups from the cluster side: which guests the jobs cover and why one is not covered, the
// safety rules (the backup server's own guest, stopped guests, bind mounts, dead IDs), adding and removing guests and
// creating a job through the Proxmox API with read-back, restoring as a new guest (network disconnected before the first
// start) and over the original (name typed, HA stopped, state kept first), the restore test and its cleanup guard, the
// role / confirm / token gates. A fake cluster answers; nothing real is contacted and every name is made up.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverageOf, deadIds, addVerdict, hasBindMounts, configIps, cleanNewJob, orphanGroups, type CoverGuest, type PveJob } from '../src/lib/pbs/guest-backups/plan'
import { loadCluster, type Pve } from '../src/lib/pbs/guest-backups/context'
import { addGuest, removeGuest, createJob, fixDeadIds, previewAdd } from '../src/lib/pbs/guest-backups/jobs'
import { restoreNew, restoreOver, linkDownNets, allLinkDown, withContainerIp, withTag, volidOf, fileRows, validateOver, TEST_TAG, type Env } from '../src/lib/pbs/guest-backups/restore'
import { runRestoreTest, isOurThrowaway } from '../src/lib/pbs/guest-backups/test'
import { JobCtx, MemoryJobStore, startJob, failOrphans, type JobRec } from '../src/lib/pbs/guest-backups/jobstore'
import { cleanSchedule, due, nextToTest, testedMap, EMPTY_SCHEDULE } from '../src/lib/pbs/guest-backups/schedule'
import { requiredRole, needsReconfirm } from '../src/lib/roles'
import { BackupsService } from '../src/lib/pbs/guest-backups/service'
import type { PbsReading } from '../src/lib/pbs/parse'

const guest = (o: Partial<CoverGuest> = {}): CoverGuest => ({ type: 'lxc', vmid: 101, name: 'web', node: 'n1', running: true, template: false, bindMounts: false, isPbsServer: false, ha: false, ...o })
const job = (o: Partial<PveJob> = {}): PveJob => ({ id: 'daily', schedule: '02:00', storage: 'pbs-a', mode: 'snapshot', vmid: '101', ...o })

// ── the pure rules ───────────────────────────────────────────────────────────

test('coverage: listed, all, all-but-excluded, pool, node-limited and disabled jobs', () => {
  const g = guest()
  assert.deepEqual(coverageOf(g, [job()]).covered.map(c => c.how), ['listed'])
  assert.deepEqual(coverageOf(g, [job({ vmid: '7' })]).covered, [])
  assert.deepEqual(coverageOf(g, [job({ vmid: undefined, all: 1 })]).covered.map(c => c.how), ['all'])
  const ex = coverageOf(g, [job({ vmid: undefined, all: 1, exclude: '101,5' })])
  assert.equal(ex.covered.length, 0)
  assert.match(ex.skipped[0].why, /excluded/)
  assert.equal(coverageOf(g, [job({ vmid: undefined, pool: 'p' })], { p: [101] }).covered[0].how, 'pool')
  assert.match(coverageOf(g, [job({ node: 'n2' })]).skipped[0].why, /only runs on n2/)
  assert.match(coverageOf(g, [job({ enabled: 0 })]).skipped[0].why, /turned off/)
})

test('dead IDs: listed numbers that no guest has, and in an exclude list', () => {
  const d = deadIds([job({ vmid: '101,999' }), job({ id: 'x', vmid: undefined, all: 1, exclude: '5,101' })], [101])
  assert.deepEqual(d, [{ jobId: 'daily', vmid: 999 }, { jobId: 'x', vmid: 5 }])
})

test('bind mounts and addresses are read from a config', () => {
  assert.equal(hasBindMounts({ mp0: '/srv/media,mp=/media' }), true)
  assert.equal(hasBindMounts({ mp0: 'store:vm-1-disk-1,mp=/data,size=1G' }), false)
  assert.equal(hasBindMounts(null), false)
  assert.deepEqual(configIps({ net0: 'name=eth0,bridge=vmbr0,ip=192.0.2.10/24,gw=192.0.2.1', ipconfig0: 'ip=192.0.2.11/24', net1: 'name=eth1,ip=dhcp' }), ['192.0.2.10', '192.0.2.11'])
})

test('safety: the backup server is refused a job that writes to itself, and is offered another storage', () => {
  const v = addVerdict(guest({ isPbsServer: true, name: 'bk' }), { storage: 'pbs-a', mode: 'snapshot' }, { targetsThisPbs: true, targetIsPbs: true })
  assert.equal(v.allowed, false)
  assert.equal(v.refusal?.code, 'self_backup')
  assert.match(v.refusal!.words, /different storage/)
  assert.equal(addVerdict(guest({ isPbsServer: true }), { storage: 'share', mode: 'snapshot' }, { targetsThisPbs: false, targetIsPbs: false }).allowed, true)
})

test('safety: a stopped guest on a backup server is warned, a bind mount in snapshot mode is refused', () => {
  const stopped = addVerdict(guest({ running: false }), { storage: 'pbs-a', mode: 'snapshot' }, { targetsThisPbs: true, targetIsPbs: true })
  assert.equal(stopped.allowed, true)
  assert.equal(stopped.warnings[0].code, 'stopped')
  assert.equal(addVerdict(guest({ running: false }), { storage: 'share' }, { targetsThisPbs: false, targetIsPbs: false }).warnings.length, 0)
  const bind = addVerdict(guest({ bindMounts: true }), { storage: 'pbs-a', mode: 'snapshot' }, { targetsThisPbs: true, targetIsPbs: true })
  assert.equal(bind.allowed, false)
  assert.equal(bind.needsMode, 'suspend-or-stop')
  assert.equal(addVerdict(guest({ bindMounts: true }), { storage: 'pbs-a', mode: 'stop' }, { targetsThisPbs: true, targetIsPbs: true }).allowed, true)
  assert.equal(addVerdict(guest({ template: true }), { storage: 'x' }, { targetsThisPbs: false, targetIsPbs: false }).refusal?.code, 'template')
})

test('a new job is checked: schedule, storage, mode, guests, mail', () => {
  assert.ok(cleanNewJob({}).errors.length >= 3)
  const ok = cleanNewJob({ schedule: 'sun 01:00', storage: 's', mode: 'stop', vmids: [100, '101', 100], keep: { 'keep-last': 3, 'keep-bad': 2, 'keep-daily': -1 } })
  assert.deepEqual(ok.job?.vmids, [100, 101])
  assert.deepEqual(ok.job?.keep, { 'keep-last': 3 })
  assert.ok(cleanNewJob({ schedule: '02:00', storage: 's', vmids: [100], notificationMode: 'legacy-sendmail' }).errors.some(e => /address/.test(e)))
  assert.ok(cleanNewJob({ schedule: '02:00;rm', storage: 's', vmids: [100] }).errors.length)
})

test('orphaned groups: a group whose guest is gone, biggest first', () => {
  const g = (id: string, size: number, type = 'ct') => ({ store: 'd', ns: '', type, id, count: 3, size, newest: 1 })
  const o = orphanGroups([g('101', 5), g('202', 9), g('303', 1), g('x', 2), g('9', 1, 'host')], new Set(['ct/101']))
  assert.deepEqual(o.map(x => x.id), ['202', '303'])
})

// ── a fake cluster ───────────────────────────────────────────────────────────

interface FG { type: 'lxc' | 'qemu'; vmid: number; node: string; name: string; status: 'running' | 'stopped'; config: Record<string, any>; snaps: string[] }

function fakeCluster(over: { guests?: FG[]; jobs?: PveJob[]; ha?: Record<string, string>; failRestore?: boolean; bootStops?: boolean } = {}) {
  const guests: FG[] = over.guests ?? [
    { type: 'lxc', vmid: 101, node: 'n1', name: 'web', status: 'running', config: { hostname: 'web', net0: 'name=eth0,bridge=vmbr0,hwaddr=AA:BB:CC:00:00:01,ip=192.0.2.101/24,gw=192.0.2.1', rootfs: 'fast:vm-101-disk-0,size=4G', onboot: 1 }, snaps: [] },
    { type: 'qemu', vmid: 202, node: 'n1', name: 'db', status: 'stopped', config: { name: 'db', net0: 'virtio=AA:BB:CC:00:00:02,bridge=vmbr0', agent: '1' }, snaps: [] },
    { type: 'lxc', vmid: 105, node: 'n1', name: 'bk', status: 'running', config: { hostname: 'bk', net0: 'name=eth0,bridge=vmbr0,ip=192.0.2.50/24' }, snaps: [] },
  ]
  const jobs: PveJob[] = over.jobs ?? [job({ id: 'daily', vmid: '101,105' }), job({ id: 'weekly', schedule: 'sun 01:00', vmid: '202' })]
  const ha = new Map(Object.entries(over.ha ?? {}))
  const calls: string[] = []
  const tasks = new Map<string, any>()
  let nextTask = 1
  const mk = (node: string, type: string, then?: () => void) => { const id = `UPID:${node}:0000${nextTask++}:0001:0001:00000001:${type}:1:u@pam:`; tasks.set(id, { status: 'stopped', exitstatus: 'OK' }); then?.(); return id }
  const pve: Pve & { calls: string[]; guests: FG[]; jobs: PveJob[]; ha: Map<string, string> } = {
    calls, guests, jobs, ha,
    async fetchStrict<T>(path: string, method = 'GET', body?: string): Promise<T> {
      const q = new URLSearchParams(body ?? '')
      calls.push(`${method} ${path}${body ? ` ${body}` : ''}`)
      let m: RegExpExecArray | null
      if (path === '/cluster/resources?type=vm') return guests.map(g => ({ type: g.type, vmid: g.vmid, node: g.node, name: g.name, status: g.status, template: 0 })) as any
      if (path === '/cluster/backup' && method === 'GET') return jobs.map(j => ({ ...j })) as any
      if (path === '/cluster/backup' && method === 'POST') { jobs.push({ id: `backup-${jobs.length + 1}`, schedule: q.get('schedule')!, storage: q.get('storage')!, mode: q.get('mode')!, vmid: q.get('vmid')!, ...(q.get('comment') ? { comment: q.get('comment')! } : {}) }); return null as any }
      if ((m = /^\/cluster\/backup\/([^/]+)$/.exec(path))) {
        const j = jobs.find(x => x.id === decodeURIComponent(m![1]))
        if (method === 'GET') { if (!j) throw new Error('HTTP 404'); return { ...j } as any }
        if (method === 'PUT') { if (q.has('vmid')) j!.vmid = q.get('vmid')!; if (q.has('exclude')) j!.exclude = q.get('exclude')!; if (q.get('delete') === 'exclude') delete j!.exclude; return null as any }
        if (method === 'DELETE') { jobs.splice(jobs.indexOf(j!), 1); return null as any }
      }
      if (path === '/storage') return [{ storage: 'pbs-a', type: 'pbs', server: '192.0.2.50', port: 8007, datastore: 'ds', content: 'backup' }, { storage: 'share', type: 'cifs', content: 'backup,iso' }, { storage: 'fast', type: 'rbd', content: 'rootdir,images' }] as any
      if (path === '/cluster/ha/resources') return [...ha].map(([sid, state]) => ({ sid, state })) as any
      if (path === '/nodes') return [{ node: 'n1', status: 'online' }, { node: 'n2', status: 'online' }] as any
      if (path === '/cluster/tasks') return [] as any
      if ((m = /^\/nodes\/[^/]+\/(lxc|qemu)\/(\d+)\/config$/.exec(path))) {
        const g = guests.find(x => x.vmid === Number(m![2])); if (!g) throw new Error('HTTP 500 no such guest')
        if (method === 'PUT') { for (const [k, v] of q) g.config[k] = v; return null as any }
        return { ...g.config } as any
      }
      if (/^\/nodes\/[^/]+\/storage\/[^/]+\/content/.test(path)) return [{ volid: volidOf('pbs-a', 'ct', 101, 1_800_000_000) }, { volid: volidOf('pbs-a', 'vm', 202, 1_800_000_000) }] as any
      if ((m = /^\/nodes\/([^/]+)\/(lxc|qemu)$/.exec(path)) && method === 'POST') {
        const vmid = Number(q.get('vmid'))
        if (over.failRestore) throw new Error('HTTP 500 restore failed')
        return mk(m[1], 'vzcreate', () => {
          const old = guests.findIndex(g => g.vmid === vmid)
          const base: FG = { type: m![2] as any, vmid, node: m![1], name: vmid === 202 ? 'db' : 'web', status: 'stopped', config: m![2] === 'lxc' ? { hostname: 'web', net0: 'name=eth0,bridge=vmbr0,hwaddr=AA:BB:CC:99:99:99,ip=192.0.2.101/24,gw=192.0.2.1', rootfs: 'fast:vm-x-disk-0', onboot: 1 } : { name: 'db', net0: 'virtio=AA:BB:CC:99:99:99,bridge=vmbr0', agent: '1', onboot: 1 }, snaps: [] }
          if (old >= 0) guests[old] = base; else guests.push(base)
        }) as any
      }
      if ((m = /^\/nodes\/([^/]+)\/(lxc|qemu)\/(\d+)\/status\/current$/.exec(path))) { const g = guests.find(x => x.vmid === Number(m![3])); if (!g) throw new Error('HTTP 500'); return { status: g.status, uptime: g.status === 'running' ? 30 : 0, name: g.name } as any }
      if ((m = /^\/nodes\/([^/]+)\/(lxc|qemu)\/(\d+)\/status\/(start|stop|shutdown)$/.exec(path))) { const g = guests.find(x => x.vmid === Number(m![3]))!; return mk(m[1], 'v', () => { g.status = m![4] === 'start' ? (over.bootStops ? 'stopped' : 'running') : 'stopped' }) as any }
      if ((m = /^\/nodes\/([^/]+)\/(lxc|qemu)\/(\d+)\/snapshot$/.exec(path))) { const g = guests.find(x => x.vmid === Number(m![3]))!; if (method === 'POST') { g.snaps.push(q.get('snapname')!); return mk(m[1], 'snap') as any } return g.snaps.map(name => ({ name })) as any }
      if (/\/agent\/ping$/.test(path)) return null as any
      if ((m = /^\/nodes\/([^/]+)\/(lxc|qemu)\/(\d+)\?purge=1$/.exec(path)) && method === 'DELETE') return mk(m[1], 'vzdestroy', () => { guests.splice(guests.findIndex(g => g.vmid === Number(m![3])), 1) }) as any
      if ((m = /^\/nodes\/([^/]+)\/vzdump$/.exec(path))) return mk(m[1], 'vzdump') as any
      if ((m = /^\/cluster\/ha\/resources\/([^/]+)$/.exec(path)) && method === 'PUT') { const sid = decodeURIComponent(m[1]); ha.set(sid, q.get('state')!); const g = guests.find(x => `${x.type === 'lxc' ? 'ct' : 'vm'}:${x.vmid}` === sid); if (g) g.status = q.get('state') === 'started' ? 'running' : 'stopped'; return null as any }
      if ((m = /^\/nodes\/[^/]+\/tasks\/([^/]+)\/status$/.exec(path))) return tasks.get(decodeURIComponent(m[1])) as any
      if (/\/tasks\/.+\/log/.test(path)) return [{ n: 1, t: 'task line' }] as any
      throw new Error(`fake: unhandled ${method} ${path}`)
    },
  }
  return pve
}

const identity = { url: 'https://192.0.2.50:8007', fingerprint: null as string | null }
const env = (pve: Pve): Env => { let t = 0; return { pve, pollMs: 0, now: () => t, sleep: async (ms: number) => { t += ms || 1000 } } }
const ctx = () => { const rec: JobRec = { id: 'j', instanceId: 'i', action: 'a', title: 't', state: 'running', startedAt: new Date().toISOString(), endedAt: null, by: 'x', steps: [], log: [] }; return new JobCtx(rec, new MemoryJobStore()) }

test('loading a cluster finds the backup server guest by its address, bind mounts and the storages', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  assert.equal(l.guests.find(g => g.vmid === 105)?.isPbsServer, true)
  assert.equal(l.guests.find(g => g.vmid === 101)?.isPbsServer, false)
  assert.deepEqual(l.backupStorages.map(s => [s.storage, s.mine]), [['pbs-a', true], ['share', false]])
})

test('add to a job: through the API, read back, the backup server refused, warnings acknowledged', async () => {
  const pve = fakeCluster({ jobs: [job({ id: 'daily', vmid: '101' }), job({ id: 'all', vmid: undefined, all: 1 }), job({ id: 'other', storage: 'share', vmid: '101' })] })
  const l = await loadCluster(pve, identity)
  const r = await addGuest(pve, l, 'daily', 202, []).then(() => null, e => e)
  assert.equal(r?.code, 'warning_unacknowledged')
  assert.equal(pve.jobs.find(j => j.id === 'daily')!.vmid, '101')
  const ok = await addGuest(pve, l, 'daily', 202, ['stopped'])
  assert.equal(ok.ok, true)
  assert.equal(pve.jobs.find(j => j.id === 'daily')!.vmid, '101,202')
  await assert.rejects(addGuest(pve, l, 'daily', 105, ['stopped']), (e: any) => e.code === 'self_backup')
  await assert.rejects(addGuest(pve, l, 'all', 101, []), (e: any) => e.code === 'not_by_number')
  const toShare = await addGuest(pve, l, 'other', 105, [])
  assert.equal(toShare.ok, true, 'the backup server may go into a job to a different storage')
  assert.ok(pve.calls.every(c => !/jobs\.cfg/.test(c)))
  assert.equal(previewAdd(l, 'daily', 101, 'bk').already, true)
})

test('remove from a job: the last guest needs the job deleted, confirmed', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  const a = await removeGuest(pve, l, 'daily', 101)
  assert.equal(a.ok, true)
  assert.equal(pve.jobs.find(j => j.id === 'daily')!.vmid, '105')
  await assert.rejects(removeGuest(pve, l, 'weekly', 202), (e: any) => e.code === 'last_guest' && e.extra.lastGuest)
  const b = await removeGuest(pve, l, 'weekly', 202, { deleteIfEmpty: true })
  assert.equal(b.ok, true)
  assert.ok(!pve.jobs.some(j => j.id === 'weekly'))
})

test('dead IDs are taken out of every job, an emptied job is deleted, and it is read back', async () => {
  const pve = fakeCluster({ jobs: [job({ id: 'a', vmid: '101,999' }), job({ id: 'b', vmid: '888' }), job({ id: 'c', vmid: undefined, all: 1, exclude: '777,101' })] })
  const l = await loadCluster(pve, identity)
  const r = await fixDeadIds(pve, l)
  assert.equal(r.ok, true, r.words)
  assert.deepEqual(pve.jobs.map(j => [j.id, j.vmid ?? '', j.exclude ?? '']), [['a', '101', ''], ['c', '', '101']])
})

test('create a job: refused for the backup server into itself, a bind-mounted container in snapshot mode; made and read back otherwise', async () => {
  const pve = fakeCluster({ guests: [
    { type: 'lxc', vmid: 101, node: 'n1', name: 'web', status: 'running', config: { hostname: 'web', mp0: '/srv/x,mp=/x' }, snaps: [] },
    { type: 'lxc', vmid: 105, node: 'n1', name: 'bk', status: 'running', config: { hostname: 'bk', net0: 'name=eth0,ip=192.0.2.50/24' }, snaps: [] },
  ] })
  const l = await loadCluster(pve, identity)
  await assert.rejects(createJob(pve, l, { schedule: '03:00', storage: 'pbs-a', vmids: [105] }, []), (e: any) => /backup server itself/.test(e.message))
  await assert.rejects(createJob(pve, l, { schedule: '03:00', storage: 'pbs-a', mode: 'snapshot', vmids: [101] }, []), (e: any) => /bind mount/.test(e.message))
  const ok = await createJob(pve, l, { schedule: '03:00', storage: 'pbs-a', mode: 'suspend', vmids: [101], comment: 'x', keep: { 'keep-last': 2 } }, ['bind_mount'])
  assert.equal(ok.ok, true, ok.words)
  const sh = await createJob(pve, l, { schedule: 'sun 04:00', storage: 'share', mode: 'stop', vmids: [105] }, [])
  assert.equal(sh.ok, true, 'a job to another storage takes the backup server')
  assert.ok(pve.calls.some(c => /^POST \/cluster\/backup .*prune-backups=keep-last%3D2/.test(c)))
})

// ── restore ──────────────────────────────────────────────────────────────────

test('restore helpers: link down, address, tags, volume ids, file rows', () => {
  assert.deepEqual(linkDownNets({ net0: 'name=eth0,bridge=vmbr0', net1: 'virtio=AA,bridge=x,link_down=0', rootfs: 'x' }), { net0: 'name=eth0,bridge=vmbr0,link_down=1', net1: 'virtio=AA,bridge=x,link_down=1' })
  assert.equal(allLinkDown({ net0: 'a,link_down=1' }), true)
  assert.equal(allLinkDown({ net0: 'a,link_down=1', net1: 'b' }), false)
  assert.equal(withContainerIp('name=eth0,ip=192.0.2.1/24,gw=192.0.2.254', '192.0.2.9/24'), 'name=eth0,ip=192.0.2.9/24,gw=192.0.2.254')
  assert.equal(withContainerIp('name=eth0,ip=dhcp', '192.0.2.9/24'), null)
  assert.equal(withTag('a;b', 'c'), 'a;b;c')
  assert.equal(volidOf('s', 'ct', 100, 1_800_000_000), 's:backup/ct/100/2027-01-15T08:00:00Z')
  const rows = fileRows([{ filepath: Buffer.from('/etc/x').toString('base64'), type: 'f', text: 'x', size: 3, mtime: 5 }, { filepath: Buffer.from('root.pxar.didx/etc').toString('base64'), type: 'd', text: 'etc' }])
  assert.deepEqual(rows.map(r => r.path), ['/etc/x', '/root.pxar.didx/etc'], 'Proxmox leaves the leading slash off inner paths')
})

const src = { storage: 'pbs-a', type: 'ct' as const, id: 101, time: 1_800_000_000 }

test('restore as new: new ID, address from the rule, network link_down BEFORE the first start, read back', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  const r = await restoreNew(env(pve), ctx(), l, { source: src, node: 'n1', storage: 'fast', vmid: 301, ip: '192.0.2.201/24', disconnected: true, start: true })
  assert.equal(r.running, true)
  const g = pve.guests.find(x => x.vmid === 301)!
  assert.match(g.config.net0, /ip=192\.0\.2\.201\/24/)
  assert.match(g.config.net0, /link_down=1/)
  assert.equal(String(g.config.onboot), '0')
  assert.match(String(g.config.tags), /hpx-restored/)
  const iPut = pve.calls.findIndex(c => /^PUT \/nodes\/n1\/lxc\/301\/config/.test(c)), iStart = pve.calls.findIndex(c => /301\/status\/start/.test(c))
  assert.ok(iPut > 0 && iStart > iPut, 'the network is disconnected before it starts')
  assert.ok(pve.calls.some(c => /^POST \/nodes\/n1\/lxc .*restore=1.*unique=1/.test(c)))
  assert.equal(pve.guests.find(x => x.vmid === 101)!.config.net0.includes('link_down'), false, 'the original is untouched')
})

test('restore as new: an ID in use, a backup that is not listed, and a failed restore never start anything', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  await assert.rejects(restoreNew(env(pve), ctx(), l, { source: src, node: 'n1', storage: 'fast', vmid: 202, disconnected: true, start: false }), (e: any) => e.code === 'id_taken')
  await assert.rejects(restoreNew(env(pve), ctx(), l, { source: { ...src, time: 5 }, node: 'n1', storage: 'fast', vmid: 302, disconnected: true, start: false }), (e: any) => e.code === 'no_snapshot')
  const bad = fakeCluster({ failRestore: true })
  const lb = await loadCluster(bad, identity)
  await assert.rejects(restoreNew(env(bad), ctx(), lb, { source: src, node: 'n1', storage: 'fast', vmid: 303, disconnected: true, start: true }))
  assert.ok(!bad.calls.some(c => /status\/start/.test(c)))
})

test('restore as new (VM): unique MACs requested, network disconnected, stays stopped when asked', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  const r = await restoreNew(env(pve), ctx(), l, { source: { ...src, type: 'vm', id: 202 }, node: 'n1', storage: 'fast', vmid: 302, ip: null, disconnected: true, start: false })
  assert.equal(r.running, false)
  assert.match(pve.guests.find(x => x.vmid === 302)!.config.net0, /link_down=1/)
  assert.ok(pve.calls.some(c => /^POST \/nodes\/n1\/qemu .*archive=.*unique=1/.test(c)))
})

test('restore over the original: the name typed, the backup server refused, HA stopped then put back, the state kept first', async () => {
  const pve = fakeCluster({ ha: { 'ct:101': 'started' } })
  const l = await loadCluster(pve, identity)
  const p = { source: src, node: 'n1', vmid: 101, confirmName: 'wrong', safety: 'backup' as const, startAfter: true }
  assert.throws(() => validateOver(l, p), (e: any) => e.code === 'confirm')
  assert.throws(() => validateOver(l, { ...p, source: { ...src, id: 105 }, vmid: 105, confirmName: 'bk' }), (e: any) => e.code === 'self_restore')
  assert.throws(() => validateOver(l, { ...p, source: { ...src, type: 'vm' }, confirmName: 'web' }), (e: any) => e.code === 'mismatch')
  const r = await restoreOver(env(pve), ctx(), l, { ...p, confirmName: 'web' })
  assert.match(String(r.kept), /new backup of the current state/)
  const calls = pve.calls
  const iStop = calls.findIndex(c => /PUT \/cluster\/ha\/resources\/ct%3A101 state=stopped/.test(c))
  const iBak = calls.findIndex(c => /vzdump/.test(c))
  const iRes = calls.findIndex(c => /^POST \/nodes\/n1\/lxc .*force=1/.test(c))
  const iBack = calls.findIndex(c => /PUT \/cluster\/ha\/resources\/ct%3A101 state=started/.test(c))
  assert.ok(iStop >= 0 && iBak > iStop && iRes > iBak && iBack > iRes, `order: ${[iStop, iBak, iRes, iBack]}`)
})

test('restore over: a bind mount cannot be snapshotted, a lock blocks it', async () => {
  const pve = fakeCluster({ guests: [{ type: 'lxc', vmid: 101, node: 'n1', name: 'web', status: 'stopped', config: { hostname: 'web', mp0: '/srv/x,mp=/x', rootfs: 'fast:v' }, snaps: [] }] })
  const l = await loadCluster(pve, identity)
  const p = { source: src, node: 'n1', vmid: 101, confirmName: 'web', safety: 'snapshot' as const, startAfter: false }
  await assert.rejects(restoreOver(env(pve), ctx(), l, p), (e: any) => e.code === 'no_snapshot_possible')
  assert.ok(!pve.calls.some(c => /^POST \/nodes\/n1\/lxc /.test(c)))
  pve.guests[0].config.lock = 'backup'
  await assert.rejects(restoreOver(env(pve), ctx(), l, { ...p, safety: 'none' }), /locked/)
})

test('restore test: restores to a throwaway with the network down, checks it boots, removes it; leaves other guests alone', async () => {
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  const before = pve.guests.map(g => g.vmid)
  const r = await runRestoreTest(env(pve), ctx(), l, { source: src, node: 'n1', storage: 'fast', vmid: 401, ip: null }, 'run1')
  assert.equal(r.booted, true)
  assert.equal(r.removed, true)
  assert.deepEqual(pve.guests.map(g => g.vmid), before)
  assert.ok(pve.calls.some(c => /DELETE/.test(c) && /401\?purge=1/.test(c)))
})

test('restore test: a guest that stops by itself fails the test, and the throwaway is still removed', async () => {
  const pve = fakeCluster({ bootStops: true })
  const l = await loadCluster(pve, identity)
  await assert.rejects(runRestoreTest(env(pve), ctx(), l, { source: src, node: 'n1', storage: 'fast', vmid: 402, ip: null }, 'run2'), (e: any) => e.code === 'test_failed' && e.extra.removed === true)
  assert.ok(!pve.guests.some(g => g.vmid === 402))
})

test('restore test: only a guest carrying the test tag and this run\'s description is ever destroyed', async () => {
  assert.equal(isOurThrowaway({ tags: TEST_TAG, description: 'restore-test abc: x' }, 'abc'), true)
  assert.equal(isOurThrowaway({ tags: TEST_TAG, description: 'restore-test other' }, 'abc'), false)
  assert.equal(isOurThrowaway({ tags: 'prod', description: 'restore-test abc' }, 'abc'), false)
  assert.equal(isOurThrowaway(null, 'abc'), false)
  const pve = fakeCluster()
  const l = await loadCluster(pve, identity)
  await assert.rejects(runRestoreTest(env(pve), ctx(), l, { source: src, node: 'n1', storage: 'fast', vmid: 202, ip: null }, 'r'), (e: any) => e.code === 'test_failed')
  assert.ok(pve.guests.some(g => g.vmid === 202), 'the real guest is still there')
  assert.ok(!pve.calls.some(c => /202\?purge=1/.test(c)))
})

// ── jobs, schedule ───────────────────────────────────────────────────────────

test('a tracked job records steps and log, marks failure, and orphans from a restart are failed', async () => {
  const store = new MemoryJobStore()
  const rec = await startJob(store, { instanceId: 'i', action: 'x', title: 'T', by: 'a@b', steps: ['one'] }, async c => { await c.step('one'); c.log('hello'); await c.done('one', 'ok'); return { fine: true } })
  await new Promise(r => setTimeout(r, 30))
  const done = (await store.get(rec.id))!
  assert.equal(done.state, 'done')
  assert.deepEqual(done.log.slice(0, 2), ['== one', 'hello'])
  const bad = await startJob(store, { instanceId: 'i', action: 'x', title: 'T2', by: 'a@b', steps: ['s'] }, async c => { await c.step('s'); throw new Error('boom') })
  await new Promise(r => setTimeout(r, 30))
  assert.equal((await store.get(bad.id))!.state, 'failed')
  assert.equal((await store.get(bad.id))!.steps[0].state, 'failed')
  await store.save({ ...done, id: 'stuck', state: 'running', endedAt: null })
  assert.equal(await failOrphans(store), 1)
  assert.equal((await store.get('stuck'))!.state, 'failed')
})

test('the test schedule: validated, due once a period in its hour, rotates through the least recently tested', () => {
  assert.ok(cleanSchedule({ enabled: true, everyDays: 0 }).errors.length)
  assert.ok(cleanSchedule({ enabled: true, everyDays: 7, hour: 4 }).errors.length, 'needs a cluster, node and storage')
  const ok = cleanSchedule({ enabled: true, everyDays: 7, hour: 4, clusterId: 'c', node: 'n1', storage: 'fast' })
  assert.equal(ok.s?.enabled, true)
  const s = ok.s!
  const at = (h: number, d = 0) => new Date(2027, 0, 15 + d, h, 0, 0)
  assert.equal(due(s, at(4)), true)
  assert.equal(due({ ...s, lastRunAt: at(4).toISOString() }, at(4, 3)), false)
  assert.equal(due({ ...s, lastRunAt: at(4).toISOString() }, at(5, 7)), false, 'not in its hour')
  assert.equal(due({ ...s, lastRunAt: at(4).toISOString() }, at(4, 7)), true)
  assert.equal(due(EMPTY_SCHEDULE, at(4)), false)
  const grp = (id: string) => ({ store: 'd', ns: '', type: 'ct', id, count: 1, newest: 5, size: 1, verify: 'none', failedVerifies: 0, stale: false, ageHours: 1 }) as any
  const tested = new Map([['ct/1', 100], ['ct/2', 50]])
  assert.equal(nextToTest([grp('1'), grp('2'), grp('3')], [{ store: 'd', ns: '' }], tested)?.id, '3')
  assert.equal(nextToTest([grp('1'), grp('2')], [{ store: 'd', ns: '' }], tested)?.id, '2')
  const jobs = [{ action: 'restore.test', state: 'done', result: { source: 'ct/1' }, endedAt: '2027-01-01T00:00:00Z', startedAt: '2027-01-01T00:00:00Z' }] as any
  assert.ok(testedMap(jobs).get('ct/1')! > 0)
})

// ── gates ────────────────────────────────────────────────────────────────────

test('roles: changes are admin and confirmed in the page (so no API token), reads are operator, files and job output admin', () => {
  const b = '/api/plugins/pbs/instances/abc/backups'
  for (const [m, p] of [['POST', `${b}/jobs/add`], ['POST', `${b}/jobs/remove`], ['POST', `${b}/jobs/create`], ['POST', `${b}/jobs/fix-dead`], ['POST', `${b}/restore/new`], ['POST', `${b}/restore/over`], ['POST', `${b}/test`], ['PUT', `${b}/test/schedule`], ['POST', `${b}/files/download`], ['POST', '/api/plugins/pbs/instances/abc/manage/protect'], ['POST', '/api/plugins/pbs/instances/abc/manage/retention']]) {
    assert.equal(requiredRole(m, p), 'admin', `${m} ${p}`)
    assert.equal(needsReconfirm(m, p), true, `${m} ${p} confirmed`)
  }
  assert.equal(requiredRole('GET', b), 'operator')
  assert.equal(requiredRole('GET', '/api/plugins/pbs/backup-status'), 'operator')
  assert.equal(requiredRole('GET', `${b}/restore/options`), 'operator')
  assert.equal(requiredRole('GET', `${b}/files`), 'admin')
  assert.equal(requiredRole('GET', `${b}/jobs-run/xyz`), 'admin')
  assert.equal(requiredRole('POST', `${b}/jobs/preview-add`), 'admin')
  assert.equal(needsReconfirm('POST', `${b}/jobs/preview-add`), false)
})

test('the service refuses an API token and a non-admin by name, and audits the refusal', async () => {
  const audits: any[] = []
  const pve = fakeCluster()
  const svc = new BackupsService({
    clusters: () => [{ id: 'c1', name: 'main' }], pve: () => pve, jobs: new MemoryJobStore(),
    audit: async (a, r, d) => { audits.push({ a, r, d }) },
    server: async () => ({ name: 'bk', identity, reading: async () => ({ groups: [], datastores: [], jobs: [], failedTasks: [], health: { state: 'active', reason: null } } as unknown as PbsReading) }),
  })
  const tok = { sid: 'token:x', email: 'bot', role: 'admin' as const, token: 'nightly' }
  await assert.rejects(svc.addToJob('i1', tok, 'c1', 'daily', 202, []), (e: any) => e.code === 'token_forbidden')
  await assert.rejects(svc.restoreAsNew('i1', tok, {}), (e: any) => e.code === 'token_forbidden')
  const op = { sid: 's', email: 'op@example.com', role: 'operator' as const, token: null }
  await assert.rejects(svc.removeFromJob('i1', op, 'c1', 'daily', 101, false), (e: any) => e.code === 'forbidden')
  assert.ok(audits.every(x => x.a === 'pbs.backups' && /refused/.test(x.d.result)))
  assert.equal(audits.length, 3)
  assert.equal(pve.calls.filter(c => c.startsWith('PUT') || c.startsWith('POST') || c.startsWith('DELETE')).length, 0, 'nothing was changed')
  const admin = { sid: 's', email: 'admin@example.com', role: 'admin' as const, token: null }
  const r = await svc.addToJob('i1', admin, 'c1', 'daily', 202, ['stopped'])
  assert.equal(r.ok, true)
  assert.equal(audits.at(-1).d.result, 'done')
  const v = await svc.view('i1')
  assert.equal(v.clusters[0].guests.find(g => g.vmid === 202)?.backedUp, true)
  assert.equal(v.clusters[0].guests.find(g => g.vmid === 105)?.isPbsServer, true)
  assert.ok(v.clusters[0].problems.some(p => p.code === 'self_backup'), 'a backup server in a job to itself is a problem card')
})
