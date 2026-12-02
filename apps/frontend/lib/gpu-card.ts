// What the dashboard's GPU card says, as plain functions with no imports: where a GPU lives, who uses it, and
// how each figure reads. Checked by apps/frontend/test/gpu-card.test.tsx.

export interface GpuGuestRef { vmid: number; name: string; type: 'lxc' | 'qemu'; status: string }

export interface GpuProcRef {
  pid: number
  name: string
  vmid: number | null
  guest: string | null
  guestType: 'lxc' | 'qemu' | null
  memBytes: number | null
  kind: 'compute' | 'graphics' | 'both' | null
  sm: number | null
  enc: number | null
  dec: number | null
}

export interface GpuHistoryRef { load: number[]; mem: number[]; temp: number[]; power: number[] }

export interface GpuLiveFigures {
  powerScope?: 'gpu' | 'package' | null
  powerLimitW?: number | null
  packageW?: number | null
  tempScope?: 'gpu' | 'package' | null
  memKind?: 'vram' | 'shared'
  encPct?: number | null
  decPct?: number | null
  memClockMHz?: number | null
  fanPct?: number | null
  pstate?: string | null
  throttle?: string | null
  pcie?: { gen: number; width: number; maxGen: number | null; maxWidth: number | null } | null
  encSessions?: number | null
  encFps?: number | null
  procs?: GpuProcRef[] | null
  history?: GpuHistoryRef | null
  kind: 'intel' | 'amd' | 'nvidia'
  busy: number | null
  engines: { render: number | null; video: number | null; enhance: number | null } | null
  freqMHz: number | null
  powerW: number | null
  vramUsed: number | null
  vramTotal: number | null
  gttUsed: number | null
  gttTotal: number | null
  tempC: number | null
  note: string | null
}

export interface NodeGPUStatus {
  node: string
  reachable: boolean
  gpus: { type: string; vendorName: string; deviceName: string; pciId?: string; dedicated: boolean; live?: GpuLiveFigures | null; guests?: GpuGuestRef[] }[]
  port: number
  install: { title: string; steps: string[] } | null
}

/** "NVIDIA GeForce GTX 1070 Ti" -> "GeForce GTX 1070 Ti"; the maker is already a badge elsewhere. */
export function shortGpuLabel(name: string): string {
  return String(name ?? '').replace(/^(NVIDIA|Intel|AMD)\s+/i, '').replace(/\s*\(.*\)\s*$/, '').trim() || String(name ?? '')
}

/** "in node-b": every GPU says where it lives. */
export function whereLine(node: string): string { return `in ${node}` }

