// =============================================================================
//  HyperProx — Proxmox Backup Server: backup coverage and the safety rules (pure)
//
//  Which guests a cluster's backup jobs cover, why a guest is not covered, and what must be refused or warned about
//  before a guest is put into a job. Nothing here reads or changes anything: lib/pbs/guest-backups/service.ts does that
//  through the cluster's own Proxmox API, and every rule below is tested without a cluster.
// =============================================================================

export type GuestKind = 'lxc' | 'qemu'

export interface PveJob {
  id: string; enabled?: number | boolean; schedule?: string; storage?: string; mode?: string; compress?: string
  vmid?: string; all?: number | boolean; exclude?: string; pool?: string; node?: string; comment?: string
  'prune-backups'?: string; 'next-run'?: number; 'notification-mode'?: string; mailto?: string
}

export interface CoverGuest {
  type: GuestKind; vmid: number; name: string; node: string; running: boolean; template: boolean
  /** Does a container mount a host path (a bind mount)? */
  bindMounts: boolean
  /** Is it the backup server itself (its address is the server's)? */
  isPbsServer: boolean
  ha: boolean
}

export type CoverHow = 'listed' | 'all' | 'pool'

export interface Cover { id: string; how: CoverHow; storage: string; disabled: boolean }
export interface NotCovered { id: string; why: string }

const ids = (s: unknown): number[] => String(s ?? '').split(',').map(x => Number(x.trim())).filter(n => Number.isInteger(n) && n > 0)
const on = (v: unknown, dflt = false): boolean => (v === undefined || v === null ? dflt : v === true || v === 1 || v === '1')

export const jobIds = ids
export const jobEnabled = (j: PveJob): boolean => on(j.enabled, true)
/** Does the job list guests by number (the only kind a guest can be added to or taken out of)? */
export const listsByNumber = (j: PveJob): boolean => !on(j.all) && !j.pool && !j.exclude && String(j.vmid ?? '').trim() !== ''

/** Which of these jobs cover the guest, and which skip it on purpose (and why). `pools` maps a pool id to its guest ids. */
export function coverageOf(g: Pick<CoverGuest, 'vmid' | 'node'>, jobs: PveJob[], pools: Record<string, number[]> = {}): { covered: Cover[]; skipped: NotCovered[] } {
  const covered: Cover[] = [], skipped: NotCovered[] = []
  for (const j of jobs) {
    const storage = String(j.storage ?? '')
    const disabled = !jobEnabled(j)
    const here = !j.node || j.node === g.node
    let how: CoverHow | null = null
    if (on(j.all) || (j.exclude && !j.vmid && !j.pool)) {
      if (ids(j.exclude).includes(g.vmid)) { skipped.push({ id: j.id, why: `job ${j.id} backs up all guests but lists this one as excluded` }); continue }
      how = 'all'
    } else if (j.pool) {
      if (!(pools[j.pool] ?? []).includes(g.vmid)) continue
      how = 'pool'
    } else if (ids(j.vmid).includes(g.vmid)) how = 'listed'
    if (!how) continue
    if (!here) { skipped.push({ id: j.id, why: `job ${j.id} only runs on ${j.node}, and this guest is on ${g.node}` }); continue }
    if (disabled) { skipped.push({ id: j.id, why: `job ${j.id} lists it but is turned off` }); continue }
    covered.push({ id: j.id, how, storage, disabled })
  }
  return { covered, skipped }
}

/** The IDs that jobs list by number but the cluster does not have: a dead ID fails the whole job on every node. */
export function deadIds(jobs: PveJob[], liveIds: Iterable<number>): Array<{ jobId: string; vmid: number }> {
  const live = new Set(liveIds)
  const out: Array<{ jobId: string; vmid: number }> = []
  for (const j of jobs) for (const v of ids(j.vmid)) if (!live.has(v)) out.push({ jobId: j.id, vmid: v })
  for (const j of jobs) for (const v of ids(j.exclude)) if (!live.has(v) && on(j.all)) out.push({ jobId: j.id, vmid: v })
  return out
}

/** A container's bind mounts: an mpN whose source is a host path (not a storage volume). */
export function hasBindMounts(config: Record<string, unknown> | null | undefined): boolean {
  if (!config) return false
  return Object.entries(config).some(([k, v]) => /^mp\d+$/.test(k) && typeof v === 'string' && v.trim().startsWith('/'))
}

/** Every static address a guest's configuration names (container net, VM cloud-init). */
export function configIps(config: Record<string, unknown> | null | undefined): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(config ?? {})) {
    if (typeof v !== 'string' || !/^(net|ipconfig)\d+$/.test(k)) continue
    for (const m of v.matchAll(/(?:^|,)ip=([0-9.]+)(?:\/\d+)?/g)) out.push(m[1])
  }
  return out
}

export type Verdict = { allowed: boolean; refusal?: { code: string; words: string }; warnings: Array<{ code: string; words: string }>; needsMode?: 'suspend-or-stop' }

const MODE_WORDS = 'A container with a bind mount cannot be backed up in snapshot mode (the mounted host path is not part of a snapshot). Use suspend or stop mode in a job of its own, or take the bind mount out of the backup with backup=0.'

/**
 * Whether a guest may go into a job (an existing one, or one about to be made), and what to warn about.
 * `targetsThisPbs`: the job writes to a PBS storage that is the very server this page manages.
 */
