// =============================================================================
//  HyperProx — the Catalogue standard, point 3: a backup
//
//  A guest counts as backed up when Proxmox's own "not backed up" list does not name it. Making it so adds it to a
//  backup job HyperProx made for this (a list of guests, never an "all guests" job) or makes that job. The job's mode
//  follows the guest: a container with a bind mount cannot be snapshotted, so it goes in a "suspend" job; a machine
//  with a device passed through goes in a "stop" job (it is shut down for the copy); everything else is a snapshot.
//  Only jobs this feature made are ever edited; the person's own jobs are left alone.
// =============================================================================

export type BackupMode = 'snapshot' | 'suspend' | 'stop'

export interface PveLike {
  fetchStrict<T = any>(path: string, method?: string, body?: string): Promise<T>
}

/** Marks the jobs this feature owns, in the job's comment. */
export const JOB_COMMENT = 'HyperProx catalogue'
export const jobCommentFor = (mode: BackupMode) => `${JOB_COMMENT} (${mode})`
const SCHEDULE = '03:30'

const form = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]): [string, string] => [k, String(v)])).toString()

const isBindMount = (v: unknown) => typeof v === 'string' && /^\//.test(v.split(',')[0])

/** The mode that works for this guest's config, and why (for the plan). */
export function modeFor(type: 'lxc' | 'qemu', cfg: Record<string, any>): { mode: BackupMode; why: string } {
  if (type === 'qemu') {
    const passed = Object.keys(cfg).some(k => /^(hostpci|usb)\d+$/.test(k))
    return passed
      ? { mode: 'stop', why: 'it has a device passed through, so it is shut down for the copy and started again' }
      : { mode: 'snapshot', why: 'a virtual machine is copied live with no downtime' }
  }
  const binds = Object.keys(cfg).filter(k => /^mp\d+$/.test(k) && isBindMount(cfg[k]))
  return binds.length
    ? { mode: 'suspend', why: `it has a bind mount (${binds.join(', ')}), which cannot be snapshotted, so it is paused briefly for the copy` }
    : { mode: 'snapshot', why: 'a snapshot copy has no downtime' }
}

export interface BackupJobRow { id: string; vmid?: string; all?: number | boolean; pool?: string; mode?: string; comment?: string; enabled?: number | boolean; storage?: string; schedule?: string; 'repeat-missed'?: number }

const list = (v?: string) => String(v ?? '').split(',').map(s => s.trim()).filter(Boolean)

/** Is this guest named by Proxmox as not covered by any enabled job? */
export async function isBackedUp(pve: PveLike, vmid: number): Promise<boolean | null> {
  const rows = await pve.fetchStrict<any[]>('/cluster/backup-info/not-backed-up').catch(() => null)
  if (!Array.isArray(rows)) return null
  return !rows.some(r => Number(r.vmid) === vmid)
}

/** A storage that can hold backups, preferring one an existing job already uses. */
async function pickStorage(pve: PveLike, jobs: BackupJobRow[]): Promise<string | null> {
  const used = jobs.filter(j => j.storage).map(j => String(j.storage))
  if (used.length) {
    const count = new Map<string, number>()
    for (const s of used) count.set(s, (count.get(s) ?? 0) + 1)
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0]
  }
  const st = await pve.fetchStrict<any[]>('/storage').catch(() => [])
  const ok = (st ?? []).find(s => String(s.content ?? '').split(',').includes('backup'))
  return ok ? String(ok.storage) : null
}

export interface BackupPlan {
  mode: BackupMode
  why: string
  /** add: put the guest in this existing job. create: make the job. */
  action: 'add' | 'create'
  jobId?: string
  storage?: string
  summary: string
  errors: string[]
}

