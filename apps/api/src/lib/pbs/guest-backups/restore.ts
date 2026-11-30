// =============================================================================
//  HyperProx — Proxmox Backup Server: restoring a guest
//
//  Three ways, all through the cluster's own Proxmox API with HyperProx's own credentials (the backup server's
//  read-only token is never widened for this):
//    restoreNew   a new guest: new ID (and, for a container, address) from the naming rule, a node and storage chosen
//                 by the person, and by default its network disconnected (link_down) before it ever starts;
//    restoreOver  over the original: its name typed, HA stopped through the HA API, the current state kept first;
//    files        browse the backup and download chosen files (Proxmox's file-restore).
//  Each restore is a tracked job (jobstore.ts) with live output, and every step is read back.
// =============================================================================

import { BackupRefusal, form, kindOf, NODE_OK, seg, sidOf, type Loaded, type Pve } from './context'
import { type JobCtx } from './jobstore'
import { hasBindMounts } from './plan'

export const TEST_TAG = 'hpx-restore-test'
export const RESTORE_TAG = 'hpx-restored'

export interface Env { pve: Pve; sleep?: (ms: number) => Promise<void>; pollMs?: number; now?: () => number }
export const nowOf = (e: Env): number => (e.now ? e.now() : Date.now())
const sleepOf = (e: Env) => e.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))

// ── pure helpers ────────────────────────────────────────────────────────────

export const iso = (t: number): string => new Date(t * 1000).toISOString().replace('.000Z', 'Z')
/** The volume id Proxmox uses for a snapshot on a PBS storage. */
export const volidOf = (storage: string, type: 'vm' | 'ct', id: number | string, time: number): string => `${storage}:backup/${type}/${id}/${iso(time)}`

/** Every netN of a config with link_down=1 (the guest has a NIC but no link). */
export function linkDownNets(config: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(config)) if (/^net\d+$/.test(k) && typeof v === 'string') out[k] = /(?:^|,)link_down=/.test(v) ? v.replace(/link_down=\d/, 'link_down=1') : `${v},link_down=1`
  return out
}
export const allLinkDown = (config: Record<string, unknown>): boolean => {
  const nets = Object.entries(config).filter(([k, v]) => /^net\d+$/.test(k) && typeof v === 'string')
  return nets.every(([, v]) => /(?:^|,)link_down=1/.test(String(v)))
}
/** A container's net0 with a new static address (the prefix is kept); DHCP and "manual" are left alone. Null when nothing was changed. */
export function withContainerIp(net: string, cidr: string): string | null {
  const m = /(?:^|,)ip=([^,]+)/.exec(net)
  if (!m || m[1] === 'dhcp' || m[1] === 'manual' || m[1] === 'dhcp6') return null
  return net.replace(/(^|,)ip=[^,]+/, `$1ip=${cidr}`)
}
export const withTag = (tags: unknown, tag: string): string => [...new Set(String(tags ?? '').split(/[;,\s]+/).filter(Boolean).concat(tag))].join(';')
export const hasTag = (tags: unknown, tag: string): boolean => String(tags ?? '').split(/[;,\s]+/).includes(tag)
export const rootStorage = (config: Record<string, unknown>): string | null => /^([A-Za-z0-9][A-Za-z0-9_.-]*):/.exec(String(config.rootfs ?? ''))?.[1] ?? null
export const nameOf = (config: Record<string, unknown> | null, vmid: number): string => String(config?.hostname ?? config?.name ?? vmid)

// ── tasks ───────────────────────────────────────────────────────────────────

export async function waitTask(env: Env, c: JobCtx, node: string, upid: unknown, o: { timeoutMs?: number; what: string }): Promise<void> {
  if (typeof upid !== 'string' || !upid.startsWith('UPID:') || !NODE_OK.test(node)) throw new Error(`Proxmox did not start the task for ${o.what}.`)
  const sleep = sleepOf(env)
  const end = nowOf(env) + (o.timeoutMs ?? 3 * 3600_000)
  let from = 0
  for (;;) {
    const log = await env.pve.fetchStrict<Array<{ n: number; t: string }>>(`/nodes/${seg(node)}/tasks/${seg(upid)}/log?start=${from}&limit=200`).catch(() => [])
    for (const l of Array.isArray(log) ? log : []) { c.log(l.t); from = Math.max(from, l.n) }
    const st = await env.pve.fetchStrict<any>(`/nodes/${seg(node)}/tasks/${seg(upid)}/status`)
    if (st?.status === 'stopped') {
      if (st.exitstatus !== 'OK') throw new Error(`${o.what} failed: ${String(st.exitstatus ?? 'unknown').slice(0, 200)}`)
      return
    }
    await c.flush(false)
    if (nowOf(env) > end) throw new Error(`${o.what} did not finish in time (the task is still on Proxmox: ${upid}).`)
    await sleep(env.pollMs ?? 2000)
  }
}

