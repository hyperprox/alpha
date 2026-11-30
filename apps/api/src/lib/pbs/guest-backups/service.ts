// =============================================================================
//  HyperProx — Proxmox Backup Server: backups from the cluster side (coverage, jobs, restores, restore tests)
//
//  Every change here goes through the cluster's own Proxmox API with HyperProx's own credentials, behind the same
//  gates as the rest of the plug-in: admin only, an in-page confirmation (the routes' role table), never an API
//  token (refused here again, by name), and an audit row for every attempt, refused or not. The backup server's
//  read-only token is only ever used to read, and is not widened.
// =============================================================================

import { hasRole, type Role } from '../../roles'
import { auditBy } from '../../http/request-actor'
import type { PbsReading } from '../parse'
import { coverageOf, deadIds, jobEnabled, listsByNumber, orphanGroups, type CoverGuest, type Orphan } from './plan'
import { BackupRefusal, permissionRefusal, loadCluster, kindOf, type Loaded, type Pve, type PbsIdentity } from './context'
import { addGuest, createJob, fixDeadIds, previewAdd, previewCreate, removeGuest } from './jobs'
import { startJob, type JobRec, type JobStore } from './jobstore'
import { restoreNew, restoreOver, listFiles, type Env, type NewParams, type OverParams, type Source, volidOf } from './restore'
import { runRestoreTest } from './test'

export interface Actor { sid: string; email: string; role: Role; token: string | null }

export interface BackupsDeps {
  clusters(): Array<{ id: string; name: string }>
  pve(clusterId: string): Pve
  /** The server's address and pinned fingerprint, and its reading (groups). Null when there is no such server. */
  server(iid: string): Promise<{ identity: PbsIdentity; name: string; reading(): Promise<PbsReading> } | null>
  jobs: JobStore
  audit(action: string, resource: string, details: Record<string, unknown>): Promise<void>
  /** The next free ID and address by the naming rule; null when no rule is saved. */
  suggest?(l: Loaded, node: string): Promise<{ vmid: number; ip: string | null; note: string } | null>
  env?: Partial<Env>
}

const KEEPERS = 20

export interface GuestRow {
  type: 'vm' | 'ct'; vmid: number; name: string; node: string; running: boolean; template: boolean; ha: boolean; bindMounts: boolean; isPbsServer: boolean
  jobs: Array<{ id: string; how: string; storage: string }>
  skipped: Array<{ id: string; why: string }>
  backedUp: boolean
  why: string | null
  last: { time: number; verify: string; count: number; size: number | null } | null
  lastTask: { ok: boolean; at: number | null; status: string } | null
}

export interface ClusterBackups {
  clusterId: string; cluster: string
  storages: Array<{ storage: string; datastore: string; ns: string }>
  backupStorages: Loaded['backupStorages']
  jobs: Array<{ id: string; enabled: boolean; schedule: string; storage: string; mode: string; compress: string; comment: string; vmid: string; all: boolean; pool: string | null; exclude: string; byNumber: boolean; nextRun: number | null; keep: string | null; targetsThisServer: boolean; guests: number }>
  guests: GuestRow[]
  dead: Array<{ jobId: string; vmid: number }>
  problems: Array<{ code: string; words: string; fix?: string }>
  nodes: Array<{ node: string; online: boolean }>
}

export class BackupsService {
  private hits = new Map<string, number[]>()
  constructor(private d: BackupsDeps) {}
  private env(): Env { return { pve: undefined as never, ...this.d.env } as Env }

