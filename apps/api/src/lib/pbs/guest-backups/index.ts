// =============================================================================
//  HyperProx — Proxmox Backup Server: the backups service, wired to the real cluster, vault and database
// =============================================================================

import dns from 'node:dns/promises'
import { listClusters } from '../../clusters/registry'
import { runInCluster } from '../../clusters/context'
import { pveFromEnv } from '../../pve-env'
import { auditCredentialUse } from '../../audit'
import { readSavedNaming, firstCandidate, takenAddresses } from '../../naming'
import { wizardStore } from '../../catalogue-store'
import { isUnlocked } from '../../vault/state'
import { pbsService } from '../index'
import { BackupsService } from './service'
import { MemoryJobStore, failOrphans, prismaJobStore, type JobStore } from './jobstore'
import { cleanSchedule, due, EMPTY_SCHEDULE, nextToTest, testedMap, type TestSchedule } from './schedule'
import type { Pve } from './context'

export const clusterPve = (clusterId: string): Pve => ({ fetchStrict: (path, method, body, timeoutMs) => runInCluster(clusterId, () => pveFromEnv().fetchStrict(path, method, body, timeoutMs)) as any })

/** The raw client of one cluster, for streaming a download. */
export const clusterClient = (clusterId: string) => runInCluster(clusterId, () => pveFromEnv())

let svc: BackupsService | null = null
let store: JobStore = new MemoryJobStore()

export function backupsService(prisma?: unknown): BackupsService {
  if (svc) return svc
  if (prisma) store = prismaJobStore(prisma)
  svc = new BackupsService({
    clusters: () => listClusters().map(c => ({ id: c.id, name: c.name })),
    pve: clusterPve,
    jobs: store,
    audit: auditCredentialUse,
    async server(iid) {
      const p = pbsService()
      const c = await p.instances.connection(iid)
      if (!c) return null
      return { name: c.meta.name, identity: { url: c.url, fingerprint: c.meta.pin?.fingerprint ?? null, resolve: h => dns.resolve4(h) }, reading: () => p.reading(iid) }
    },
    async suggest(l, node) {
      const s = await readSavedNaming()
      if (!s) return null
      const taken = takenAddresses({ configs: [...l.configs.values()].map(config => ({ config })) })
      const pick = firstCandidate(s, { node, usedIds: l.guests.map(g => g.vmid), taken })
      return pick ? { vmid: pick.vmid, ip: pick.ip, note: `From your naming rule (${s.rangeStart}-${s.rangeEnd}).` } : null
    },
  })
  return svc
}
export function setBackupsService(s: BackupsService | null, j?: JobStore): void { svc = s; if (j) store = j }

// ── scheduled restore tests ─────────────────────────────────────────────────

const rowId = (iid: string) => `setting:pbs-restore-test:${iid.replace(/[^a-z0-9]/gi, '').slice(0, 24)}`

export async function readSchedule(iid: string): Promise<TestSchedule> {
  const r = await wizardStore().get(rowId(iid))
  return { ...EMPTY_SCHEDULE, ...(r && r.kind === 'setting' ? (r.data as Partial<TestSchedule>) : {}) }
}
export async function saveSchedule(iid: string, raw: unknown): Promise<{ s?: TestSchedule; errors: string[] }> {
  const c = cleanSchedule(raw, await readSchedule(iid))
  if (c.s) await wizardStore().put({ id: rowId(iid), kind: 'setting', owner: 'system', data: c.s, expiresAt: null })
  return c
}

/** One pass: for every server with a schedule that is due and nothing running, start one test. */
export async function scheduleTick(now = new Date()): Promise<number> {
  if (!isUnlocked()) return 0
  let started = 0
  const b = backupsService()
  for (const m of await pbsService().instances.list()) {
    try {
      const s = await readSchedule(m.id)
      if (!due(s, now)) continue
      if ((await store.running()).some(j => j.instanceId === m.id)) continue
      const view = await b.view(m.id)
      const cl = view.clusters.find(c => c.clusterId === s.clusterId)
      if (!cl) continue
      const reading = await pbsService().reading(m.id)
      const jobs = await store.recent(m.id, 200)
      const g = nextToTest(reading.groups, cl.storages.map(x => ({ store: x.datastore, ns: x.ns })), testedMap(jobs))
      await wizardStore().put({ id: rowId(m.id), kind: 'setting', owner: 'system', data: { ...s, lastRunAt: now.toISOString() }, expiresAt: null })
      if (!g || !g.newest) continue
      const storage = cl.storages.find(x => x.datastore === g.store && x.ns === g.ns)?.storage
      if (!storage) continue
      await b.testBackup(m.id, null, { clusterId: s.clusterId, node: s.node, targetStorage: s.storage, storage, type: g.type, id: g.id, time: g.newest })
      started++
    } catch { /* one server's failure never stops the next */ }
  }
  return started
}

export function startBackupSchedule(prisma: unknown, log?: (m: string) => void): () => void {
  backupsService(prisma)
  void failOrphans(store).then(n => { if (n) log?.(`[pbs] ${n} interrupted job(s) marked failed`) }).catch(() => undefined)
  const t = setInterval(() => { void scheduleTick().catch(e => log?.(`[pbs] schedule: ${e?.message ?? e}`)) }, 15 * 60_000)
  t.unref?.()
  return () => clearInterval(t)
}
