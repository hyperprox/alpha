// =============================================================================
//  HyperProx — Templates: the cluster reads and writes
//
//  Everything here goes through Proxmox's own API (aplinfo, storage content,
//  download-url, qemu clone and template, the create calls). `Pve` is the slice
//  of the client used, so a test stands in for the cluster. Writes are checked
//  against a fresh read first; the routes have already had them confirmed.
// =============================================================================

import { CHECKSUM_LENGTH, ctTiles, guestsUsing, linkedClonesOf, parseVolid, progressOf, validateUrlDownload, type AplInfo, type CtTile, type TemplateKind, type UrlDownloadInput, type Volume } from './model'

export interface Pve {
  fetchStrict<T>(path: string, method?: string, body?: string, timeoutMs?: number): Promise<T>
}
const enc = encodeURIComponent
const form = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.append(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  return p.toString()
}
export { form as formBody }

export class TemplateRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export interface Target { node: string; storage: string; content: string[]; shared: boolean; freeGb: number; totalGb: number; active: boolean }

const wants = (s: Target, c: string) => s.content.includes(c)

/** Storages that take `content`, one row per usable (node, storage); a shared one is listed once, on its first node. */
export async function targets(pve: Pve, content: string): Promise<Target[]> {
  const nodes = (await pve.fetchStrict<any[]>('/nodes')) ?? []
  const out: Target[] = []
  const sharedSeen = new Set<string>()
  for (const n of nodes.filter(x => x?.status === 'online')) {
    const list = await pve.fetchStrict<any[]>(`/nodes/${enc(n.node)}/storage?content=${enc(content)}`).catch(() => [] as any[])
    for (const s of list ?? []) {
      const t: Target = {
        node: String(n.node), storage: String(s.storage), content: String(s.content ?? '').split(',').filter(Boolean), shared: Boolean(s.shared),
        freeGb: Math.floor(Number(s.avail ?? 0) / 1073741824), totalGb: Math.floor(Number(s.total ?? 0) / 1073741824), active: Boolean(s.active) && s.enabled !== 0,
      }
      if (!t.active || !wants(t, content)) continue
      if (t.shared) { if (sharedSeen.has(t.storage)) continue; sharedSeen.add(t.storage) }
      out.push(t)
    }
  }
  return out
}

export async function nodeArch(pve: Pve, node: string): Promise<string> {
  const st = await pve.fetchStrict<any>(`/nodes/${enc(node)}/status`)
  const m = String(st?.['current-kernel']?.machine ?? '')
  return m === 'aarch64' ? 'arm64' : m === 'x86_64' || !m ? 'amd64' : m
}

export async function availableCt(pve: Pve, node: string): Promise<CtTile[]> {
  const [list, arch] = await Promise.all([pve.fetchStrict<AplInfo[]>(`/nodes/${enc(node)}/aplinfo`), nodeArch(pve, node)])
  return ctTiles(list ?? [], arch)
}

interface GuestRow { vmid: number; name?: string; type: string; node: string; status?: string; template?: number; config: Record<string, unknown> | null }

export async function guestRows(pve: Pve, withConfig = true): Promise<GuestRow[]> {
  const res = ((await pve.fetchStrict<any[]>('/cluster/resources?type=vm')) ?? []).filter(r => r?.vmid && (r.type === 'lxc' || r.type === 'qemu'))
  const out: GuestRow[] = []
  for (let i = 0; i < res.length; i += 8) {
    out.push(...await Promise.all(res.slice(i, i + 8).map(async r => ({
      vmid: Number(r.vmid), name: r.name, type: r.type, node: String(r.node), status: r.status, template: r.template,
      config: withConfig ? await pve.fetchStrict<Record<string, unknown>>(`/nodes/${enc(r.node)}/${r.type}/${Number(r.vmid)}/config`).catch(() => null) : null,
    }))))
  }
  return out
}

/** What is downloaded, per storage, with the guests that still use each (ISOs). */
export async function listVolumes(pve: Pve, kind: TemplateKind): Promise<{ volumes: Volume[]; targets: Target[] }> {
  const ts = await targets(pve, kind)
  const guests = kind === 'iso' ? await guestRows(pve) : []
  const volumes: Volume[] = []
  for (const t of ts) {
    const items = await pve.fetchStrict<any[]>(`/nodes/${enc(t.node)}/storage/${enc(t.storage)}/content?content=${kind}`).catch(() => [] as any[])
    for (const c of items ?? []) {
      const p = parseVolid(c.volid)
      if (!p) continue
      volumes.push({ volid: c.volid, storage: t.storage, node: t.node, name: p.file, size: Number(c.size ?? 0), ctime: Number(c.ctime ?? 0), format: c.format, shared: t.shared, ...guestsUsing(c.volid, kind, guests) })
    }
  }
  return { volumes, targets: ts }
}