async function statusOf(env: Env, node: string, type: string, vmid: number): Promise<any> {
  return env.pve.fetchStrict<any>(`/nodes/${seg(node)}/${type}/${vmid}/status/current`)
}

async function waitStatus(env: Env, node: string, type: string, vmid: number, want: 'running' | 'stopped', ms: number): Promise<boolean> {
  const sleep = sleepOf(env), end = nowOf(env) + ms
  for (;;) {
    const s = await statusOf(env, node, type, vmid).catch(() => null)
    if (s?.status === want) return true
    if (nowOf(env) > end) return false
    await sleep(env.pollMs ?? 2000)
  }
}

// ── the snapshot to restore ─────────────────────────────────────────────────

export interface Source { storage: string; type: 'vm' | 'ct'; id: number; time: number }

/** The snapshot must be listed on the cluster's storage right now (a read-back before anything is touched). */
export async function checkSource(env: Env, l: Loaded, s: Source, node: string): Promise<string> {
  if (!l.mine.some(m => m.storage === s.storage)) throw new BackupRefusal('bad_storage', `${s.storage} is not a storage of this backup server.`)
  const volid = volidOf(s.storage, s.type, s.id, s.time)
  const rows = await env.pve.fetchStrict<any[]>(`/nodes/${seg(node)}/storage/${seg(s.storage)}/content?content=backup&vmid=${s.id}`)
  if (!(Array.isArray(rows) ? rows : []).some(r => r?.volid === volid)) throw new BackupRefusal('no_snapshot', `That backup (${volid}) is not listed on ${s.storage}. It may have been pruned; reload the timeline.`, 404)
  return volid
}

// ── restore as a new guest ──────────────────────────────────────────────────

export interface NewParams {
  source: Source; node: string; storage: string; vmid: number
  /** Static address (CIDR) for a container, from the naming rule; null leaves the network as it was. */
  ip?: string | null
  /** Default true: every NIC gets link_down=1 before the guest first starts. */
  disconnected: boolean
  start: boolean
  /** Added to the guest's tags, and the guard that lets a throwaway be destroyed again. */
  tag?: string
  note?: string
}

export function validateNew(l: Loaded, p: NewParams): void {
  if (!NODE_OK.test(p.node)) throw new BackupRefusal('bad_node', 'Choose a node.')
  if (!Number.isInteger(p.vmid) || p.vmid < 100 || p.vmid > 999_999_999) throw new BackupRefusal('bad_id', 'Give the new guest a number of 100 or more.')
  if (l.guests.some(g => g.vmid === p.vmid)) throw new BackupRefusal('id_taken', `${p.vmid} is already a guest in this cluster. Choose another number.`, 409)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(p.storage)) throw new BackupRefusal('bad_storage', 'Choose a storage for the disks.')
  if (p.ip && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(p.ip)) throw new BackupRefusal('bad_ip', 'The address looks wrong (use 192.0.2.10/24).')
  if (!p.disconnected && !p.ip && p.source.type === 'ct') { /* allowed: the person was warned on the page */ }
}

