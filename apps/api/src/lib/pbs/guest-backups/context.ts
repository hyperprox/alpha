// =============================================================================
//  HyperProx — Proxmox Backup Server: reading a cluster for backup coverage
//
//  Everything is read through the cluster's own Proxmox API with HyperProx's own credentials, never the backup
//  server's read-only token. Reads only; the changes are in jobs.ts and restore.ts.
// =============================================================================

import net from 'node:net'
import { matchingStorages, type PveStorage } from '../coverage'
import { configIps, hasBindMounts, type CoverGuest, type PveJob } from './plan'

/** The part of the Proxmox client these modules use (the real one, or a fake in tests). */
export interface Pve { fetchStrict<T>(path: string, method?: string, body?: string, timeoutMs?: number): Promise<T> }

export class BackupRefusal extends Error {
  constructor(public code: string, message: string, public status = 422, public extra: Record<string, unknown> = {}) { super(message); this.name = 'BackupRefusal' }
}

export const form = (p: Record<string, string | number | boolean | undefined>): string =>
  new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)] as [string, string])).toString()

export const NODE_OK = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/
export const seg = encodeURIComponent
export const kindOf = (t: string): 'vm' | 'ct' => (t === 'lxc' ? 'ct' : 'vm')
export const sidOf = (g: { type: string; vmid: number }): string => `${kindOf(g.type)}:${g.vmid}`

export interface Loaded {
  guests: CoverGuest[]
  configs: Map<number, Record<string, unknown> | null>
  jobs: PveJob[]
  storages: PveStorage[]
  /** The cluster's PBS storages that point at THIS server. */
  mine: PveStorage[]
  /** Every storage that takes backups. */
  backupStorages: Array<{ storage: string; type: string; pbs: boolean; mine: boolean }>
  pools: Record<string, number[]>
  ha: Map<string, string>
}

async function limited<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]) }
  }))
  return out
}

export interface PbsIdentity { url: string; fingerprint: string | null; resolve?: (host: string) => Promise<string[]> }

/** Which guest (if any) is the backup server: its address in the guest's configuration or, for a running VM, reported by its agent; or its host name. */
export async function findPbsGuest(pve: Pve, id: PbsIdentity, rows: Array<{ type: string; vmid: number; name: string; node: string; running: boolean }>, configs: Map<number, Record<string, unknown> | null>): Promise<number | null> {
  let host = ''
  try { host = new URL(id.url).hostname.replace(/^\[|\]$/g, '') } catch { return null }
  const addrs = new Set<string>(net.isIP(host) ? [host] : [])
  if (!net.isIP(host) && id.resolve) for (const a of await id.resolve(host).catch(() => [])) addrs.add(a)
  const first = host.split('.')[0].toLowerCase()
  const byName = !net.isIP(host) ? rows.filter(r => r.name.toLowerCase() === first) : []
  const byConfig = rows.filter(r => configIps(configs.get(r.vmid)).some(ip => addrs.has(ip)))
  if (byConfig.length === 1) return byConfig[0].vmid
  if (byName.length === 1 && !byConfig.length) return byName[0].vmid
  // A VM on DHCP: ask its guest agent (running VMs with no static address only).
  const open = rows.filter(r => r.type === 'qemu' && r.running && !configIps(configs.get(r.vmid)).length && NODE_OK.test(r.node))
  const hits = await limited(open, 4, async r => {
    try {
      const a = await pve.fetchStrict<any>(`/nodes/${seg(r.node)}/qemu/${r.vmid}/agent/network-get-interfaces`, 'GET', undefined, 6000)
      const ips = (a?.result ?? a ?? []).flatMap((i: any) => (i?.['ip-addresses'] ?? []).map((x: any) => String(x?.['ip-address'] ?? '')))
      return ips.some((ip: string) => addrs.has(ip)) ? r.vmid : null
    } catch { return null }
  })
  return hits.find(h => h !== null) ?? null
}

