// =============================================================================
//  HyperProx — live figures and guests for each GPU, for the dashboard's GPU card
//
//  Figures come from Prometheus, whatever each vendor's exporter publishes:
//    Intel  intel_gpu_top exporter: engine busy, clock, power
//    AMD    node_exporter drm collector: busy, VRAM, GTT, plus the amdgpu hwmon chip for temperature and power
//    NVIDIA nvidia_gpu_exporter: load, VRAM, temperature
//  Load, VRAM, clock, power and temperature are read by the Command center's gpuFigures; this adds the
//  per-engine split and GTT, and keeps one answer shape for the card.
//
//  A series is tied to a Proxmox node by its `node` label (the scrape config sets it; the Command center and
//  the power card read it the same way). A series without one is tied by the address in `instance`, through
//  the cluster's own address list, never a hard-coded table.
//
//  Guests come from their configs: /dev/dri is the built-in graphics, a passthrough or NVIDIA device is the
//  discrete card (configGpuKind, the same rule the install wizards use).
//
//  Nothing here throws: a missing figure is null, and the card shows "—" for it.
// =============================================================================
import type { ProxmoxClient } from './proxmox-client'
import { gpuFigures, type PromQuery } from './clusters/overview'
import { configGpuKind } from './wizard-placement'
import { prometheusBase } from './service-health'
import { throttleWords, pstateWords, type NodeDetail, type GpuProc } from './gpu-detail'

export interface GpuGuest { vmid: number; name: string; type: 'lxc' | 'qemu'; status: string }

/** A process using a GPU, with the guest it runs in when it runs in one. */
export interface GpuProcOut extends GpuProc { guest: string | null; guestType: 'lxc' | 'qemu' | null }

/** The last hour of a GPU's figures, oldest first, for the small trend lines. Empty list = nothing recorded. */
export interface GpuHistory { load: number[]; mem: number[]; temp: number[]; power: number[] }

export interface GpuLive {
  kind: 'intel' | 'amd' | 'nvidia'
  /** What the power figure covers: the GPU alone, or the whole chip (CPU and graphics on one die) for APUs. */
  powerScope: 'gpu' | 'package' | null
  powerLimitW: number | null
  /** Whole-chip power, for built-in graphics (Intel: shown beside the GPU's own figure). */
  packageW: number | null
  /** What the temperature covers: the GPU, or the processor package the built-in graphics sits on. */
  tempScope: 'gpu' | 'package' | null
  /** Plain label for the memory dial: dedicated video memory, or system memory the GPU shares. */
  memKind: 'vram' | 'shared'
  /** NVIDIA video engines: encode and decode load, 0-100. */
  encPct: number | null
  decPct: number | null
  memClockMHz: number | null
  fanPct: number | null
  /** Performance state in words ("idle (P8)"). */
  pstate: string | null
  /** Why the card is slowed down, in words; null when nothing is. */
  throttle: string | null
  pcie: { gen: number; width: number; maxGen: number | null; maxWidth: number | null } | null
  encSessions: number | null
  encFps: number | null
  procs: GpuProcOut[] | null
  history: GpuHistory | null
  /** Overall busy, 0-100: the busiest engine on Intel. */
  busy: number | null
  /** Intel only: the busiest engine of each kind, 0-100. */
  engines: { render: number | null; video: number | null; enhance: number | null } | null
  freqMHz: number | null
  powerW: number | null
  vramUsed: number | null
  vramTotal: number | null
  /** AMD only: system memory the GPU maps (GTT). */
  gttUsed: number | null
  gttTotal: number | null
  tempC: number | null
  /** Plain reason when nothing is measured, for the card's tooltip. */
  note: string | null
}

type Row = { metric: Record<string, string>; value: number }
type NodeRows = (node: string) => Row[]

