// =============================================================================
//  HyperProx — Storage: space (the reading and the one action)
//
//  One reading answers "where did the space go, what is still being freed, and when will it run out": Ceph's numbers and a
//  look at CephFS from one node (a single read-only SSH session), the pool history from Prometheus, and each arr app's
//  recycle-bin setting. Every part can fail on its own and says so with its read time, so one missing source never blanks
//  the page. The one action is emptying an arr recycle bin; it deletes only the entries the person was shown, only inside
//  the folder the arr app names, and every step is audited. Production wiring: ./production.ts.
// =============================================================================

import {
  SPACE_SCRIPT, binEmptyScript, binReadScript, buildPools, buildProblems, buildTrend, cleanContainerPath, computePurge, fullnessSentence, fullLevel,
  joinGuestIo, json, listingId, parseActivity, parseBinReading, parseFolders, parseImages, parseTrash, pickRoot, ratiosOf, safeEntryName, sections,
  type BinReading, type Folder, type MountFolders, type GuestIo, type PoolActivity, type PoolSpace, type Problem, type Purge, type RbdImage, type Ratios, type Recovery, type Trend, type TrashItem, type Point,
} from './logic'
import { createHash } from 'node:crypto'

export class SpaceRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'SpaceRefusal' }
}

export interface ArrClient { get(path: string, timeoutMs?: number): Promise<any> }
export type ArrApp = 'sonarr' | 'radarr' | 'lidarr'
const ARR_API: Record<ArrApp, string> = { sonarr: '/api/v3', radarr: '/api/v3', lidarr: '/api/v1' }
const APP_NAME: Record<ArrApp, string> = { sonarr: 'Sonarr', radarr: 'Radarr', lidarr: 'Lidarr' }

export interface SpaceDeps {
  now(): number
  /** Run a script on a Ceph node (bash -s). `action` writes an audit row every time; a read at most every few minutes. */
  run(script: string, timeoutMs: number, purpose: 'read' | 'action'): Promise<{ code: number; output: string; node: string }>
  prom(query: string): Promise<any[]>
  promRange(query: string, fromMs: number, toMs: number, stepSec: number): Promise<Array<{ metric: Record<string, string>; values: Array<[number, string]> }>>
  arr(app: ArrApp): Promise<ArrClient | null>
  guests(): Promise<Map<number, { name: string; type: string }>>
  audit(action: string, details: Record<string, unknown>): Promise<void>
}

export interface Source { ok: boolean; at: number; error?: string }
export interface Bin {
  id: string; path: string; apps: Array<{ app: string; cleanupDays: number | null }>
  status: BinReading['status']; host?: string; bytes: number; files: number; oldest: number | null
  itemCount: number; more: boolean; odd: boolean; items: Array<{ name: string; bytes: number; modified: number | null }>
  canEmpty: boolean; why: string | null; listing: string; readAt: number
}
export interface SpaceReport {
  readAt: number; ratios: Ratios | null; pools: Array<PoolSpace & { sentence: string | null; level: string; trend: Trend | null }>
  purge: Purge[]; trash: TrashItem[]; bins: Bin[]; binsOff: string[]
  folders: MountFolders[]; foldersError: string | null; images: RbdImage[]
  activity: { pools: PoolActivity[]; guests: GuestIo[]; recovery: Recovery | null }
  problems: Problem[]
  sources: { ceph: Source; metrics: Source; arr: Source }
}

