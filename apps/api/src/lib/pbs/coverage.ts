// =============================================================================
//  HyperProx — Proxmox Backup Server: which cluster guests have no backup here
//
//  Optional and read-only. For every cluster HyperProx already manages, its
//  storage list is read (GET /storage) and a `pbs` storage that points at this
//  server is found: by the certificate fingerprint Proxmox stores for it (the
//  same one HyperProx pinned), or by the same host and port. Then every guest
//  of that cluster (not templates) is compared with the backup groups in that
//  storage's datastore and namespace: a guest with no group at all has never
//  been backed up to this server. Where the cluster answers
//  /cluster/backup-info/not-backed-up, the guests no backup job covers are
//  listed too.
// =============================================================================

import { normaliseFingerprint } from '../clusters/tls-pin'
import type { PbsGroup } from './parse'

export interface PveStorage { storage: string; type: string; server?: string; port?: number | string; datastore?: string; namespace?: string; fingerprint?: string; disable?: number | boolean }
export interface PveGuest { vmid: number; name?: string; type: string; template?: number | boolean; node?: string }

export interface ClusterCoverage {
  clusterId: string
  cluster:   string
  /** The PVE storage ids that point at this server. */
  storages:  Array<{ storage: string; datastore: string; ns: string }>
  /** Guests with no snapshot group in any of those datastores/namespaces. */
  noGroup:   Array<{ vmid: number; name: string; type: 'vm' | 'ct' }>
  /** Guests no backup job includes (null: the cluster did not say). */
  notInJob:  Array<{ vmid: number; name: string; type: 'vm' | 'ct' }> | null
  /** Which node each guest runs on, keyed `ct/102` or `vm/110`, so a backup can be started from here. */
  nodes:     Record<string, string>
  /** The backup jobs that write to one of those storages and list their guests by number: the ones a guest can be added to. */
  jobs:      Array<{ id: string; storage: string; comment: string }>
  error?:    string
}

const hostKey = (h: string) => h.toLowerCase().replace(/^\[|\]$/g, '')

/** The cluster's PBS storages that point at the server at `url` with certificate `fingerprint`. */
export function matchingStorages(storages: PveStorage[], url: string, fingerprint: string | null): PveStorage[] {
  let host = '', port = 8007
  try { const u = new URL(url); host = hostKey(u.hostname); port = Number(u.port || 8007) } catch { return [] }
  const fp = fingerprint ? normaliseFingerprint(fingerprint) : null
  return (storages ?? []).filter(s => {
    if (s?.type !== 'pbs' || !s.datastore || s.disable) return false
    const sfp = s.fingerprint ? normaliseFingerprint(s.fingerprint) : null
    if (fp && sfp) return sfp === fp
    return !!s.server && hostKey(s.server) === host && Number(s.port || 8007) === port
  })
}

const kindOf = (t: string): 'vm' | 'ct' | null => (t === 'qemu' ? 'vm' : t === 'lxc' ? 'ct' : null)

const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/

/** Where each guest runs, keyed by kind and number. */
export function guestNodes(guests: PveGuest[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const g of guests ?? []) {
    const k = kindOf(g?.type)
    if (!k || g.template || !Number.isInteger(Number(g.vmid)) || typeof g.node !== 'string' || !NODE_NAME.test(g.node)) continue
    out[`${k}/${Number(g.vmid)}`] = g.node
  }
  return out
}

/** The jobs a guest can be added to: enabled, writing to one of these storages, listing guests by number (not "all" or a pool). */
export function jobsFor(jobs: any[], storages: PveStorage[]): ClusterCoverage['jobs'] {
  const ids = new Set(storages.map(s => s.storage))
  return (Array.isArray(jobs) ? jobs : [])
    .filter(j => j && typeof j.id === 'string' && ids.has(String(j.storage)) && !j.all && !j.pool && !j.exclude && Number(j.enabled ?? 1) !== 0 && String(j.vmid ?? '').trim() !== '')
    .map(j => ({ id: j.id, storage: String(j.storage), comment: String(j.comment ?? '').slice(0, 80) }))
}

/** Guests that have no group in the matched datastores and namespaces. */
export function guestsWithoutGroup(guests: PveGuest[], groups: PbsGroup[], storages: PveStorage[]): ClusterCoverage['noGroup'] {
  const places = storages.map(s => ({ store: s.datastore!, ns: s.namespace ?? '' }))
  const have = new Set(groups.filter(g => places.some(p => p.store === g.store && p.ns === g.ns)).map(g => `${g.type}/${g.id}`))
  return (guests ?? [])
    .filter(g => !g.template && kindOf(g.type) && Number.isInteger(Number(g.vmid)))
    .map(g => ({ vmid: Number(g.vmid), name: String(g.name ?? '').slice(0, 64), type: kindOf(g.type)! }))
    .filter(g => !have.has(`${g.type}/${g.vmid}`))
    .sort((a, b) => a.vmid - b.vmid)
}

export interface CoverageDeps {
  clusters(): Array<{ id: string; name: string }>
  /** A GET on that cluster's Proxmox API, resolving with `data`. */
  pve(clusterId: string, path: string): Promise<any>
}

export async function coverageFor(url: string, fingerprint: string | null, groups: PbsGroup[], d: CoverageDeps): Promise<ClusterCoverage[]> {
  const out: ClusterCoverage[] = []
  for (const c of d.clusters()) {
    let storages: PveStorage[]
    try { storages = matchingStorages(await d.pve(c.id, '/storage'), url, fingerprint) } catch { continue }
    if (!storages.length) continue
    const row: ClusterCoverage = { clusterId: c.id, cluster: c.name, storages: storages.map(s => ({ storage: s.storage, datastore: s.datastore!, ns: s.namespace ?? '' })), noGroup: [], notInJob: null, nodes: {}, jobs: [] }
    try {
      const guests = await d.pve(c.id, '/cluster/resources?type=vm')
      row.noGroup = guestsWithoutGroup(guests, groups, storages)
      row.nodes = guestNodes(guests)
    } catch { row.error = 'Its guest list could not be read.' }
    try { row.jobs = jobsFor(await d.pve(c.id, '/cluster/backup'), storages) } catch { row.jobs = [] }
    try {
      const nb = await d.pve(c.id, '/cluster/backup-info/not-backed-up')
      row.notInJob = Array.isArray(nb) ? nb.filter((g: any) => kindOf(g?.type)).map((g: any) => ({ vmid: Number(g.vmid), name: String(g.name ?? '').slice(0, 64), type: kindOf(g.type)! })) : null
    } catch { row.notInJob = null }
    out.push(row)
  }
  return out
}