const HOME = { id: '', kind: 'home' }
const PKG_TEMP = 'node_hwmon_temp_celsius{hpx_cluster="",sensor="temp1"} * on (chip, instance) group_left (chip_name) node_hwmon_chip_names{chip_name=~"coretemp|k10temp",hpx_cluster=""}'
const cardNo = (c: string | undefined) => Number(/(\d+)$/.exec(c ?? '')?.[1] ?? 1e9)
const round = (v: number | null) => (v === null ? null : Math.round(v))

/** A Prometheus query that fills in `node` from `instance` when a series has none. */
export function withNodeFromAddress(prom: PromQuery, addrToNode: Record<string, string>): PromQuery {
  return async expr => (await prom(expr)).map(r => {
    if (r.metric.node) return r
    const host = (r.metric.instance ?? '').replace(/:\d+$/, '')
    const node = addrToNode[host]
    return node ? { ...r, metric: { ...r.metric, node } } : r
  })
}

export interface LiveFigures { intel(node: string): GpuLive[]; amd(node: string): GpuLive[]; nvidia(node: string): GpuLive[] }

const NO_EXPORTER = 'No figures are coming in from this GPU yet. Check its exporter under Settings, Setup checklist.'

export async function readGpuLive(prom: PromQuery, nowS: number = Date.now() / 1000): Promise<LiveFigures> {
  const safe = (e: string) => prom(e).catch(() => [] as Row[])
  const [fig, render, video, enhance, gttUsed, gttSize, amdPower, pkgTemp, pkgPower, nvPower, nvIndex] = await Promise.all([
    gpuFigures(HOME, prom, nowS).catch(() => null),
    safe('max by (node, pci) ({__name__=~"igpu_engines_render_3d_[0-9]+_busy"})'),
    safe('max by (node, pci) ({__name__=~"igpu_engines_video_[0-9]+_busy"})'),
    safe('max by (node, pci) ({__name__=~"igpu_engines_video_enhance_[0-9]+_busy"})'),
    safe('node_drm_memory_gtt_used_bytes{hpx_cluster=""}'),
    safe('node_drm_memory_gtt_size_bytes{hpx_cluster=""}'),
    // Not published on every AMD part: null, not zero, when it is missing.
    safe('max by (node) (node_hwmon_power_average_watt{hpx_cluster=""} * on (chip, instance) group_left (chip_name) node_hwmon_chip_names{chip_name="amdgpu",hpx_cluster=""})'),
    // The processor package the built-in graphics sits on: Intel coretemp, AMD k10temp (first sensor = package).
    safe(`max by (node) (${PKG_TEMP})`),
    // Whole-chip power from the CPU energy counters (RAPL), as a rate.
    safe('max by (node) (rate(node_rapl_package_joules_total{hpx_cluster=""}[2m]))'),
    safe('nvidia_smi_power_draw_watts{hpx_cluster=""}'),
    safe('nvidia_smi_index{hpx_cluster=""}'),
  ])
  const on = (rows: Row[], node: string) => rows.filter(r => r.metric.node === node)
  const pick = (rows: Row[], node: string, key: string, val: string) => on(rows, node).find(r => (r.metric[key] ?? '') === val)?.value ?? null
  const base = (kind: GpuLive['kind']): GpuLive => ({
    kind, busy: null, engines: null, freqMHz: null, powerW: null, vramUsed: null, vramTotal: null, gttUsed: null, gttTotal: null, tempC: null, note: null,
    powerScope: null, powerLimitW: null, packageW: null, tempScope: null, memKind: kind === 'nvidia' ? 'vram' : 'shared',
    encPct: null, decPct: null, memClockMHz: null, fanPct: null, pstate: null, throttle: null, pcie: null, encSessions: null, encFps: null, procs: null, history: null,
  })
  const pkgT = (node: string) => round(on(pkgTemp, node)[0]?.value ?? null)
  const pkgW = (node: string) => { const v = on(pkgPower, node)[0]?.value; return v === undefined ? null : Math.round(v * 10) / 10 }

  return {
    intel(node) {
      return (fig?.intel(node) ?? []).map(f => {
        const eng = (rows: Row[]) => (f.stale || f.status !== 'ok' ? null : round(pick(rows, node, 'pci', f.pci)))
        const engines = { render: eng(render), video: eng(video), enhance: eng(enhance) }
        const any = f.load !== null || f.freqMHz !== null || f.powerW !== null
        // The chip has no temperature sensor of its own: the graphics sits on the processor die, so the package reading stands in.
        const pt = pkgT(node)
        return { ...base('intel'), busy: f.load, engines, freqMHz: round(f.freqMHz), powerW: f.powerW === null ? null : Math.round(f.powerW * 10) / 10,
          powerScope: f.powerW === null ? null : 'gpu' as const, packageW: pkgW(node), tempC: pt, tempScope: pt === null ? null : 'package' as const,
          note: any ? null : f.stale ? 'The last reading is more than two minutes old.' : f.reason || NO_EXPORTER }
      })
    },
    amd(node) {
      const cards = [...new Set([...on(gttSize, node)].map(r => r.metric.card ?? ''))].sort((a, b) => cardNo(a) - cardNo(b))
      const f = fig?.amd(node) ?? []
      const w = on(amdPower, node)[0]?.value ?? null
      return f.map((g, i) => {
        const card = cards[i]
        // GPU-only power when the chip publishes it; otherwise the whole APU package from the energy counters, said so.
        const gpuW = f.length === 1 && w !== null ? Math.round(w * 10) / 10 : null
        const pw = f.length === 1 ? pkgW(node) : null
        const t = round(g.tempC) ?? (f.length === 1 ? pkgT(node) : null)
        return { ...base('amd'), busy: round(g.load), vramUsed: g.vramUsed, vramTotal: g.vramTotal, tempC: t, tempScope: t === null ? null : g.tempC !== null ? 'gpu' as const : 'package' as const,
          memKind: 'vram' as const,
          gttUsed: card === undefined ? null : pick(gttUsed, node, 'card', card), gttTotal: card === undefined ? null : pick(gttSize, node, 'card', card),
          powerW: gpuW ?? pw, powerScope: gpuW !== null ? 'gpu' as const : pw !== null ? 'package' as const : null, packageW: pw,
          note: g.load === null && g.vramTotal === null ? NO_EXPORTER : null }
      })
    },
    nvidia(node) {
      // Power draw per card, in the card order the exporter's own index gives.
      const idx = (u: string) => pick(nvIndex, node, 'uuid', u) ?? 1e9
      const draws = on(nvPower, node).sort((a, b) => idx(a.metric.uuid ?? '') - idx(b.metric.uuid ?? '') || (a.metric.uuid ?? '').localeCompare(b.metric.uuid ?? ''))
      return (fig?.nvidia(node) ?? []).map((g, i) => {
        const w = draws[i]?.value
        return { ...base('nvidia'), busy: g.load, vramUsed: g.vramUsed, vramTotal: g.vramTotal, tempC: round(g.tempC), tempScope: g.tempC === null ? null : 'gpu' as const,
          fanPct: g.fanPct, powerW: w === undefined ? null : Math.round(w * 10) / 10, powerScope: w === undefined ? null : 'gpu' as const,
          note: g.load === null && g.vramTotal === null ? NO_EXPORTER : null }
      })
    },
  }
}