const CACHE_MS = 45_000
const GIB = 1024 ** 3
const fmtBytes = (b: number) => b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(1)} TB` : b >= GIB ? `${(b / GIB).toFixed(b >= 100 * GIB ? 0 : 1)} GB` : `${Math.round(b / 1024 ** 2)} MB`
const msg = (e: any) => String(e?.message ?? e).slice(0, 220)
const binId = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 10)

export class SpaceService {
  private cache: { at: number; report: SpaceReport } | null = null
  private inflight: Promise<SpaceReport> | null = null
  private emptying = false
  constructor(private d: SpaceDeps) {}

  forget(): void { this.cache = null }

  async read(force = false): Promise<SpaceReport> {
    const now = this.d.now()
    if (this.cache && now - this.cache.at < (force ? 8_000 : CACHE_MS)) return this.cache.report
    if (this.inflight) return this.inflight
    this.inflight = this.build().then(r => { this.cache = { at: this.d.now(), report: r }; return r }).finally(() => { this.inflight = null })
    return this.inflight
  }

  private async build(): Promise<SpaceReport> {
    const now = this.d.now()
    const ok = (): Source => ({ ok: true, at: now })
    const fail = (e: unknown): Source => ({ ok: false, at: now, error: msg(e) })
    const sources = { ceph: ok(), metrics: ok(), arr: ok() }

    const [cephP, binsP, metricsP] = [this.readCeph(), this.readBinsConfig(), this.readMetrics()]
    let sec: Record<string, string> = {}
    try { sec = await cephP } catch (e) { sources.ceph = fail(e) }
    const df = json(sec.df); const dump = json(sec.dump)
    if (sources.ceph.ok && (!df || !dump)) sources.ceph = fail('Ceph did not answer on that node.')

    const ratios = dump ? ratiosOf(dump) : null
    const pools = df && dump ? buildPools({ df, dump, rules: json(sec.rules), osdDf: json(sec.osddf) }) : []
    const guests = await this.d.guests().catch(() => new Map<number, { name: string; type: string }>())
    const folders = parseFolders(sec)
    const dataPool = pools.filter(p => p.kind === 'cephfs' && !/meta/i.test(p.name)).sort((a, b) => b.stored - a.stored)[0] ?? null

    let metrics: Awaited<typeof metricsP> | null = null
    try { metrics = await metricsP } catch (e) { sources.metrics = fail(e) }
    const trends = new Map<number, Trend>()
    for (const p of pools) { const pts = metrics?.stored.get(p.id); if (pts) trends.set(p.id, buildTrend(p, pts, now)) }

    const purge: Purge[] = []
    for (const k of Object.keys(sec)) {
      if (!k.startsWith('purge:')) continue
      const fs = k.slice(6)
      const pq = json<any>(sec[k])?.purge_queue ?? {}
      const cache = json<any>(sec[`cache:${fs}`])?.mds_cache ?? {}
      const root = folders.find(f => !f.error)?.bytes ?? null
      purge.push(computePurge({
        fs, poolStored: dataPool?.stored ?? null, rootBytes: root, history: dataPool ? metrics?.recent.get(dataPool.id) ?? [] : [],
        queued: Number(pq.pq_item_in_journal) || 0, opsRunning: Number(pq.pq_executing_ops) || 0,
        strays: (Number(cache.num_strays) || 0) + (Number(cache.num_strays_enqueuing) || 0), now,
      }))
    }

    const act = parseActivity(json(sec.stats))
    const bins = await binsP.then(async cfg => { sources.arr = cfg.error ? fail(cfg.error) : ok(); return this.readBins(cfg.groups, sources.ceph.ok) }).catch(e => { sources.arr = fail(e); return [] as Bin[] })
    const binsOff = (await binsP.catch(() => ({ off: [] as string[] }))).off
    const trash = parseTrash(sec)

    const poolRows = pools.map(p => ({ ...p, sentence: ratios ? fullnessSentence(p, ratios) : null, level: p.fullest && ratios ? fullLevel(p.fullest.percent, ratios) : 'ok', trend: trends.get(p.id) ?? null }))
    const problems = ratios ? buildProblems({ ratios, pools, trends: [...trends.values()], purge, bins, trash, fmt: fmtBytes }) : []
    return {
      readAt: now, ratios, pools: poolRows, purge, trash, bins, binsOff, folders, foldersError: !sources.ceph.ok ? null : 'nomount' in sec ? 'CephFS is not mounted on the node HyperProx reads from, so folder sizes cannot be shown.' : folders.length === 0 ? 'No CephFS file system was found on that node.' : folders.every(f => f.error) ? folders[0].error! : null, images: parseImages(sec, guests),
      activity: { pools: act.pools, guests: metrics?.guestIo ?? [], recovery: sources.ceph.ok ? act.recovery : null }, problems, sources,
    }
  }

  private async readCeph(): Promise<Record<string, string>> {
    const r = await this.d.run(SPACE_SCRIPT, 120_000, 'read')
    if (r.code !== 0 && !r.output.includes('@@df')) throw new Error(`The read on ${r.node} failed (exit ${r.code}).`)
    return sections(r.output)
  }

  private async readMetrics() {
    const now = this.d.now()
    const week = await this.d.promRange('max by (pool_id) (ceph_pool_stored)', now - 14 * 86_400_000, now, 3600)
    const recent = await this.d.promRange('max by (pool_id) (ceph_pool_stored)', now - 12 * 3600_000, now, 120).catch(() => [])
    const pts = (rows: typeof week) => new Map<number, Point[]>(rows.map(r => [Number(r.metric.pool_id), r.values.map(([t, v]) => ({ t: t * 1000, v: Number(v) })).filter(p => Number.isFinite(p.v))]))
    const [rd, wr, info] = await Promise.all([
      this.d.prom('topk(8, max by (id) (rate(pve_disk_read_bytes_total[5m])))').catch(() => []),
      this.d.prom('topk(8, max by (id) (rate(pve_disk_written_bytes_total[5m])))').catch(() => []),
      this.d.prom('max by (id, name, type) (pve_guest_info)').catch(() => []),
    ])
    return { stored: pts(week), recent: pts(recent), guestIo: joinGuestIo(rd, wr, info).slice(0, 6) }
  }

  // ── recycle bins ───────────────────────────────────────────────────────────

  private async readBinsConfig(): Promise<{ groups: Map<string, { apps: Array<{ app: ArrApp; days: number | null }>; roots: string[] }>; off: string[]; error?: string }> {
    const groups = new Map<string, { apps: Array<{ app: ArrApp; days: number | null }>; roots: string[] }>()
    const off: string[] = []; let reached = 0; const errors: string[] = []
    for (const app of ['sonarr', 'radarr', 'lidarr'] as ArrApp[]) {
      const c = await this.d.arr(app).catch(() => null)
      if (!c) continue
      try {
        const [mm, roots] = await Promise.all([c.get(`${ARR_API[app]}/config/mediamanagement`, 8_000), c.get(`${ARR_API[app]}/rootfolder`, 8_000)])
        reached++
        const raw = typeof mm?.recycleBin === 'string' ? mm.recycleBin.trim() : ''
        if (!raw) { off.push(APP_NAME[app]); continue }
        const path = cleanContainerPath(raw)
        if (!path) { errors.push(`${APP_NAME[app]}'s recycle bin path is not one HyperProx can read safely.`); continue }
        const days = Number.isFinite(Number(mm.recycleBinCleanupDays)) ? Number(mm.recycleBinCleanupDays) : null
        const g = groups.get(path) ?? { apps: [], roots: [] }
        g.apps.push({ app, days }); for (const r of Array.isArray(roots) ? roots : []) if (typeof r?.path === 'string') g.roots.push(r.path)
        groups.set(path, g)
      } catch (e) { errors.push(`${APP_NAME[app]} did not answer: ${msg(e)}`) }
    }
    return { groups, off, error: reached === 0 && errors.length === 0 ? 'The Arr Stack plug-in is not connected, or HyperProx is locked.' : errors[0] }
  }

  private async readBins(groups: Map<string, { apps: Array<{ app: ArrApp; days: number | null }>; roots: string[] }>, cephUp: boolean): Promise<Bin[]> {
    const out: Bin[] = []
    for (const [path, g] of groups) {
      const apps = g.apps.map(a => ({ app: APP_NAME[a.app], cleanupDays: a.days }))
      const base: Bin = { id: binId(path), path, apps, status: 'unreadable', bytes: 0, files: 0, oldest: null, itemCount: 0, more: false, odd: false, items: [], canEmpty: false, why: null, listing: '', readAt: this.d.now() }
      const pick = pickRoot(path, g.roots)
      if (!pick) { out.push({ ...base, status: 'unmapped', why: 'None of the app\'s library folders share a parent with the bin, so HyperProx cannot tell where it is on the nodes.' }); continue }
      if (!cephUp) { out.push({ ...base, why: 'The nodes could not be read just now.' }); continue }
      try {
        const r = await this.d.run(binReadScript(path, pick.prefix, pick.root), 60_000, 'read')
        const b = parseBinReading(r.output)
        const names = b.items.map(i => i.name)
        const why = b.status === 'unmapped' ? 'This bin is not on a CephFS folder HyperProx can match to the app\'s library.'
          : b.status === 'unsafe' ? 'The bin is, or sits behind, a link. HyperProx will not empty it.'
          : b.status === 'unreadable' ? 'The bin could not be read.'
          : b.odd ? 'Some names in the bin contain line breaks or tabs; empty it by hand.'
          : b.more ? 'The bin has too many entries to list; empty it in the app.'
          : !names.every(safeEntryName) ? 'A name in the bin is not one HyperProx will delete.' : null
        out.push({ ...base, status: b.status, host: b.host, bytes: b.bytes, files: b.files, oldest: b.oldest, itemCount: b.items.length, more: b.more, odd: b.odd,
          items: [...b.items].sort((x, y) => y.bytes - x.bytes).slice(0, 60), listing: listingId(names), why,
          canEmpty: b.status === 'ok' && !why && b.items.length > 0 })
      } catch (e) { out.push({ ...base, why: msg(e) }) }
    }
    return out
  }

  /**
   * Empty one bin. `binId` and `listing` come from the page's last reading; both are checked against a fresh one. Only the
   * entries named in the fresh listing are removed, so anything that arrived since is kept and the person is asked again.
   */
  async emptyBin(id: string, listing: string, by: string): Promise<{ deleted: number; freedBytes: number; remaining: number; path: string }> {
    if (this.emptying) throw new SpaceRefusal(409, 'busy', 'A bin is being emptied right now. Wait for it to finish.')
    this.emptying = true
    try {
      const cfg = await this.readBinsConfig()
      const entry = [...cfg.groups].find(([p]) => binId(p) === id)
      if (!entry) throw new SpaceRefusal(404, 'not_found', 'That recycle bin is not set in Sonarr, Radarr or Lidarr any more.')
      const [path, g] = entry
      const pick = pickRoot(path, g.roots)
      if (!pick) throw new SpaceRefusal(409, 'unmapped', 'HyperProx cannot tell where this bin is on the nodes.')
      const before = parseBinReading((await this.d.run(binReadScript(path, pick.prefix, pick.root), 60_000, 'action')).output)
      if (before.status !== 'ok') throw new SpaceRefusal(409, 'not_emptyable', 'HyperProx will not empty this bin: it could not be matched safely to a folder on the nodes.')
      if (before.odd || before.more) throw new SpaceRefusal(409, 'not_emptyable', 'This bin has entries HyperProx will not delete. Empty it in the app.')
      const names = before.items.map(i => i.name)
      if (!names.every(safeEntryName)) throw new SpaceRefusal(409, 'not_emptyable', 'A name in this bin is not one HyperProx will delete.')
      if (!names.length) return { deleted: 0, freedBytes: 0, remaining: 0, path }
      if (listingId(names) !== listing) throw new SpaceRefusal(409, 'changed', 'The bin changed since you looked at it. Review what is in it now.')
      await this.d.audit('storage.bin.empty', { path, host: before.host, entries: names.length, bytes: before.bytes, by, step: 'start' })
      const r = await this.d.run(binEmptyScript(path, pick.prefix, pick.root, names), 20 * 60_000, 'action')
      const deleted = Number(/^DELETED (\d+)/m.exec(r.output)?.[1] ?? 0)
      const after = parseBinReading((await this.d.run(binReadScript(path, pick.prefix, pick.root), 60_000, 'action').catch(() => ({ output: '' } as any))).output)
      const remaining = after.status === 'ok' ? after.items.length : -1
      await this.d.audit('storage.bin.empty', { path, host: before.host, entries: names.length, deleted, remaining, bytes: before.bytes, by, step: 'done' })
      this.forget()
      return { deleted, freedBytes: before.bytes, remaining, path }
    } finally { this.emptying = false }
  }
}

export const _test = { binId }