export async function loadCluster(pve: Pve, id: PbsIdentity): Promise<Loaded> {
  const [res, jobsRaw, storagesRaw, haRaw] = await Promise.all([
    pve.fetchStrict<any[]>('/cluster/resources?type=vm'),
    pve.fetchStrict<PveJob[]>('/cluster/backup'),
    pve.fetchStrict<any[]>('/storage'),
    pve.fetchStrict<any[]>('/cluster/ha/resources').catch(() => [] as any[]),
  ])
  const rows = (Array.isArray(res) ? res : []).filter(r => (r?.type === 'lxc' || r?.type === 'qemu') && Number.isInteger(Number(r.vmid)) && NODE_OK.test(String(r.node)))
    .map(r => ({ type: r.type as 'lxc' | 'qemu', vmid: Number(r.vmid), name: String(r.name ?? r.vmid).slice(0, 64), node: String(r.node), running: r.status === 'running', template: r.template === 1 }))
  const configs = new Map<number, Record<string, unknown> | null>()
  await limited(rows, 6, async r => {
    try { configs.set(r.vmid, await pve.fetchStrict<Record<string, unknown>>(`/nodes/${seg(r.node)}/${r.type}/${r.vmid}/config`, 'GET', undefined, 8000)) } catch { configs.set(r.vmid, null) }
  })
  const storages: PveStorage[] = Array.isArray(storagesRaw) ? storagesRaw : []
  const mine = matchingStorages(storages, id.url, id.fingerprint)
  const mineIds = new Set(mine.map(s => s.storage))
  const pbsServer = await findPbsGuest(pve, id, rows, configs)
  const ha = new Map<string, string>((Array.isArray(haRaw) ? haRaw : []).filter(r => typeof r?.sid === 'string').map(r => [String(r.sid), String(r.state ?? 'started')]))
  const guests: CoverGuest[] = rows.map(r => ({
    type: r.type, vmid: r.vmid, name: r.name, node: r.node, running: r.running, template: r.template,
    bindMounts: r.type === 'lxc' && hasBindMounts(configs.get(r.vmid)), isPbsServer: r.vmid === pbsServer, ha: ha.has(sidOf(r)),
  })).sort((a, b) => a.vmid - b.vmid)
  const jobs = (Array.isArray(jobsRaw) ? jobsRaw : []).filter(j => j && typeof j.id === 'string')
  const pools: Record<string, number[]> = {}
  for (const p of new Set(jobs.map(j => j.pool).filter((x): x is string => !!x))) {
    try { const d = await pve.fetchStrict<any>(`/pools/${seg(p)}`); pools[p] = (d?.members ?? []).map((m: any) => Number(m?.vmid)).filter(Number.isInteger) } catch { pools[p] = [] }
  }
  return {
    guests, configs, jobs, storages, mine, pools, ha,
    backupStorages: storages.filter(s => String(s.type) !== '' && String((s as any).content ?? '').split(',').includes('backup') && !s.disable)
      .map(s => ({ storage: s.storage, type: s.type, pbs: s.type === 'pbs', mine: mineIds.has(s.storage) })),
  }
}

/** The privileges HyperProx's own Proxmox token needs for these features (never granted by HyperProx itself). */
export const NEEDED_PRIVS = ['Sys.Modify', 'VM.Allocate', 'VM.Backup', 'VM.PowerMgmt', 'VM.Snapshot', 'VM.Config.Network', 'VM.Config.Options', 'Datastore.AllocateSpace', 'Datastore.Audit', 'Datastore.Backup'] as const

/** When Proxmox says "Permission check failed", say which privilege and the exact command an admin can run. */
export function permissionRefusal(e: unknown): BackupRefusal | null {
  const m = /Permission check failed \(([^)]*)\)/.exec(String((e as any)?.message ?? ''))
  if (!m) return null
  const privs = m[1].replace(/^(?:\/[^,]*,\s*)/, '').replace(/^.*?(?:Sys|VM|Datastore|Pool)\./, m2 => m2).trim()
  return new BackupRefusal('proxmox_permission', `HyperProx's Proxmox token needs ${privs || 'more privileges'} for this. HyperProx does not grant it. On a Proxmox node, as root: pveum role add HyperProxBackups --privs "${NEEDED_PRIVS.join(' ')}" && pveum acl modify / --tokens '<the token HyperProx uses, user@realm!name>' --roles HyperProxBackups`, 403, { needs: privs })
}