/** What setting a backup up would do, read-only. */
export async function planBackup(pve: PveLike, vmid: number, type: 'lxc' | 'qemu', node: string): Promise<BackupPlan> {
  const cfg = await pve.fetchStrict<Record<string, any>>(`/nodes/${encodeURIComponent(node)}/${type}/${vmid}/config`).catch(() => null)
  if (!cfg) return { mode: 'snapshot', why: '', action: 'create', summary: '', errors: [`Guest ${vmid} could not be read on ${node}.`] }
  if (String(cfg.template ?? '') === '1') return { mode: 'snapshot', why: '', action: 'create', summary: '', errors: [`Guest ${vmid} is a template.`] }
  const { mode, why } = modeFor(type, cfg)
  const jobs = (await pve.fetchStrict<BackupJobRow[]>('/cluster/backup').catch(() => [])) ?? []
  const mine = jobs.find(j => j.comment === jobCommentFor(mode) && !j.all && !j.pool)
  if (mine) {
    return { mode, why, action: 'add', jobId: mine.id, summary: `Add ${vmid} to the backup job "${mine.comment}" (${mode}${mine.schedule ? `, ${mine.schedule}` : ''}) because ${why}.`, errors: [] }
  }
  const storage = await pickStorage(pve, jobs)
  if (!storage) return { mode, why, action: 'create', summary: '', errors: ['No storage can hold backups. Add one first (Storage).'] }
  return { mode, why, action: 'create', storage, summary: `Make a backup job "${jobCommentFor(mode)}" (${mode}, every day at ${SCHEDULE}, to ${storage}) holding ${vmid}, because ${why}.`, errors: [] }
}

/** Do it, then read it back. Returns what happened in words. */
export async function applyBackup(pve: PveLike, vmid: number, type: 'lxc' | 'qemu', node: string): Promise<string> {
  const plan = await planBackup(pve, vmid, type, node)
  if (plan.errors.length) throw new Error(plan.errors.join(' '))
  const enc = encodeURIComponent
  if (plan.action === 'add') {
    const j = (await pve.fetchStrict<BackupJobRow[]>('/cluster/backup')).find(x => x.id === plan.jobId)
    if (!j || j.all || j.pool) throw new Error(`Backup job ${plan.jobId} is no longer a list of guests.`)
    const next = [...new Set([...list(j.vmid), String(vmid)])].sort((a, b) => Number(a) - Number(b))
    await pve.fetchStrict(`/cluster/backup/${enc(plan.jobId!)}`, 'PUT', form({ vmid: next.join(',') }))
  } else {
    await pve.fetchStrict('/cluster/backup', 'POST', form({
      vmid: String(vmid), mode: plan.mode, storage: plan.storage!, schedule: SCHEDULE, enabled: 1,
      comment: jobCommentFor(plan.mode), compress: 'zstd', 'repeat-missed': 1,
    }))
  }
  const after = (await pve.fetchStrict<BackupJobRow[]>('/cluster/backup')).find(j => j.comment === jobCommentFor(plan.mode) && list(j.vmid).includes(String(vmid)))
  if (!after) throw new Error('The backup job did not list the guest afterwards.')
  return `${vmid} is in the backup job "${after.comment}" (${plan.mode}), read back.`
}

/** Take a guest out of the jobs this feature made (a clean-up, so no dead id is left to fail a job on every node). */
export async function removeFromOwnJobs(pve: PveLike, vmid: number): Promise<string[]> {
  const jobs = (await pve.fetchStrict<BackupJobRow[]>('/cluster/backup').catch(() => [])) ?? []
  const done: string[] = []
  for (const j of jobs.filter(x => String(x.comment ?? '').startsWith(JOB_COMMENT) && list(x.vmid).includes(String(vmid)))) {
    const rest = list(j.vmid).filter(v => v !== String(vmid))
    if (rest.length) await pve.fetchStrict(`/cluster/backup/${encodeURIComponent(j.id)}`, 'PUT', form({ vmid: rest.join(',') }))
    else await pve.fetchStrict(`/cluster/backup/${encodeURIComponent(j.id)}`, 'DELETE')
    done.push(j.id)
  }
  return done
}