export async function restoreNew(env: Env, c: JobCtx, l: Loaded, p: NewParams): Promise<Record<string, unknown>> {
  const type = p.source.type === 'ct' ? 'lxc' : 'qemu'
  await c.step('Check the backup')
  validateNew(l, p)
  const volid = await checkSource(env, l, p.source, p.node)
  await c.done('Check the backup', `${volid} is listed; ${p.vmid} is free.`)

  await c.step('Restore')
  const upid = await env.pve.fetchStrict<string>(`/nodes/${seg(p.node)}/${type}`, 'POST',
    type === 'lxc' ? form({ vmid: p.vmid, ostemplate: volid, restore: true, storage: p.storage, unique: true, start: false })
      : form({ vmid: p.vmid, archive: volid, storage: p.storage, unique: true, start: false }))
  await waitTask(env, c, p.node, upid, { what: 'The restore' })
  await c.done('Restore', `${p.vmid} was restored from ${iso(p.source.time)}.`)

  await c.step('Set it up as a copy')
  const base = `/nodes/${seg(p.node)}/${type}/${p.vmid}/config`
  let conf = await env.pve.fetchStrict<Record<string, unknown>>(base)
  const set: Record<string, string | number> = { onboot: 0, tags: withTag(conf.tags, p.tag ?? RESTORE_TAG) }
  if (p.note) set.description = `${String(conf.description ?? '').trim()}\n${p.note}`.trim().slice(0, 4000)
  const notes: string[] = []
  if (type === 'lxc' && p.ip && typeof conf.net0 === 'string') {
    const n = withContainerIp(conf.net0, p.ip)
    if (n) { set.net0 = n; notes.push(`net0 address ${p.ip}`) }
  }
  if (p.disconnected) { Object.assign(set, linkDownNets({ ...conf, ...(set.net0 ? { net0: set.net0 } : {}) })); notes.push('every network link down') }
  await env.pve.fetchStrict(base, 'PUT', form(set))
  conf = await env.pve.fetchStrict<Record<string, unknown>>(base)
  if (p.disconnected && !allLinkDown(conf)) throw new Error(`${p.vmid} was restored, but its network is NOT disconnected after the change, so it was not started. Disconnect it by hand before starting it.`)
  if (String(conf.onboot ?? 0) !== '0') throw new Error(`${p.vmid} still starts at boot after the change; it was not started.`)
  await c.done('Set it up as a copy', `Read back: ${notes.join(', ') || 'no network change'}, does not start at boot.`)

  let running = false
  if (p.start) {
    await c.step('Start it')
    const up = await env.pve.fetchStrict<string>(`/nodes/${seg(p.node)}/${type}/${p.vmid}/status/start`, 'POST')
    await waitTask(env, c, p.node, up, { what: 'The start', timeoutMs: 300_000 }).catch(async e => { throw e })
    running = await waitStatus(env, p.node, type, p.vmid, 'running', 60_000)
    if (!running) throw new Error(`${p.vmid} did not reach running.`)
    await c.done('Start it', p.disconnected ? 'It is running with its network disconnected.' : 'It is running.')
  } else await c.log('Left stopped.')
  return { vmid: p.vmid, node: p.node, type, running, disconnected: p.disconnected, ip: p.ip ?? null }
}

// ── restore over the original ───────────────────────────────────────────────

export interface OverParams {
  source: Source; node: string; vmid: number; confirmName: string
  /** What to keep of the current state: a Proxmox snapshot, a backup to this server, or nothing (acknowledged). */
  safety: 'snapshot' | 'backup' | 'none'
  startAfter: boolean
}

export function validateOver(l: Loaded, p: OverParams): { name: string; type: 'lxc' | 'qemu' } {
  const g = l.guests.find(x => x.vmid === p.vmid)
  if (!g) throw new BackupRefusal('no_guest', `No guest ${p.vmid} in this cluster. Restore it as a new guest instead.`, 404)
  if (g.template) throw new BackupRefusal('template', 'That guest is a template.')
  if (kindOf(g.type) !== p.source.type || p.source.id !== p.vmid) throw new BackupRefusal('mismatch', `That backup is of ${p.source.type}/${p.source.id}, not of ${kindOf(g.type)}/${p.vmid}.`)
  if (g.isPbsServer) throw new BackupRefusal('self_restore', `${g.name} is the backup server itself: restoring over it would delete the very server the backup is being read from. Restore it as a new guest, or from the backup server's own console.`, 409)
  const name = nameOf(l.configs.get(p.vmid) ?? null, p.vmid)
  if (String(p.confirmName ?? '') !== name) throw new BackupRefusal('confirm', `Type the guest's name exactly (${name}) to restore over it.`, 428)
  if (p.node !== g.node) throw new BackupRefusal('bad_node', `${name} is on ${g.node}, not ${p.node}.`)
  return { name, type: g.type }
}