  private guard(actor: Actor): void {
    if (actor.token) throw new BackupRefusal('token_forbidden', 'API tokens can never change backups: a signed-in person confirms it on the page.', 403)
    if (!hasRole(actor.role, 'admin')) throw new BackupRefusal('forbidden', 'Changing backups needs the admin role.', 403)
  }
  private limit(actor: Actor, bucket: string, per: number): void {
    const key = `${actor.sid}:${bucket}`, now = Date.now()
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < 60_000)
    if (recent.length >= per) { this.hits.set(key, recent); throw new BackupRefusal('rate_limited', 'Too many of these in a minute; wait a moment.', 429) }
    recent.push(now); this.hits.set(key, recent)
  }
  private async audit(iid: string, actor: Actor | null, d: Record<string, unknown>): Promise<void> {
    await this.d.audit('pbs.backups', `pbs:${iid.replace(/[^a-z0-9]/gi, '').slice(0, 20)}`, { ...auditBy(actor ? actor.email : 'system'), ...(actor?.token ? { via: `api:${actor.token}` } : {}), ...d })
  }

  private async serverOf(iid: string) {
    const s = await this.d.server(iid)
    if (!s) throw new BackupRefusal('no_instance', 'No such backup server.', 404)
    return s
  }

  /** The cluster this server backs up, loaded. Throws when the cluster has no storage pointing at the server. */
  async load(iid: string, clusterId: string): Promise<{ l: Loaded; pve: Pve; name: string; cluster: string }> {
    const s = await this.serverOf(iid)
    const c = this.d.clusters().find(x => x.id === clusterId)
    if (!c) throw new BackupRefusal('no_cluster', 'No such cluster.', 404)
    const pve = this.d.pve(clusterId)
    const l = await loadCluster(pve, s.identity)
    if (!l.mine.length) throw new BackupRefusal('not_backed_up_here', `${c.name} has no storage that points at ${s.name}.`, 404)
    return { l, pve, name: s.name, cluster: c.name }
  }

  // ── the coverage view (a read) ───────────────────────────────────────────

  async view(iid: string): Promise<{ clusters: ClusterBackups[]; orphans: Orphan[]; orphanNote: string | null }> {
    const s = await this.serverOf(iid)
    const reading = await s.reading()
    const out: ClusterBackups[] = []
    const live = new Set<string>()
    for (const c of this.d.clusters()) {
      const pve = this.d.pve(c.id)
      let l: Loaded
      try { l = await loadCluster(pve, s.identity) } catch { continue }
      if (!l.mine.length) continue
      for (const g of l.guests) live.add(`${kindOf(g.type)}/${g.vmid}`)
      const places = l.mine.map(m => ({ store: m.datastore!, ns: m.namespace ?? '' }))
      const groups = reading.groups.filter(g => places.some(p => p.store === g.store && p.ns === g.ns))
      const tasks = await pve.fetchStrict<any[]>('/cluster/tasks').catch(() => [] as any[])
      const nodes = await pve.fetchStrict<any[]>('/nodes').catch(() => [] as any[])
      const guests: GuestRow[] = l.guests.map(g => {
        const k = kindOf(g.type)
        const cv = coverageOf(g, l.jobs, l.pools)
        const grp = groups.filter(x => x.type === k && x.id === String(g.vmid)).sort((a, b) => (b.newest ?? 0) - (a.newest ?? 0))[0]
        const t = (Array.isArray(tasks) ? tasks : []).filter(x => x?.type === 'vzdump' && String(x?.id) === String(g.vmid) && x?.endtime).sort((a, b) => Number(b.endtime) - Number(a.endtime))[0]
        const covered = cv.covered.length > 0
        return {
          type: k, vmid: g.vmid, name: g.name, node: g.node, running: g.running, template: g.template, ha: g.ha, bindMounts: g.bindMounts, isPbsServer: g.isPbsServer,
          jobs: cv.covered.map(x => ({ id: x.id, how: x.how, storage: x.storage })), skipped: cv.skipped, backedUp: covered,
          why: covered || g.template ? null : (cv.skipped[0]?.why ?? 'No backup job lists it.'),
          last: grp ? { time: grp.newest ?? 0, verify: grp.verify, count: grp.count, size: grp.size } : null,
          lastTask: t ? { ok: t.status === 'OK', at: Number(t.endtime) || null, status: String(t.status ?? '').slice(0, 120) } : null,
        }
      })
      const dead = deadIds(l.jobs, l.guests.map(g => g.vmid))
      const mineIds = new Set(l.mine.map(m => m.storage))
      const problems: ClusterBackups['problems'] = []
      if (dead.length) problems.push({ code: 'dead_ids', fix: 'dead_ids', words: `${dead.length} backup job entr${dead.length === 1 ? 'y lists' : 'ies list'} a guest that no longer exists (${dead.map(x => `${x.vmid} in ${x.jobId}`).join(', ')}). A dead ID fails the whole job on every node while every live guest still backs up.` })
      for (const g of guests) if (g.isPbsServer && g.jobs.some(j => mineIds.has(j.storage))) problems.push({ code: 'self_backup', words: `${g.name} (${g.vmid}) is the backup server and is in job ${g.jobs.filter(j => mineIds.has(j.storage)).map(j => j.id).join(', ')}, which writes to that same server. Backing a server up into itself stalls every other backup. Take it out, and give it a job that writes to a different storage.` })
      for (const g of guests) if (g.bindMounts && g.jobs.length) { const bad = g.jobs.filter(j => (l.jobs.find(x => x.id === j.id)?.mode ?? 'snapshot') === 'snapshot'); if (bad.length) problems.push({ code: 'bind_snapshot', words: `${g.name} (${g.vmid}) has a bind mount and is in snapshot-mode job ${bad.map(j => j.id).join(', ')}: a snapshot cannot include the mounted path. Use suspend or stop mode.` }) }
      const missing = guests.filter(g => !g.backedUp && !g.template)
      if (missing.length) problems.push({ code: 'not_backed_up', words: `${missing.length} guest${missing.length === 1 ? ' is' : 's are'} in no enabled backup job.` })
      out.push({
        clusterId: c.id, cluster: c.name,
        storages: l.mine.map(m => ({ storage: m.storage, datastore: m.datastore!, ns: m.namespace ?? '' })),
        backupStorages: l.backupStorages,
        jobs: l.jobs.map(j => ({
          id: j.id, enabled: jobEnabled(j), schedule: String(j.schedule ?? ''), storage: String(j.storage ?? ''), mode: String(j.mode ?? 'snapshot'), compress: String(j.compress ?? ''), comment: String(j.comment ?? '').slice(0, 100),
          vmid: String(j.vmid ?? ''), all: j.all === 1 || j.all === true, pool: j.pool ?? null, exclude: String(j.exclude ?? ''), byNumber: listsByNumber(j), nextRun: typeof j['next-run'] === 'number' ? j['next-run'] : null,
          keep: (j['prune-backups'] as string | undefined) ?? null, targetsThisServer: mineIds.has(String(j.storage)), guests: guests.filter(g => g.jobs.some(x => x.id === j.id)).length,
        })),
        guests, dead, problems,
        nodes: (Array.isArray(nodes) ? nodes : []).map(n => ({ node: String(n.node), online: n.status === 'online' })),
      })
    }
    const orphans = out.length ? orphanGroups(reading.groups.map(g => ({ store: g.store, ns: g.ns, type: g.type, id: g.id, count: g.count, size: g.size, newest: g.newest })), live) : []
    return { clusters: out, orphans, orphanNote: out.length ? 'A group counts as orphaned when no cluster HyperProx manages that uses this server has a guest with that number. If another cluster, not managed here, also writes to the same datastore, check that before deleting.' : null }
  }

  // ── jobs ─────────────────────────────────────────────────────────────────

  async previewAdd(iid: string, clusterId: string, jobId: string, vmid: number) {
    const { l, name } = await this.load(iid, clusterId)
    return previewAdd(l, jobId, vmid, name)
  }
  async previewCreate(iid: string, clusterId: string, input: unknown) {
    const { l, name } = await this.load(iid, clusterId)
    const p = previewCreate(l, input, name)
    return { errors: p.errors, verdicts: p.verdicts.map(v => ({ vmid: v.vmid, allowed: v.verdict.allowed, refusal: v.verdict.refusal ?? null, warnings: v.verdict.warnings })), job: p.job ?? null }
  }

  async addToJob(iid: string, actor: Actor, clusterId: string, jobId: string, vmid: number, acks: string[]) {
    return this.change(iid, actor, 'job.add', { clusterId, job: jobId, vmid }, async () => { const x = await this.load(iid, clusterId); return addGuest(x.pve, x.l, jobId, vmid, acks, x.name) })
  }
  async removeFromJob(iid: string, actor: Actor, clusterId: string, jobId: string, vmid: number, deleteIfEmpty: boolean) {
    return this.change(iid, actor, 'job.remove', { clusterId, job: jobId, vmid }, async () => { const x = await this.load(iid, clusterId); return removeGuest(x.pve, x.l, jobId, vmid, { deleteIfEmpty }) })
  }
  async createJob(iid: string, actor: Actor, clusterId: string, input: unknown, acks: string[]) {
    return this.change(iid, actor, 'job.create', { clusterId }, async () => { const x = await this.load(iid, clusterId); return createJob(x.pve, x.l, input, acks, x.name) })
  }
  async fixDead(iid: string, actor: Actor, clusterId: string) {
    return this.change(iid, actor, 'job.fix-dead', { clusterId }, async () => { const x = await this.load(iid, clusterId); return fixDeadIds(x.pve, x.l) })
  }

  private async change<T extends { ok: boolean; words: string }>(iid: string, actor: Actor, action: string, what: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
    try { this.guard(actor) } catch (e: any) { await this.audit(iid, actor, { action, ...what, result: `refused:${e.code}` }); throw e }
    this.limit(actor, 'change', 20)
    try {
      const r = await fn()
      await this.audit(iid, actor, { action, ...what, result: r.ok ? 'done' : 'not_confirmed' })
      return r
    } catch (e: any) {
      const perm = permissionRefusal(e)
      await this.audit(iid, actor, { action, ...what, result: e instanceof BackupRefusal ? `refused:${e.code}` : perm ? 'refused:proxmox_permission' : 'failed' })
      throw perm ?? e
    }
  }

  // ── restore ──────────────────────────────────────────────────────────────

  /** What the page proposes for a new guest: the next ID and address by the naming rule, and where it can go. */
  async restoreOptions(iid: string, clusterId: string, node: string | undefined) {
    const { l, pve } = await this.load(iid, clusterId)
    const nodes = await pve.fetchStrict<any[]>('/nodes').catch(() => [] as any[])
    const on = (Array.isArray(nodes) ? nodes : []).filter(n => n.status === 'online').map(n => String(n.node))
    const n = node && on.includes(node) ? node : on[0]
    let suggestion: Awaited<ReturnType<NonNullable<BackupsDeps['suggest']>>> = null
    if (this.d.suggest && n) suggestion = await this.d.suggest(l, n).catch(() => null)
    if (!suggestion) {
      const next = await pve.fetchStrict<string | number>('/cluster/nextid').catch(() => null)
      suggestion = next ? { vmid: Number(next), ip: null, note: 'No naming rule is saved, so this is the next free number and the network is left as it was.' } : null
    }
    const storages: Array<{ storage: string; node: string; content: string }> = []
    if (n) for (const s of await pve.fetchStrict<any[]>(`/nodes/${encodeURIComponent(n)}/storage?enabled=1`).catch(() => [])) if (s?.active !== 0) storages.push({ storage: String(s.storage), node: n, content: String(s.content ?? '') })
    return { nodes: on, node: n ?? null, suggestion, storages, pbsStorages: l.mine.map(m => m.storage) }
  }

  private source(l: Loaded, o: { storage?: unknown; type?: unknown; id?: unknown; time?: unknown }): Source {
    const type = o.type === 'ct' || o.type === 'vm' ? o.type : null
    const id = Number(o.id), time = Number(o.time)
    if (!type || !Number.isInteger(id) || !Number.isInteger(time) || typeof o.storage !== 'string') throw new BackupRefusal('bad_input', 'Name the snapshot (storage, type, id and time).')
    return { storage: o.storage, type, id, time }
  }

  private async track(iid: string, actor: Actor, action: string, title: string, steps: string[], what: Record<string, unknown>, run: Parameters<typeof startJob>[2]): Promise<JobRec> {
    await this.audit(iid, actor, { action, ...what, result: 'started' })
    return startJob(this.d.jobs, { instanceId: iid, action, title, by: actor.email, steps }, async c => {
      try { const r = await run(c); await this.audit(iid, actor, { action, ...what, result: 'done' }); return r }
      catch (e) { await this.audit(iid, actor, { action, ...what, result: 'failed' }); throw permissionRefusal(e) ?? e }
    })
  }

  async restoreAsNew(iid: string, actor: Actor, b: Record<string, unknown>): Promise<JobRec> {
    try { this.guard(actor) } catch (e: any) { await this.audit(iid, actor, { action: 'restore.new', result: `refused:${e.code}` }); throw e }
    this.limit(actor, 'restore', 4)
    const clusterId = String(b.clusterId ?? '')
    const { l, pve } = await this.load(iid, clusterId)
    const source = this.source(l, b)
    const p: NewParams = { source, node: String(b.node ?? ''), storage: String(b.targetStorage ?? ''), vmid: Number(b.newId), ip: typeof b.ip === 'string' && b.ip ? b.ip : null, disconnected: b.disconnected !== false, start: b.start === true }
    // Checked now so a bad request is refused at once, not as a failed job.
    const { validateNew } = await import('./restore')
    validateNew(l, p)
    const g = l.guests.find(x => x.vmid === source.id && kindOf(x.type) === source.type)
    if (!p.disconnected && b.ackClash !== true && g) throw new BackupRefusal('clash_unacknowledged', `With its network connected, the copy may clash with ${g.name} (${g.vmid}): the same hostname, and possibly the same address (a VM keeps its address inside the guest). Tick "I understand" to go ahead.`, 409)
    return this.track(iid, actor, 'restore.new', `Restore ${source.type}/${source.id} as ${p.vmid}`, ['Check the backup', 'Restore', 'Set it up as a copy', ...(p.start ? ['Start it'] : [])], { clusterId, source: `${source.type}/${source.id}@${source.time}`, newId: p.vmid, node: p.node, disconnected: p.disconnected }, c => restoreNew({ ...this.d.env, pve } as Env, c, l, p))
  }

  async restoreOverOriginal(iid: string, actor: Actor, b: Record<string, unknown>): Promise<JobRec> {
    try { this.guard(actor) } catch (e: any) { await this.audit(iid, actor, { action: 'restore.over', result: `refused:${e.code}` }); throw e }
    this.limit(actor, 'restore', 4)
    const clusterId = String(b.clusterId ?? '')
    const { l, pve } = await this.load(iid, clusterId)
    const source = this.source(l, b)
    const safety = b.safety === 'snapshot' || b.safety === 'backup' || b.safety === 'none' ? b.safety : 'backup'
    const p: OverParams = { source, node: String(b.node ?? ''), vmid: source.id, confirmName: String(b.confirmName ?? ''), safety, startAfter: b.startAfter !== false }
    try {
      const { validateOver } = await import('./restore')
      validateOver(l, p)
      if (safety === 'none' && b.ackNoSafety !== true) throw new BackupRefusal('no_safety_unacknowledged', 'Nothing of the current state would be kept. Tick the box to say you understand that, or choose to back it up first.', 409)
    } catch (e: any) { await this.audit(iid, actor, { action: 'restore.over', clusterId, vmid: source.id, result: `refused:${e.code ?? 'error'}` }); throw e }
    return this.track(iid, actor, 'restore.over', `Restore ${source.type}/${source.id} over the original`, ['Check the backup and the guest', 'Stop it', 'Keep the current state', 'Restore', 'Bring it back'], { clusterId, vmid: source.id, source: `${source.type}/${source.id}@${source.time}`, safety }, c => restoreOver({ ...this.d.env, pve } as Env, c, l, p))
  }

  async files(iid: string, clusterId: string, o: { storage?: unknown; type?: unknown; id?: unknown; time?: unknown; node?: unknown; path?: unknown }) {
    const { l, pve } = await this.load(iid, clusterId)
    return listFiles({ ...this.d.env, pve } as Env, l, this.source(l, o), String(o.node ?? ''), String(o.path ?? '/'))
  }

  /** Authorises one download (admin, in-page confirmation at the gate) and returns the Proxmox path to stream. */
  async downloadPath(iid: string, actor: Actor, clusterId: string, o: Record<string, unknown>, asTar: boolean) {
    try { this.guard(actor) } catch (e: any) { await this.audit(iid, actor, { action: 'files.download', result: `refused:${e.code}` }); throw e }
    this.limit(actor, 'download', 10)
    const { l } = await this.load(iid, clusterId)
    const s = this.source(l, o)
    if (!l.mine.some(m => m.storage === s.storage)) throw new BackupRefusal('bad_storage', 'Not a storage of this backup server.')
    const { downloadPath, cleanFilePath } = await import('./restore')
    const node = String(o.node ?? '')
    const path = cleanFilePath(o.path)
    await this.audit(iid, actor, { action: 'files.download', clusterId, source: `${s.type}/${s.id}@${s.time}`, path: path.slice(0, 200), result: 'started' })
    return { clusterId, pveUrl: downloadPath(s, node, path, asTar), filename: (path.split('/').filter(Boolean).pop() ?? `${s.type}-${s.id}`) + (asTar ? '.tar' : '') }
  }

  // ── restore test ─────────────────────────────────────────────────────────

  async testBackup(iid: string, actor: Actor | null, b: Record<string, unknown>): Promise<JobRec> {
    if (actor) { try { this.guard(actor) } catch (e: any) { await this.audit(iid, actor, { action: 'restore.test', result: `refused:${e.code}` }); throw e }; this.limit(actor, 'restore', 4) }
    const clusterId = String(b.clusterId ?? '')
    const { l, pve } = await this.load(iid, clusterId)
    const source = this.source(l, b)
    const node = String(b.node ?? '')
    const sg = await this.restoreOptions(iid, clusterId, node)
    if (!sg.suggestion) throw new BackupRefusal('no_id', 'No free number for the throwaway guest.')
    const runId = Math.random().toString(36).slice(2, 10)
    const p = { source, node, storage: String(b.targetStorage ?? ''), vmid: sg.suggestion.vmid, ip: null }
    const by = actor ?? null
    await this.audit(iid, by, { action: 'restore.test', clusterId, source: `${source.type}/${source.id}@${source.time}`, throwaway: p.vmid, result: 'started', scheduled: !actor })
    return startJob(this.d.jobs, { instanceId: iid, action: 'restore.test', title: `Test the backup of ${source.type}/${source.id}`, by: actor?.email ?? 'schedule', steps: ['Check the backup', 'Restore', 'Set it up as a copy', 'Boot it', 'Remove the throwaway'] },
      async c => {
        try { const r = await runRestoreTest({ ...this.d.env, pve } as Env, c, l, p, runId); await this.audit(iid, by, { action: 'restore.test', clusterId, vmid: source.id, result: 'done' }); return { ...r, source: `${source.type}/${source.id}`, at: source.time } }
        catch (e) { await this.audit(iid, by, { action: 'restore.test', clusterId, vmid: source.id, result: 'failed' }); throw e }
      })
  }

  async job(id: string): Promise<JobRec | null> { return this.d.jobs.get(id) }
  async recent(iid: string): Promise<JobRec[]> { return this.d.jobs.recent(iid, KEEPERS) }
}

export type { CoverGuest }