/** "Used by: media (CT 102), cuda-vm (VM 301)", or null when no guest is given this GPU. Stopped guests say so. */
export function guestsLine(guests: GpuGuestRef[] | undefined | null): string | null {
  if (!guests?.length) return null
  const shown = guests.slice(0, 6).map(g => `${g.name || (g.type === 'qemu' ? 'VM' : 'CT')} (${g.type === 'qemu' ? 'VM' : 'CT'} ${g.vmid})${g.status === 'running' ? '' : ' - stopped'}`)
  const more = guests.length - shown.length
  return `Used by: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** The row of the NVIDIA GPU the big card shows: the first NVIDIA GPU whose name matches, else the first NVIDIA GPU. */
export function primaryNvidia(status: NodeGPUStatus[], name: string): { node: string; index: number } | null {
  const all = status.flatMap(n => n.gpus.map((g, index) => ({ node: n.node, index, g }))).filter(x => x.g.type === 'nvidia')
  const same = (a: string, b: string) => shortGpuLabel(a).toLowerCase() === shortGpuLabel(b).toLowerCase()
  const hit = all.find(x => same(x.g.deviceName, name)) ?? all.find(x => shortGpuLabel(name).toLowerCase().includes(shortGpuLabel(x.g.deviceName).toLowerCase()) || shortGpuLabel(x.g.deviceName).toLowerCase().includes(shortGpuLabel(name).toLowerCase())) ?? all[0]
  return hit ? { node: hit.node, index: hit.index } : null
}

/** True when at least one figure arrived. */
export function hasFigures(l: GpuLiveFigures | null | undefined): boolean {
  if (!l) return false
  return [l.busy, l.freqMHz, l.powerW, l.vramTotal, l.gttTotal, l.tempC, l.engines?.render, l.engines?.video, l.engines?.enhance].some(v => v !== null && v !== undefined)
}

const MIB = 1024 * 1024
/** A memory size in the card's compact form: "19 MB", "2.9 GB". */
export function sizeShort(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes >= 1024 * MIB) { const g = bytes / (1024 * MIB); return `${g >= 10 ? Math.round(g) : g.toFixed(1)} GB` }
  return `${Math.round(bytes / MIB)} MB`
}

export function pctOfTotal(used: number | null, total: number | null): number | null {
  return used === null || total === null || !(total > 0) ? null : Math.min(100, Math.round((used / total) * 100))
}

/** What a missing figure means, for its tooltip. */
export function missingWhy(what: string, live: GpuLiveFigures | null | undefined): string {
  if (live?.note) return live.note
  return `${what} is not being reported for this GPU. Not every exporter or chip publishes it.`
}

// ── the dial card: one model for every vendor ───────────────────────────────

export interface NvidiaInfoRef {
  name: string; vram_total: number; vram_used: number; gpu_util: number; temp: number; power_draw: number; power_limit: number
  consumers?: Array<{ pid: number; vram_mb: number; process: string; ct_id: string | null; ct_name: string | null }>
}

export interface Dial {
  key: 'load' | 'mem' | 'temp' | 'power' | 'video' | 'fan'
  label: string
  /** null = the hardware or exporter does not report it: the card shows a quiet "not reported" dial, never a broken one. */
  value: number | null
  unit: string
  max: number
  caption: string | null
  /** Tooltip: what the figure is, or why it is missing. */
  why: string
  history: number[]
}

/** A dial's top-of-scale for a wattage with no stated limit: the first round figure above the reading. */
export function powerScale(w: number): number {
  return [15, 35, 65, 120, 250, 450].find(s => w * 1.25 <= s) ?? Math.ceil(w * 1.5)
}

/** NVIDIA's live panel numbers laid over the Prometheus ones: the panel is read directly and is fresher. */
export function withNvidiaInfo(live: GpuLiveFigures | null | undefined, info: NvidiaInfoRef | null | undefined): GpuLiveFigures | null {
  if (!info) return live ?? null
  const base: GpuLiveFigures = live ?? { kind: 'nvidia', busy: null, engines: null, freqMHz: null, powerW: null, vramUsed: null, vramTotal: null, gttUsed: null, gttTotal: null, tempC: null, note: null }
  const procs: GpuProcRef[] | null = base.procs ?? (info.consumers ?? []).map(c => ({
    pid: c.pid, name: c.process, vmid: c.ct_id ? Number(c.ct_id) : null, guest: c.ct_name, guestType: c.ct_id ? 'lxc' as const : null,
    memBytes: c.vram_mb * MIB, kind: null, sm: null, enc: null, dec: null,
  }))
  return { ...base, kind: 'nvidia', busy: info.gpu_util, vramUsed: info.vram_used * MIB, vramTotal: info.vram_total * MIB, tempC: info.temp, tempScope: 'gpu',
    powerW: info.power_draw, powerScope: 'gpu', powerLimitW: info.power_limit || base.powerLimitW || null, memKind: 'vram', procs }
}

const hist = (l: GpuLiveFigures, k: keyof GpuHistoryRef): number[] => l.history?.[k] ?? []

/** The dials of one GPU, in the order they are read: Load, Memory, Temp, Power, Video, Fan. */
export function dialsFor(type: string, l: GpuLiveFigures): Dial[] {
  const nv = l.kind === 'nvidia', intel = l.kind === 'intel' || type.startsWith('intel')
  const memPct = pctOfTotal(l.vramUsed, l.vramTotal)
  const memLabel = nv || l.kind === 'amd' ? 'VRAM' : 'Memory'
  const memWhy = intel
    ? 'Intel graphics uses system memory, and its exporter does not report how much.'
    : missingWhy(memLabel, l)
  const pkgT = l.tempScope === 'package'
  const pkgP = l.powerScope === 'package'
  const power = l.powerW
  const powerMax = l.powerLimitW && l.powerLimitW > 0 ? l.powerLimitW : powerScale(power ?? 0)
  const powerCap = pkgP ? 'Package' : l.powerLimitW ? `limit ${Math.round(l.powerLimitW)}W` : intel && l.packageW !== null && l.packageW !== undefined ? `chip ${l.packageW}W` : null
  const powerWhy = power === null ? (l.note ?? 'This chip does not report its power.') : pkgP ? 'This chip reports only the whole processor package (CPU and graphics together), not the graphics alone.' : intel ? `Graphics power alone; 0 W is real idle. The whole chip is drawing ${l.packageW ?? '—'} W.` : 'Power the card is drawing now.'
  let video: { v: number | null; cap: string | null; why: string }
  if (nv) {
    const e = l.encPct ?? null, d = l.decPct ?? null
    video = { v: e === null && d === null ? null : Math.max(e ?? 0, d ?? 0), cap: e === null && d === null ? null : `enc ${e ?? "—"} · dec ${d ?? "—"}`, why: 'NVENC encode and NVDEC decode load. Plex hardware transcoding shows here.' }
  } else if (intel) {
    const v = l.engines?.video ?? null
    video = { v, cap: v === null ? null : 'encode + decode', why: v === null ? missingWhy('The video engine load', l) : 'Video engine load (encode and decode).' }
  } else video = { v: null, cap: null, why: 'AMD video engine (VCN) load is not reported by this setup.' }
  const dials: Dial[] = [
    { key: 'load', label: 'Load', value: l.busy, unit: '%', max: 100, caption: null, why: l.busy === null ? missingWhy('Load', l) : 'How busy the graphics chip is.', history: hist(l, 'load') },
    { key: 'mem', label: memLabel, value: memPct, unit: '%', max: 100, caption: l.vramUsed === null ? null : sizeShort(l.vramUsed), why: memPct === null ? memWhy : `${l.kind === 'amd' ? 'Dedicated video memory carved out of system RAM' : 'Video memory'}: ${sizeShort(l.vramUsed)} of ${sizeShort(l.vramTotal)} in use.`, history: hist(l, 'mem') },
    { key: 'temp', label: 'Temp', value: l.tempC, unit: '°', max: 100, caption: l.tempC === null ? null : pkgT ? 'Package' : null, why: l.tempC === null ? missingWhy('Temperature', l) : pkgT ? 'Graphics is built into the processor; this is the chip\'s temperature.' : 'GPU temperature.', history: hist(l, 'temp') },
    { key: 'power', label: 'Power', value: power, unit: 'W', max: powerMax, caption: power === null ? null : powerCap, why: powerWhy, history: hist(l, 'power') },
    { key: 'video', label: 'Video', value: video.v, unit: '%', max: 100, caption: video.cap, why: video.why, history: [] },
  ]
  if (nv) dials.push({ key: 'fan', label: 'Fan', value: l.fanPct ?? null, unit: '%', max: 100, caption: null, why: l.fanPct == null ? 'Fan speed is not reported for this card.' : 'Fan speed.', history: [] })
  return dials
}

/** "1607 MHz core · 3802 MHz memory", or null when neither clock is known. */
export function clocksLine(l: GpuLiveFigures): string | null {
  const parts = [l.freqMHz == null ? null : `${l.freqMHz} MHz core`, l.memClockMHz == null ? null : `${l.memClockMHz} MHz memory`].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** "PCIe 3.0 x16", with "(runs at x8 of x16)" when the link is narrower than the slot. */
export function pcieLine(p: GpuLiveFigures['pcie']): string | null {
  if (!p) return null
  const slow = (p.maxWidth && p.width < p.maxWidth) || (p.maxGen && p.gen < p.maxGen)
  return `PCIe ${p.gen}.0 x${p.width}${slow ? ` (slot allows ${p.maxGen ?? p.gen}.0 x${p.maxWidth ?? p.width})` : ''}`
}

/** Who holds the GPU: "Plex Transcoder", the guest ("plex (CT 301)") and its memory. */
export function procLine(p: GpuProcRef): { name: string; where: string; mem: string | null; engines: string | null } {
  const kind = p.guestType === 'qemu' ? 'VM' : 'CT'
  const where = p.vmid === null ? 'on the node' : `${p.guest ? `${p.guest} ` : ''}(${kind} ${p.vmid})`
  const bits = [p.enc ? `enc ${p.enc}%` : null, p.dec ? `dec ${p.dec}%` : null, p.sm ? `3D ${p.sm}%` : null].filter(Boolean)
  return { name: p.name, where, mem: p.memBytes === null ? null : sizeShort(p.memBytes), engines: bits.length ? bits.join(' · ') : null }
}

/** One GPU per node and address: a repeated row never makes a second card. */
export function uniqueGpus<T extends { node: string; gpus: Array<{ pciId?: string; deviceName: string; type: string }> }>(status: T[]): T[] {
  const seenNode = new Set<string>()
  const out: T[] = []
  for (const n of status) {
    if (seenNode.has(n.node)) continue
    seenNode.add(n.node)
    const seen = new Set<string>()
    out.push({ ...n, gpus: n.gpus.filter((g, i) => { const k = `${g.pciId || `${g.type}#${i}`}|${g.deviceName}`; if (seen.has(k)) return false; seen.add(k); return true }) })
  }
  return out
}

/**
 * One fixed order for the card list, whatever order the cluster answered in and whether a node answered this time:
 * dedicated GPUs first, then by node name, then by PCI address. Same input set, same order, every poll.
 */
export function orderGpus<T extends { node: string; g: { dedicated: boolean; pciId?: string } }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    Number(b.g.dedicated) - Number(a.g.dedicated)
    || a.node.localeCompare(b.node)
    || String(a.g.pciId ?? '').localeCompare(String(b.g.pciId ?? '')))
}

/** The detail lines a GPU of this kind always has, so a figure that comes and goes never moves the card. */
export function lineSlots(kind: string): string[] {
  return kind === 'nvidia' ? ['Clocks', 'State', 'Link', 'Encoder'] : kind === 'amd' ? ['Clocks', 'Memory'] : ['Clocks']
}