export async function restoreOver(env: Env, c: JobCtx, l: Loaded, p: OverParams): Promise<Record<string, unknown>> {
  const { name, type } = validateOver(l, p)
  const sid = sidOf({ type, vmid: p.vmid })
  const conf0 = (await env.pve.fetchStrict<Record<string, unknown>>(`/nodes/${seg(p.node)}/${type}/${p.vmid}/config`)) ?? {}
  const base = `/nodes/${seg(p.node)}/${type}/${p.vmid}`
  await c.step('Check the backup and the guest')
  if (conf0.lock) throw new Error(`${name} is locked (${String(conf0.lock)}): something else is working on it. Try again when that finishes.`)
  const tasks = await env.pve.fetchStrict<any[]>('/cluster/tasks').catch(() => null)
  if (!Array.isArray(tasks)) throw new Error('The cluster task list could not be read, so HyperProx cannot tell whether a backup of this guest is running. Nothing was changed.')
  if (tasks.some(t => t?.type === 'vzdump' && !t?.endtime && (String(t?.id ?? '') === '' || String(t?.id) === String(p.vmid)))) throw new Error('A backup is running. Nothing is restored over a guest while a backup might be reading it; try again when it ends.')
  const volid = await checkSource(env, l, p.source, p.node)
  const bind = type === 'lxc' && hasBindMounts(conf0)
  if (p.safety === 'snapshot' && bind) throw new BackupRefusal('no_snapshot_possible', `${name} has a bind mount, so Proxmox cannot snapshot it. Choose "back it up first" or acknowledge that nothing of the current state is kept.`, 409)
  await c.done('Check the backup and the guest', `${volid} is listed; ${name} is not locked and no backup is running.`)

  const ha = l.ha.get(sid) ?? null
  const wasRunning = (await statusOf(env, p.node, type, p.vmid)).status === 'running'
  await c.step('Stop it', ha ? `${sid} is HA-managed: HA is told to stop it.` : undefined)
  if (ha) {
    await env.pve.fetchStrict(`/cluster/ha/resources/${seg(sid)}`, 'PUT', form({ state: 'stopped' }))
    if (!(await waitStatus(env, p.node, type, p.vmid, 'stopped', 180_000))) throw new Error(`HA did not stop ${name} in time. Nothing was changed; HA is set to stopped: set it back to started if you do not go on.`)
  } else if (wasRunning) {
    const up = await env.pve.fetchStrict<string>(`${base}/status/shutdown`, 'POST', form({ timeout: 60, forceStop: true }))
    await waitTask(env, c, p.node, up, { what: 'The shutdown', timeoutMs: 240_000 })
  }
  await c.done('Stop it', `${name} is stopped (HA state was ${ha ?? 'not managed'}; it ${wasRunning ? 'was running' : 'was stopped'}).`)

  let kept = 'nothing of the current state'
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)
  if (p.safety === 'snapshot') {
    await c.step('Keep the current state')
    const sn = `pre-restore-${stamp}`
    const up = await env.pve.fetchStrict<string>(`${base}/snapshot`, 'POST', form({ snapname: sn, description: 'before a restore by HyperProx' }))
    await waitTask(env, c, p.node, up, { what: 'The snapshot' })
    const list = await env.pve.fetchStrict<any[]>(`${base}/snapshot`)
    if (!list.some(s => s?.name === sn)) throw new Error('The safety snapshot is not listed after it was made, so nothing was restored.')
    kept = `snapshot ${sn} (read back; a restore over the guest may remove it, so it is a quick undo only until then)`
    await c.done('Keep the current state', kept)
  } else if (p.safety === 'backup') {
    await c.step('Keep the current state')
    const target = l.mine[0]?.storage
    if (!target) throw new Error('No storage of this backup server to write the safety backup to.')
    const up = await env.pve.fetchStrict<string>(`/nodes/${seg(p.node)}/vzdump`, 'POST', form({ vmid: p.vmid, storage: target, mode: 'stop', 'notes-template': 'Before a restore by HyperProx ({{guestname}})' }))
    await waitTask(env, c, p.node, up, { what: 'The safety backup' })
    kept = `a new backup of the current state on ${target}`
    await c.done('Keep the current state', kept)
  } else await c.done('Keep the current state', 'Nothing of the current state is kept (acknowledged).', 'skipped')

  await c.step('Restore')
  const storage = type === 'lxc' ? rootStorage(conf0) ?? l.mine[0]?.storage : undefined
  const upid = await env.pve.fetchStrict<string>(`/nodes/${seg(p.node)}/${type}`, 'POST',
    type === 'lxc' ? form({ vmid: p.vmid, ostemplate: volid, restore: true, force: true, storage, start: false }) : form({ vmid: p.vmid, archive: volid, force: true, start: false }))
  await waitTask(env, c, p.node, upid, { what: 'The restore' })
  await c.done('Restore', `${name} was restored from ${iso(p.source.time)}.`)

  await c.step('Bring it back')
  const after = await env.pve.fetchStrict<Record<string, unknown>>(`${base}/config`)
  if (nameOf(after, p.vmid) !== name) throw new Error(`The restored guest is called ${nameOf(after, p.vmid)}, not ${name}. Check it.`)
  let up = false
  if (ha) {
    await env.pve.fetchStrict(`/cluster/ha/resources/${seg(sid)}`, 'PUT', form({ state: ha === 'stopped' || !p.startAfter ? 'stopped' : 'started' }))
    if (ha !== 'stopped' && p.startAfter) up = await waitStatus(env, p.node, type, p.vmid, 'running', 180_000)
  } else if (wasRunning && p.startAfter) {
    const st = await env.pve.fetchStrict<string>(`${base}/status/start`, 'POST')
    await waitTask(env, c, p.node, st, { what: 'The start', timeoutMs: 300_000 })
    up = await waitStatus(env, p.node, type, p.vmid, 'running', 60_000)
  }
  await c.done('Bring it back', up ? `${name} is running again${ha ? ' (HA started it)' : ''}.` : `${name} is stopped${ha ? ` (HA state ${ha === 'stopped' || !p.startAfter ? 'stopped' : 'started'}; it is not running yet)` : ''}.`)
  return { vmid: p.vmid, node: p.node, type, running: up, kept }
}