function target(ts: Target[], node: string, storage: string, kind: string): Target {
  const t = ts.find(x => x.storage === storage && (x.node === node || x.shared))
  if (!t) throw new TemplateRefusal(422, 'bad_target', `${storage} cannot hold ${kind} on ${node}. Pick a storage that lists it.`)
  return t
}

/** Download a container template from Proxmox's own list. Returns the task id. */
export async function downloadCt(pve: Pve, node: string, storage: string, template: string): Promise<string> {
  const ts = await targets(pve, 'vztmpl')
  target(ts, node, storage, 'container templates')
  const tile = (await availableCt(pve, node)).find(t => t.template === template)
  if (!tile) throw new TemplateRefusal(404, 'not_offered', `${template} is not on Proxmox's list for ${node} (or is built for another CPU).`)
  const have = await pve.fetchStrict<any[]>(`/nodes/${enc(node)}/storage/${enc(storage)}/content?content=vztmpl`)
  if ((have ?? []).some(c => c.volid === `${storage}:vztmpl/${template}`)) throw new TemplateRefusal(409, 'already_there', `${template} is already on ${storage}.`)
  return pve.fetchStrict<string>(`/nodes/${enc(node)}/aplinfo`, 'POST', form({ storage, template }))
}

/** What Proxmox says about a URL (size, name) before anything is downloaded. */
export async function probeUrl(pve: Pve, node: string, url: string): Promise<{ size?: number; filename?: string; mimetype?: string }> {
  return pve.fetchStrict(`/nodes/${enc(node)}/query-url-metadata?url=${enc(url)}&verify-certificates=1`)
}

/** Download an image or template from a URL, with the checksum checked by Proxmox. Returns the task id. */
export async function downloadUrl(pve: Pve, node: string, storage: string, kind: TemplateKind | 'import', input: UrlDownloadInput): Promise<{ upid: string; filename: string }> {
  const v = validateUrlDownload(kind === 'import' ? 'iso' : kind, kind === 'import' ? { ...input, filename: String(input.filename ?? '').replace(/\.qcow2$/, '.img') } : input)
  // An import image is a .qcow2 file; the iso rule only guards the characters.
  if (!v.value) throw new TemplateRefusal(422, 'bad_input', v.errors.join(' '))
  const filename = kind === 'import' ? String(input.filename) : v.value.filename
  target(await targets(pve, kind), node, storage, kind === 'iso' ? 'ISO images' : kind === 'import' ? 'disk images to import' : 'container templates')
  const upid = await pve.fetchStrict<string>(`/nodes/${enc(node)}/storage/${enc(storage)}/download-url`, 'POST', form({
    url: v.value.url, content: kind, filename, checksum: v.value.checksum, 'checksum-algorithm': v.value.algorithm, 'verify-certificates': 1,
  }))
  return { upid, filename }
}

export interface TaskView { status: string; exitstatus?: string; percent: number | null; log: string[] }

export async function taskView(pve: Pve, node: string, upid: string): Promise<TaskView> {
  if (!/^UPID:[A-Za-z0-9.-]+:[0-9A-Fa-f:]+:[^\s]*:$/.test(upid) && !/^UPID:/.test(upid)) throw new TemplateRefusal(400, 'bad_task', 'That is not a Proxmox task id.')
  const base = `/nodes/${enc(node)}/tasks/${enc(upid)}`
  const [st, log] = await Promise.all([pve.fetchStrict<any>(`${base}/status`), pve.fetchStrict<Array<{ t: string }>>(`${base}/log?start=0&limit=5000`).catch(() => [])])
  const lines = (log ?? []).map(l => String(l.t))
  return { status: String(st?.status ?? ''), exitstatus: st?.exitstatus, percent: progressOf(lines), log: lines.slice(-12) }
}