// ── guests ───────────────────────────────────────────────────────────────────

export interface GuestsByKind { discrete: GpuGuest[]; integrated: GpuGuest[] }

const CACHE_MS = 60_000
let guestCache: { key: string; at: number; value: Record<string, GuestsByKind> } | null = null
export function _resetGpuGuestCache(): void { guestCache = null }

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]) }
  }))
  return out
}

/** For each of `nodes`, the guests that are given its discrete GPU and the ones given its built-in graphics. */
export async function gpuGuests(client: Pick<ProxmoxClient, 'fetchNode'>, nodes: string[], now: number = Date.now()): Promise<Record<string, GuestsByKind>> {
  const key = [...nodes].sort().join(',')
  if (guestCache && guestCache.key === key && now - guestCache.at < CACHE_MS) return guestCache.value
  const out: Record<string, GuestsByKind> = {}
  for (const n of nodes) out[n] = { discrete: [], integrated: [] }
  try {
    const res = await client.fetchNode<any[]>('/cluster/resources')
    const mine = (Array.isArray(res) ? res : []).filter(r => r && (r.type === 'lxc' || r.type === 'qemu') && r.vmid && nodes.includes(String(r.node)))
    await mapLimit(mine, 6, async r => {
      const cfg = await client.fetchNode<Record<string, unknown>>(`/nodes/${encodeURIComponent(String(r.node))}/${r.type}/${Number(r.vmid)}/config`).catch(() => null)
      const kind = configGpuKind(cfg)
      if (kind) out[String(r.node)][kind].push({ vmid: Number(r.vmid), name: String(r.name ?? ''), type: r.type, status: String(r.status ?? 'unknown') })
    })
    for (const n of nodes) for (const k of ['discrete', 'integrated'] as const) out[n][k].sort((a, b) => a.vmid - b.vmid)
  } catch { /* guests are extra detail: the card still shows the GPU */ }
  guestCache = { key, at: now, value: out }
  return out
}