// ── single files ────────────────────────────────────────────────────────────

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
export interface FileRow { name: string; path: string; type: 'dir' | 'file' | 'link' | 'other'; size: number | null; mtime: number | null }

/** The base64 file path Proxmox returned, decoded; never trusted beyond display and being passed back. */
export function fileRows(raw: unknown): FileRow[] {
  return (Array.isArray(raw) ? raw : []).slice(0, 2000).map((r: any) => {
    let path = ''
    // Proxmox answers inner paths without the leading slash ("root.pxar.didx/etc"): put it back.
    try { path = Buffer.from(String(r?.filepath ?? ''), 'base64').toString('utf8') } catch { path = '' }
    if (path && !path.startsWith('/')) path = `/${path}`
    const t = String(r?.type ?? '')
    return { name: String(r?.text ?? path.split('/').pop() ?? '').slice(0, 300), path, type: t === 'd' ? 'dir' : t === 'f' ? 'file' : t === 'l' ? 'link' : 'other', size: Number.isFinite(Number(r?.size)) ? Number(r.size) : null, mtime: Number.isFinite(Number(r?.mtime)) ? Number(r.mtime) : null } as FileRow
  }).filter(r => r.path.startsWith('/') || r.path === '')
}

export const cleanFilePath = (p: unknown): string => {
  const s = String(p ?? '/')
  if (s.length > 4096 || /[\u0000]/.test(s)) throw new BackupRefusal('bad_path', 'That is not a path.')
  return s.startsWith('/') || s === '' ? s || '/' : `/${s}`
}

export async function listFiles(env: Env, l: Loaded, s: Source, node: string, path: string): Promise<FileRow[]> {
  if (!NODE_OK.test(node)) throw new BackupRefusal('bad_node', 'Choose a node.')
  const volid = volidOf(s.storage, s.type, s.id, s.time)
  if (!l.mine.some(m => m.storage === s.storage)) throw new BackupRefusal('bad_storage', `${s.storage} is not a storage of this backup server.`)
  const raw = await env.pve.fetchStrict<any[]>(`/nodes/${seg(node)}/storage/${seg(s.storage)}/file-restore/list?volume=${seg(volid)}&filepath=${seg(b64(cleanFilePath(path)))}`, 'GET', undefined, 120_000)
  return fileRows(raw)
}

/** The path Proxmox's download takes for a file: the Proxmox path of the volume and the base64 file path. */
export function downloadPath(s: Source, node: string, path: string, asTar: boolean): string {
  return `/nodes/${seg(node)}/storage/${seg(s.storage)}/file-restore/download?volume=${seg(volidOf(s.storage, s.type, s.id, s.time))}&filepath=${seg(b64(cleanFilePath(path)))}${asTar ? '&tar=1' : ''}`
}