export function addVerdict(g: CoverGuest, job: { storage: string; mode?: string }, o: { targetsThisPbs: boolean; targetIsPbs: boolean; pbsName?: string }): Verdict {
  const warnings: Verdict['warnings'] = []
  if (g.isPbsServer && o.targetsThisPbs) {
    return { allowed: false, warnings, refusal: { code: 'self_backup', words: `${g.name} (${g.vmid}) is the backup server itself, and job storage ${job.storage} writes to that same server. Backing a server up into itself stalls its own backup and every other guest queued behind it. Put it in a job that writes to a different storage (a file backup to a share), not to ${o.pbsName ?? 'this server'}.` } }
  }
  const mode = job.mode || 'snapshot'
  if (g.type === 'lxc' && g.bindMounts && mode === 'snapshot') {
    return { allowed: false, needsMode: 'suspend-or-stop', warnings, refusal: { code: 'bind_mount_snapshot', words: `${g.name} (${g.vmid}) has a bind mount. ${MODE_WORDS}` } }
  }
  if (g.template) return { allowed: false, warnings, refusal: { code: 'template', words: 'A template is not backed up by a job.' } }
  if (!g.running && o.targetIsPbs) warnings.push({ code: 'stopped', words: `${g.name} (${g.vmid}) is stopped. A stopped guest keeps no dirty bitmap, so every run reads its whole disk again, even when nothing changed. Back it up weekly rather than daily, or leave it out while it stays stopped.` })
  if (g.type === 'lxc' && g.bindMounts && mode !== 'snapshot') warnings.push({ code: 'bind_mount', words: `${g.name} has a bind mount: the mounted host path is not in the backup, and ${mode} mode ${mode === 'stop' ? 'shuts it down' : 'freezes it'} for the duration.` })
  if (g.ha && mode === 'stop') warnings.push({ code: 'ha_stop', words: `${g.name} is HA-managed and stop mode shuts it down during the backup; HA may restart it.` })
  return { allowed: true, warnings }
}

// ── creating a job ──────────────────────────────────────────────────────────

export interface NewJobInput {
  schedule?: unknown; storage?: unknown; mode?: unknown; compress?: unknown; vmids?: unknown; comment?: unknown
  keep?: unknown; notificationMode?: unknown; mailto?: unknown; enabled?: unknown; node?: unknown
}
export interface NewJob {
  schedule: string; storage: string; mode: 'snapshot' | 'suspend' | 'stop'; compress: string; vmids: number[]; comment: string
  keep: Record<string, number>; notificationMode: string; mailto: string; enabled: boolean
}
export const KEEP_FIELDS = ['keep-last', 'keep-hourly', 'keep-daily', 'keep-weekly', 'keep-monthly', 'keep-yearly'] as const
/** A systemd-style calendar event, the way Proxmox takes it: "02:00", "sun 01:00", "mon..fri 21:30", "*:0/15". Anything exotic is left to Proxmox to refuse. */
export const SCHEDULE_RE = /^[A-Za-z0-9 :*,./\-~]{1,80}$/

export function keepOf(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  for (const k of KEEP_FIELDS) { const n = Number(o[k]); if (Number.isInteger(n) && n > 0 && n <= 9999) out[k] = n }
  return out
}
export const keepString = (k: Record<string, number>): string => KEEP_FIELDS.filter(f => k[f]).map(f => `${f}=${k[f]}`).join(',')

/** Check the form. Errors are sentences for the person. */
export function cleanNewJob(i: NewJobInput): { job?: NewJob; errors: string[] } {
  const errors: string[] = []
  const schedule = String(i.schedule ?? '').trim()
  if (!SCHEDULE_RE.test(schedule)) errors.push('Give a schedule such as "02:00", "sun 01:00" or "mon..fri 21:30".')
  const storage = String(i.storage ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(storage)) errors.push('Choose where the backups are written.')
  const mode = String(i.mode ?? 'snapshot')
  if (mode !== 'snapshot' && mode !== 'suspend' && mode !== 'stop') errors.push('Mode is snapshot, suspend or stop.')
  const compress = String(i.compress ?? 'zstd')
  if (!['0', '1', 'gzip', 'lzo', 'zstd'].includes(compress)) errors.push('Compression is none, gzip, lzo or zstd.')
  const vmids = [...new Set((Array.isArray(i.vmids) ? i.vmids : []).map(Number))].filter(n => Number.isInteger(n) && n >= 100 && n <= 999_999_999)
  if (!vmids.length) errors.push('Choose at least one guest.')
  const nm = String(i.notificationMode ?? 'auto')
  if (!['auto', 'notification-system', 'legacy-sendmail', 'none'].includes(nm)) errors.push('Notifications are auto, notification system, mail or none.')
  const mailto = String(i.mailto ?? '').trim()
  if (mailto && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+(,[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+)*$/.test(mailto)) errors.push('Mail address looks wrong.')
  if (nm === 'legacy-sendmail' && !mailto) errors.push('Mail notifications need an address.')
  const comment = String(i.comment ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100)
  if (errors.length) return { errors }
  return { errors, job: { schedule, storage, mode: mode as NewJob['mode'], compress, vmids, comment, keep: keepOf(i.keep), notificationMode: nm, mailto, enabled: i.enabled !== false } }
}

// ── dead IDs and orphans ────────────────────────────────────────────────────

export interface GroupRow { store: string; ns: string; type: string; id: string; count: number; size: number | null; newest: number | null }
export interface Orphan { store: string; ns: string; type: 'vm' | 'ct'; id: string; count: number; size: number | null; newest: number | null }

/** Backup groups whose guest is no longer in any cluster this server backs up. Only vm and ct groups with a numeric id count. */
export function orphanGroups(groups: GroupRow[], liveKeys: Set<string>): Orphan[] {
  return groups
    .filter(g => (g.type === 'vm' || g.type === 'ct') && /^\d{1,9}$/.test(g.id) && !liveKeys.has(`${g.type}/${g.id}`))
    .map(g => ({ store: g.store, ns: g.ns, type: g.type as 'vm' | 'ct', id: g.id, count: g.count, size: g.size, newest: g.newest }))
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
}