/** Adds each GPU's live figures and guests. Several GPUs of one kind on a node take figures in card order. */
export function withLiveAndGuests<G extends { node: string; type: string; dedicated: boolean }>(
  gpus: G[], live: LiveFigures | null, guests: Record<string, GuestsByKind> | null,
  more: { detail?: Record<string, NodeDetail | null> | null; history?: ((kind: GpuLive['kind'], node: string) => GpuHistory | null) | null } = {},
): Array<G & { live: GpuLive | null; guests: GpuGuest[] }> {
  const seen = new Map<string, number>()
  return gpus.map(g => {
    const k = `${g.node}|${g.type}`
    const i = seen.get(k) ?? 0
    seen.set(k, i + 1)
    const kind = g.type === 'nvidia' ? 'nvidia' : g.type.startsWith('amd') ? 'amd' : g.type.startsWith('intel') ? 'intel' : null
    const figs = kind && live ? live[kind](g.node) : []
    const gs = guests?.[g.node]
    const mine = kind ? figs[i] ?? null : null
    const all = gs ? [...gs.discrete, ...gs.integrated] : []
    const out = mine && kind ? mergeDetail(mine, kind, i, more.detail?.[g.node] ?? null, all) : mine
    if (out && kind && more.history) out.history = more.history(kind, g.node)
    return { ...g, live: out, guests: gs ? (g.dedicated ? gs.discrete : gs.integrated) : [] }
  })
}

/** Folds the node-side readings (video engines, clocks, throttle, processes) into one GPU's figures. */
export function mergeDetail(l: GpuLive, kind: GpuLive['kind'], nth: number, d: NodeDetail | null, guests: GpuGuest[]): GpuLive {
  if (!d) return l
  const named = (p: GpuProc): GpuProcOut => {
    const gu = p.vmid === null ? null : guests.find(x => x.vmid === p.vmid) ?? null
    return { ...p, guest: gu?.name ?? null, guestType: p.vmid === null ? null : gu?.type ?? 'lxc' }
  }
  if (kind === 'nvidia') {
    const n = d.nvidia[nth]
    if (!n) return l
    const procs = (d.nvProcs[n.index] ?? []).map(named).sort((a, b) => (b.memBytes ?? 0) - (a.memBytes ?? 0))
    return { ...l, encPct: n.encPct, decPct: n.decPct, freqMHz: n.clockMHz, memClockMHz: n.memClockMHz, fanPct: n.fanPct ?? l.fanPct,
      pstate: pstateWords(n.pstate), throttle: throttleWords(n.throttleMask), pcie: n.pcie, encSessions: n.encSessions, encFps: n.encFps,
      powerLimitW: n.powerLimitW, procs }
  }
  return { ...l, procs: d.drmProcs.map(named) }
}