/** Delete a downloaded volume, refusing when a guest still uses it (where that can be seen). */
export async function deleteVolume(pve: Pve, node: string, volid: string, kind: TemplateKind): Promise<string> {
  const p = parseVolid(volid)
  if (!p || p.content !== kind) throw new TemplateRefusal(400, 'bad_volume', 'That is not a volume of this kind.')
  const { volumes } = await listVolumes(pve, kind)
  const v = volumes.find(x => x.volid === volid && (x.node === node || x.shared))
  if (!v) throw new TemplateRefusal(404, 'not_found', `${volid} is not on ${node}.`)
  if (v.usedBy.length) throw new TemplateRefusal(409, 'in_use', `${v.name} is still used by ${v.usedBy.join(', ')}. Detach it there first.`)
  if (!v.usageKnown && kind === 'iso') throw new TemplateRefusal(409, 'usage_unknown', 'Some guests could not be read, so HyperProx cannot tell whether this image is in use. Nothing was deleted.')
  return pve.fetchStrict<string>(`/nodes/${enc(v.node)}/storage/${enc(p.storage)}/content/${enc(volid)}`, 'DELETE')
}

// ── VM templates ─────────────────────────────────────────────────────────────

export interface VmTemplateView { vmid: number; name: string; node: string; cloudInit: boolean; cores: number; memoryMb: number; disks: string[]; clones: number[]; storage: string[] }

export async function listVmTemplates(pve: Pve): Promise<VmTemplateView[]> {
  const guests = await guestRows(pve)
  return guests.filter(g => g.type === 'qemu' && g.template === 1).map(g => {
    const c = g.config ?? {}
    const disks = Object.entries(c).filter(([k, v]) => /^(scsi|sata|virtio|ide)\d+$/.test(k) && typeof v === 'string' && !/media=cdrom|cloudinit/.test(v)).map(([, v]) => String(v))
    return {
      vmid: g.vmid, name: String(g.name ?? ''), node: g.node, cloudInit: Object.values(c).some(v => typeof v === 'string' && /cloudinit/.test(v)),
      cores: Number(c.cores ?? 1) * Number(c.sockets ?? 1), memoryMb: Number(c.memory ?? 0), disks, storage: [...new Set(disks.map(d => d.split(':')[0]))],
      clones: linkedClonesOf(g.vmid, guests),
    }
  }).sort((a, b) => a.vmid - b.vmid)
}

/** Turn a stopped VM into a template. One way: a template cannot be started again. */
export async function convertToTemplate(pve: Pve, vmid: number): Promise<string | null> {
  const guests = await guestRows(pve, false)
  const g = guests.find(x => x.vmid === vmid)
  if (!g) throw new TemplateRefusal(404, 'not_found', `No guest ${vmid}.`)
  if (g.type !== 'qemu') throw new TemplateRefusal(422, 'not_a_vm', `${vmid} is a container; this makes virtual machines into templates.`)
  if (g.template === 1) throw new TemplateRefusal(409, 'already', `VM ${vmid} is already a template.`)
  if (g.status !== 'stopped') throw new TemplateRefusal(409, 'running', `VM ${vmid} is ${g.status}. Shut it down first; a running machine cannot be made a template.`)
  const ha = await pve.fetchStrict<any[]>('/cluster/ha/resources').catch(() => [] as any[])
  if ((ha ?? []).some(r => r.sid === `vm:${vmid}`)) throw new TemplateRefusal(409, 'in_ha', `VM ${vmid} is managed by HA. Remove it from HA first.`)
  const r = await pve.fetchStrict<string | null>(`/nodes/${enc(g.node)}/qemu/${vmid}/template`, 'POST', '')
  if (typeof r === 'string' && r.startsWith('UPID:')) await waitTask(pve, g.node, r)
  const after = (await guestRows(pve, false)).find(x => x.vmid === vmid)
  if (after?.template !== 1) throw new TemplateRefusal(502, 'not_converted', `Proxmox did not report VM ${vmid} as a template afterwards.`)
  return g.node
}

export async function waitTask(pve: Pve, node: string, upid: string, timeoutMs = 30 * 60_000, onTick?: (t: TaskView) => void, sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))): Promise<void> {
  for (let waited = 0; ; waited += 2000) {
    const t = await taskView(pve, node, upid)
    onTick?.(t)
    if (t.status === 'stopped') {
      if (t.exitstatus === 'OK' || /^WARNINGS/.test(t.exitstatus ?? '')) return
      throw new Error(`Proxmox task failed (${t.exitstatus ?? 'unknown'})${t.log.length ? `: ${t.log.slice(-4).join(' / ')}` : ''}`)
    }
    if (waited >= timeoutMs) throw new Error(`Proxmox task still running after ${Math.round(timeoutMs / 60000)} minutes.`)
    await sleep(2000)
  }
}

export { CHECKSUM_LENGTH }
