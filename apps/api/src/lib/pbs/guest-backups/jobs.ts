// =============================================================================
//  HyperProx — Proxmox Backup Server: adding guests to, and removing them from, the cluster's backup jobs
//
//  The change is made through the Proxmox API (/cluster/backup/<id>), never by editing jobs.cfg, and read back.
//  The safety rules in plan.ts run first: a refusal is final, a warning must be acknowledged by its code.
// =============================================================================

import { addVerdict, cleanNewJob, coverageOf, deadIds, jobEnabled, jobIds, keepString, listsByNumber, type NewJob, type Verdict } from './plan'
import { BackupRefusal, form, seg, type Loaded, type Pve } from './context'

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,63}$/
const jobPath = (id: string) => `/cluster/backup/${seg(id)}`

const guestOf = (l: Loaded, vmid: number) => {
  const g = l.guests.find(x => x.vmid === vmid)
  if (!g) throw new BackupRefusal('no_guest', `No guest ${vmid} in this cluster.`, 404)
  return g
}

const targetOf = (l: Loaded, storage: string) => {
  const s = l.backupStorages.find(x => x.storage === storage)
  if (!s) throw new BackupRefusal('bad_storage', `${storage} is not a storage that takes backups.`)
  return s
}

/** What would happen if this guest went into this job: used by the page before it asks, and again by the action. */
export function previewAdd(l: Loaded, jobId: string, vmid: number, pbsName?: string): { verdict: Verdict; job: { id: string; storage: string; mode: string; schedule: string }; already: boolean; error?: string } {
  const g = guestOf(l, vmid)
  const j = l.jobs.find(x => x.id === jobId)
  if (!j) throw new BackupRefusal('no_job', `No backup job ${jobId}.`, 404)
  const t = targetOf(l, String(j.storage))
  const v = addVerdict(g, { storage: t.storage, mode: j.mode }, { targetsThisPbs: t.mine, targetIsPbs: t.pbs, pbsName })
  const view = { id: j.id, storage: t.storage, mode: j.mode || 'snapshot', schedule: String(j.schedule ?? '') }
  if (!listsByNumber(j)) return { verdict: { ...v, allowed: false, refusal: { code: 'not_by_number', words: `Job ${j.id} does not list guests by number (it backs up all guests, a pool or all but some), so a guest cannot be added to it here.` } }, job: view, already: false }
  return { verdict: v, job: view, already: jobIds(j.vmid).includes(vmid) }
}

export async function addGuest(pve: Pve, l: Loaded, jobId: string, vmid: number, acks: string[], pbsName?: string): Promise<{ ok: boolean; words: string; warnings: string[] }> {
  if (!JOB_ID.test(jobId)) throw new BackupRefusal('no_job', 'That is not a backup job id.', 404)
  const p = previewAdd(l, jobId, vmid, pbsName)
  if (!p.verdict.allowed) throw new BackupRefusal(p.verdict.refusal!.code, p.verdict.refusal!.words, 409, { needsMode: p.verdict.needsMode })
  const open = p.verdict.warnings.filter(w => !acks.includes(w.code))
  if (open.length) throw new BackupRefusal('warning_unacknowledged', open.map(w => w.words).join(' '), 409, { warnings: open })
  if (p.already) return { ok: true, words: `${vmid} is already in job ${jobId}.`, warnings: [] }
  const j = l.jobs.find(x => x.id === jobId)!
  const next = [...jobIds(j.vmid), vmid]
  await pve.fetchStrict(jobPath(jobId), 'PUT', form({ vmid: next.join(',') }))
  const back = await pve.fetchStrict<any>(jobPath(jobId))
  const ok = jobIds(back?.vmid).includes(vmid)
  return { ok, words: ok ? `${vmid} is now in backup job ${jobId} (read back). It is backed up the next time that job runs.` : `${vmid} is still not in job ${jobId} after the change.`, warnings: p.verdict.warnings.map(w => w.code) }
}

export async function removeGuest(pve: Pve, l: Loaded, jobId: string, vmid: number, o: { deleteIfEmpty?: boolean } = {}): Promise<{ ok: boolean; words: string }> {
  if (!JOB_ID.test(jobId)) throw new BackupRefusal('no_job', 'That is not a backup job id.', 404)
  const j = l.jobs.find(x => x.id === jobId)
  if (!j) throw new BackupRefusal('no_job', `No backup job ${jobId}.`, 404)
  if (!listsByNumber(j)) throw new BackupRefusal('not_by_number', `Job ${jobId} does not list guests by number, so a guest cannot be taken out of it here. Add the guest to its exclude list in Proxmox.`)
  const ids = jobIds(j.vmid)
  if (!ids.includes(vmid)) return { ok: true, words: `${vmid} is not in job ${jobId}.` }
  const rest = ids.filter(v => v !== vmid)
  if (!rest.length) {
    if (!o.deleteIfEmpty) throw new BackupRefusal('last_guest', `${vmid} is the only guest in job ${jobId}. Taking it out would leave an empty job, so the job itself has to be deleted: confirm that to continue.`, 409, { lastGuest: true })
    await pve.fetchStrict(jobPath(jobId), 'DELETE')
    const after = await pve.fetchStrict<any[]>('/cluster/backup')
    const gone = !after.some(x => x.id === jobId)
    return { ok: gone, words: gone ? `${vmid} was the only guest in job ${jobId}, so the job was deleted (read back).` : `Job ${jobId} is still listed after the delete.` }
  }
  await pve.fetchStrict(jobPath(jobId), 'PUT', form({ vmid: rest.join(',') }))
  const back = await pve.fetchStrict<any>(jobPath(jobId))
  const ok = !jobIds(back?.vmid).includes(vmid)
  return { ok, words: ok ? `${vmid} is out of backup job ${jobId} (read back). Its existing backups stay until pruned.` : `${vmid} is still in job ${jobId} after the change.` }
}