// ── the last hour ────────────────────────────────────────────────────────────

export interface PromRange { (expr: string, startS: number, endS: number, stepS: number): Promise<Array<{ metric: Record<string, string>; values: number[] }>> }

export const livePromRange: PromRange = async (expr, startS, endS, stepS) => {
  const q = `query=${encodeURIComponent(expr)}&start=${Math.floor(startS)}&end=${Math.floor(endS)}&step=${stepS}`
  const res = await fetch(`${prometheusBase()}/api/v1/query_range?${q}`, { signal: AbortSignal.timeout(4000) })
  if (!res.ok) return []
  const j: any = await res.json().catch(() => null)
  return (j?.data?.result ?? []).map((r: any) => ({ metric: r.metric ?? {}, values: (r.values ?? []).map((v: any) => Number(v[1])).filter((v: number) => Number.isFinite(v)) }))
}

const HIST: Record<GpuLive['kind'], Record<keyof GpuHistory, string | null>> = {
  nvidia: {
    load: 'max by (node) (nvidia_smi_utilization_gpu_ratio{hpx_cluster=""}) * 100',
    mem: 'max by (node) (nvidia_smi_memory_used_bytes{hpx_cluster=""} / nvidia_smi_memory_total_bytes{hpx_cluster=""}) * 100',
    temp: 'max by (node) (nvidia_smi_temperature_gpu{hpx_cluster=""})',
    power: 'max by (node) (nvidia_smi_power_draw_watts{hpx_cluster=""})',
  },
  amd: {
    load: 'max by (node) (node_drm_gpu_busy_percent{hpx_cluster=""})',
    mem: 'max by (node) (node_drm_memory_vram_used_bytes{hpx_cluster=""} / node_drm_memory_vram_size_bytes{hpx_cluster=""}) * 100',
    temp: `max by (node) (${PKG_TEMP})`,
    power: 'max by (node) (rate(node_rapl_package_joules_total{hpx_cluster=""}[2m]))',
  },
  intel: {
    load: 'max by (node) ({__name__=~"igpu_engines_.+_busy",hpx_cluster=""})',
    mem: null,
    temp: `max by (node) (${PKG_TEMP})`,
    power: 'max by (node) (rate(node_rapl_package_joules_total{hpx_cluster=""}[2m]))',
  },
}

/** About thirty points an hour for every GPU's load, memory, temperature and power. Nothing recorded gives an empty list, never an error. */
export async function readGpuHistory(range: PromRange, nowS: number = Date.now() / 1000): Promise<(kind: GpuLive['kind'], node: string) => GpuHistory | null> {
  const one = async (kind: GpuLive['kind'], key: keyof GpuHistory, expr: string): Promise<Array<[string, number[]]>> => {
    const rows = await range(expr, nowS - 3600, nowS, 120).catch(() => [])
    return rows.map(r => [`${kind}|${key}|${r.metric.node ?? ''}`, r.values])
  }
  const jobs: Array<Promise<Array<[string, number[]]>>> = []
  for (const kind of ['nvidia', 'amd', 'intel'] as const) {
    for (const key of ['load', 'mem', 'temp', 'power'] as const) {
      const expr = HIST[kind][key]
      if (expr) jobs.push(one(kind, key, expr))
    }
  }
  const map = new Map<string, number[]>()
  for (const part of await Promise.all(jobs)) for (const [k, v] of part) map.set(k, v)
  return (kind, node) => {
    const get = (key: keyof GpuHistory) => map.get(`${kind}|${key}|${node}`) ?? []
    const h = { load: get('load'), mem: get('mem'), temp: get('temp'), power: get('power') }
    return h.load.length || h.mem.length || h.temp.length || h.power.length ? h : null
  }
}

