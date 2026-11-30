// =============================================================================
//  HyperProx — dashboard summaries
//
//  The small pieces of arithmetic behind the dashboard's numbers, kept apart
//  from the components so each can be tested without a browser. No imports:
//  the API's test runner loads this file directly.
// =============================================================================

/** Binary units with binary names. `formatBytes` in lib/utils divides by 1024 but prints "TB". */
export function formatBinary(bytes: number, decimals = 1): string {
  if (!bytes || !Number.isFinite(bytes)) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  const i = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.abs(bytes)) / Math.log(1024))))
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(decimals))} ${units[i]}`
}

// ── Storage ──────────────────────────────────────────────────────────────────

export interface StorageSummary { used: number; total: number; pct: number; count: number; fullest: { name: string; pct: number } | null }

/**
 * Capacity of the storages Proxmox itself manages (the sum of what Datacenter ->
 * Storage lists), as opposed to Ceph's raw device capacity.
 *
 * PVE reports every storage once per node. A shared one (Ceph pools, NFS, PBS)
 * is the same bytes seen from each node and counts once; a node-local one
 * (local, local-lvm) is different bytes on each node and counts per node. The
 * old code de-duplicated by name alone, so a cluster's five `local` disks
 * counted as one.
 */
export function summarizeStorage(storage: unknown): StorageSummary {
  let used = 0, total = 0
  let fullest: { name: string; pct: number } | null = null
  const counted = countedStorages(storage)
  for (const { s } of counted) {
    const t = Number(s.total)
    total += t
    used += Number(s.used) || 0
    // The biggest pool must not hide behind small ones: remember the fullest storage by name.
    const p = Math.round(((Number(s.used) || 0) / t) * 100)
    if (!fullest || p > fullest.pct) fullest = { name: s.storage, pct: p }
  }
  return { used, total, pct: total > 0 ? Math.round((used / total) * 100) : 0, count: counted.length, fullest }
}

/** Storage types that front a network device, so several Proxmox storages can be the same disk. */
const NETWORK_STORAGE_TYPES = new Set(['nfs', 'cifs', 'pbs'])

/** The storage plug-in name: the resource list says it in `plugintype` (its `type` is just "storage"), the node list in `type`. */
const storageKind = (s: any): string => String(s?.plugintype ?? s?.type ?? '')

/** Two figures are the same volume when total and used agree within half a percent of the total. */
function sameVolume(a: { total: number; used: number }, b: { total: number; used: number }): boolean {
  const t = Math.max(a.total, b.total) * 0.005
  return Math.abs(a.total - b.total) <= t && Math.abs(a.used - b.used) <= t
}

/**
 * The storages to count in any capacity total, from Proxmox's storage list. One helper for every page, so
 * they cannot disagree: inactive or disabled storages are skipped, a shared storage counts once (every node
 * lists it), a node-local one counts per node, and network storages (NFS, SMB, Backup Server) that report
 * the same total and used figures are one device seen through several storages and count once. The ones
 * folded into another are named in `alsoAs`, so a page can say so.
 */
export function countedStorages(storage: unknown): Array<{ s: any; key: string; alsoAs: string[] }> {
  const seen = new Set<string>()
  const out: Array<{ s: any; key: string; alsoAs: string[] }> = []
  for (const s of Array.isArray(storage) ? storage : []) {
    if (!s || typeof s.storage !== 'string') continue
    if (s.active === 0 || s.enabled === 0) continue
    if (!(Number(s.total) > 0)) continue
    const key = s.shared ? `shared:${s.storage}` : `${s.node ?? ''}:${s.storage}`
    if (seen.has(key)) continue
    seen.add(key)
    if (s.shared && NETWORK_STORAGE_TYPES.has(storageKind(s))) {
      const twin = out.find(o => o.s.shared && NETWORK_STORAGE_TYPES.has(storageKind(o.s))
        && sameVolume({ total: Number(o.s.total), used: Number(o.s.used) || 0 }, { total: Number(s.total), used: Number(s.used) || 0 }))
      if (twin) { twin.alsoAs.push(s.storage); continue }
    }
    out.push({ s, key, alsoAs: [] })
  }
  return out
}

// ── High availability ────────────────────────────────────────────────────────

export type HaSummary =
  | { state: 'ok'; services: number; started: number; stopped: number; wanted: number }
  | { state: 'unavailable' }

/**
 * Guests under HA, from /cluster/ha/status/current: one `service` entry per
 * resource. The dashboard used to count guests carrying a `hastate` field, but
 * the per-node guest lists Proxmox returns never include it (only
 * /cluster/resources does), so the count was always 0.
 *
 * An empty or missing list is "unavailable", not "zero": PVE answers a token
 * that lacks Sys.Audit on / with data:null, and a cluster that is reachable
 * always has at least its quorum entry. Zero HA guests is `ok` with services 0.
 */
export function summarizeHA(ha: unknown): HaSummary {
  if (!Array.isArray(ha) || ha.length === 0) return { state: 'unavailable' }
  const services = ha.filter(h => h && h.type === 'service')
  const stopped = services.filter(isDeliberatelyStopped).length
  return {
    state: 'ok',
    services: services.length,
    started: services.filter(h => h.crm_state === 'started').length,
    stopped,
    // What HA is asked to keep running: a guest someone stopped on purpose is not one of them.
    wanted: services.length - stopped,
  }
}

/** An HA resource whose desired state is stopped (or disabled): it is down because someone asked, not because it failed. */
export function isDeliberatelyStopped(h: { type?: string; crm_state?: string; request_state?: string } | null | undefined): boolean {
  if (!h || h.type !== 'service') return false
  const want = String(h.request_state ?? '').toLowerCase()
  if (want) return want === 'stopped' || want === 'disabled'
  const now = String(h.crm_state ?? '').toLowerCase()
  return now === 'stopped' || now === 'disabled'
}

/** Ceph's own health words in plain ones. The raw code stays available as a tooltip. */
export function cephHealthWord(status: string | null | undefined): string {
  switch (status) {
    case 'HEALTH_OK': return 'healthy'
    case 'HEALTH_WARN': return 'warning'
    case 'HEALTH_ERR': return 'error'
    default: return status ? status.replace(/^HEALTH_/, '').toLowerCase() : 'not read'
  }
}

// ── Power ────────────────────────────────────────────────────────────────────

export interface PowerLike { reporting: number; of: number; prometheusUnreachable?: boolean }

/** Whether the POWER tile has anything to show, and if not, the sentence that says why. */
export function powerStatus(power: PowerLike | null | undefined): { show: boolean; note?: string } {
  if (!power) return { show: false }
  if (power.reporting > 0) return { show: true }
  return {
    show: false,
    note: power.prometheusUnreachable
      ? 'Power: Prometheus is not answering, so no wattage can be read.'
      : 'Power: no node reports watts. Enable RAPL in node_exporter, or add an intel_gpu_top or nvidia_smi exporter to Prometheus.',
  }
}

// ── Services ─────────────────────────────────────────────────────────────────

export type ServiceState = 'connected' | 'unreachable' | 'not-configured'

/**
 * A pill state for any service payload, whichever channel it came from. The
 * live WebSocket feed predates `state` and sends only `connected`; for that
 * shape a service the last HTTP read called not-configured stays so, since a
 * missing credential does not heal itself between ticks.
 */
export function serviceState(info: { state?: ServiceState; connected?: boolean } | null | undefined, previous?: ServiceState): ServiceState {
  if (info?.state) return info.state
  if (info?.connected) return 'connected'
  return previous === 'not-configured' ? 'not-configured' : 'unreachable'
}

/** "27.2 of 44.4 TiB": one shared unit, chosen from the total, so a pair reads as a ratio. */
export function formatBinaryPair(used: number, total: number, decimals = 1): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  if (!total || !Number.isFinite(total)) return `${formatBinary(used, decimals)} of 0 B`
  const i = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(total) / Math.log(1024))))
  const div = Math.pow(1024, i)
  const n = (v: number) => parseFloat((v / div).toFixed(decimals))
  return `${n(used || 0)} of ${n(total)} ${units[i]}`
}