/** Take every dead ID out of every job (a job that would be left empty is deleted), reading back. */
export async function fixDeadIds(pve: Pve, l: Loaded): Promise<{ ok: boolean; words: string; fixed: Array<{ jobId: string; vmid: number }> }> {
  const dead = deadIds(l.jobs, l.guests.map(g => g.vmid))
  if (!dead.length) return { ok: true, words: 'No job lists a guest that is gone.', fixed: [] }
  const byJob = new Map<string, number[]>()
  for (const d of dead) byJob.set(d.jobId, [...(byJob.get(d.jobId) ?? []), d.vmid])
  const notes: string[] = []
  for (const [id, gone] of byJob) {
    const j = l.jobs.find(x => x.id === id)!
    if (jobIds(j.vmid).length && !listsByNumber(j) && !j.exclude) continue
    if (j.exclude && (j.all === 1 || j.all === true)) {
      const keep = jobIds(j.exclude).filter(v => !gone.includes(v))
      await pve.fetchStrict(jobPath(id), 'PUT', form(keep.length ? { exclude: keep.join(',') } : { delete: 'exclude' }))
      notes.push(`took ${gone.join(', ')} out of the exclude list of ${id}`)
      continue
    }
    const keep = jobIds(j.vmid).filter(v => !gone.includes(v))
    if (!keep.length) { await pve.fetchStrict(jobPath(id), 'DELETE'); notes.push(`deleted job ${id} (it listed only gone guests: ${gone.join(', ')})`) }
    else { await pve.fetchStrict(jobPath(id), 'PUT', form({ vmid: keep.join(',') })); notes.push(`took ${gone.join(', ')} out of ${id}`) }
  }
  const after = await pve.fetchStrict<any[]>('/cluster/backup')
  const live = new Set(l.guests.map(g => g.vmid))
  const left = deadIds(after, live)
  return { ok: !left.length, words: left.length ? `Still listed after the change: ${left.map(d => `${d.vmid} in ${d.jobId}`).join(', ')}.` : `Backup jobs: ${notes.join('; ')} (read back).`, fixed: dead }
}

export interface CreateResult { ok: boolean; id: string | null; words: string; warnings: string[] }

/** Check a new job against every guest it names, without making it. */
export function previewCreate(l: Loaded, input: unknown, pbsName?: string): { job?: NewJob; errors: string[]; verdicts: Array<{ vmid: number; verdict: Verdict }> } {
  const c = cleanNewJob(input as any)
  if (!c.job) return { errors: c.errors, verdicts: [] }
  const t = l.backupStorages.find(x => x.storage === c.job!.storage)
  if (!t) return { errors: [`${c.job.storage} is not a storage that takes backups.`], verdicts: [] }
  const errors: string[] = []
  const verdicts = c.job.vmids.map(vmid => {
    const g = l.guests.find(x => x.vmid === vmid)
    if (!g) { errors.push(`No guest ${vmid} in this cluster.`); return { vmid, verdict: { allowed: false, warnings: [] } as Verdict } }
    return { vmid, verdict: addVerdict(g, { storage: t.storage, mode: c.job!.mode }, { targetsThisPbs: t.mine, targetIsPbs: t.pbs, pbsName }) }
  })
  for (const v of verdicts) if (!v.verdict.allowed && v.verdict.refusal) errors.push(v.verdict.refusal.words)
  return { job: c.job, errors, verdicts }
}

export async function createJob(pve: Pve, l: Loaded, input: unknown, acks: string[], pbsName?: string): Promise<CreateResult> {
  const p = previewCreate(l, input, pbsName)
  if (!p.job || p.errors.length) throw new BackupRefusal('bad_job', p.errors.join(' '), 422, { errors: p.errors })
  const open = p.verdicts.flatMap(v => v.verdict.warnings).filter(w => !acks.includes(w.code))
  if (open.length) throw new BackupRefusal('warning_unacknowledged', [...new Set(open.map(w => w.words))].join(' '), 409, { warnings: open })
  const j = p.job
  const before = new Set(l.jobs.map(x => x.id))
  await pve.fetchStrict('/cluster/backup', 'POST', form({
    schedule: j.schedule, storage: j.storage, mode: j.mode, compress: j.compress, vmid: j.vmids.join(','), enabled: j.enabled,
    comment: j.comment || undefined, 'prune-backups': keepString(j.keep) || undefined,
    'notification-mode': j.notificationMode === 'auto' ? undefined : j.notificationMode, mailto: j.mailto || undefined,
  }))
  const after = await pve.fetchStrict<any[]>('/cluster/backup')
  const made = after.find(x => !before.has(x.id) && x.storage === j.storage && jobIds(x.vmid).join(',') === j.vmids.join(','))
  return {
    ok: !!made, id: made?.id ?? null,
    words: made ? `Created backup job ${made.id}: ${j.schedule}, ${j.mode}, to ${j.storage}, ${j.vmids.length} guest(s) (read back).` : 'Proxmox accepted the job, but it is not listed afterwards.',
    warnings: [...new Set(p.verdicts.flatMap(v => v.verdict.warnings.map(w => w.code)))],
  }
}

export { coverageOf, jobEnabled }
