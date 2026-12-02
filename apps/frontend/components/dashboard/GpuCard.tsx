'use client'

import Link from 'next/link'
import { alpha } from '@/lib/theme'
import { Speedometer, Sparkline, zoneColor } from '@/components/dashboard/Viz'
import { CheckIcon } from '@/components/dashboard/Icons'
import { CardTitle } from '@/components/dashboard/CardTitle'
import { styles as vs } from '@/components/visual/kit'
import {
  shortGpuLabel, whereLine, guestsLine, primaryNvidia, hasFigures, sizeShort, pctOfTotal, missingWhy,
  dialsFor, withNvidiaInfo, clocksLine, pcieLine, procLine, uniqueGpus, orderGpus, lineSlots, type Dial,
  type NodeGPUStatus, type GpuLiveFigures, type GpuGuestRef,
} from '@/lib/gpu-card'

export interface GPUConsumer { pid: number; vram_mb: number; process: string; ct_id: string|null; ct_name: string|null; vram_pct: number }
export interface GPUInfoFull { name: string; vram_total: number; vram_used: number; vram_free: number; gpu_util: number; temp: number; power_draw: number; power_limit: number; vram_pct: number; power_pct: number; consumers: GPUConsumer[] }

// Vendor colours identify the maker and must not borrow the status palette: red for AMD read as a fault.
const TYPE_COLORS: Record<string, string> = { 'nvidia': 'var(--good)', 'amd': 'var(--violet-2)', 'intel-igpu': 'var(--accent-2)', 'intel-arc': 'var(--accent)' }
const TYPE_LABELS: Record<string, string> = { 'nvidia': 'NVIDIA', 'amd': 'AMD', 'intel-igpu': 'Intel iGPU', 'intel-arc': 'Intel Arc' }

type OneGpu = NodeGPUStatus['gpus'][number]

/** One figure: a small label over a value, "—" with a plain reason when it is missing. */
export function Stat({ label, value, why }: { label: string; value: string | null; why: string }) {
  const missing = value === null
  return (
    <div className="min-w-0" title={missing ? why : undefined} data-missing={missing ? 'true' : undefined}>
      <div className="font-mono text-gray-500 uppercase tracking-wider" style={{ fontSize:11 }}>{label}</div>
      <div className="font-mono" style={{ fontSize:13, color: missing ? 'var(--text-dimmer)' : 'var(--text-bright)', fontVariantNumeric:'tabular-nums' }}>{missing ? '—' : value}</div>
    </div>
  )
}

/** A thin bar with its label and reading; an empty track and "—" when there is no figure. */
export function MiniBar({ label, p, right, why }: { label: string; p: number | null; right: string | null; why: string }) {
  const c = p === null ? 'var(--text-dimmer)' : zoneColor(p)
  return (
    <div title={p === null ? why : undefined} data-missing={p === null ? 'true' : undefined}>
      <div className="flex items-baseline justify-between font-mono" style={{ fontSize:11 }}>
        <span className="text-gray-500 uppercase tracking-wider">{label}</span>
        <span style={{ color: p === null ? 'var(--text-dimmer)' : 'var(--text-bright)', fontVariantNumeric:'tabular-nums' }}>{right ?? '—'}</span>
      </div>
      <div className="h-1.5 rounded-full overflow-hidden mt-0.5" style={{ background:'var(--border-strong)' }}>
        {p !== null && <div className="h-full rounded-full" style={{ width:`${Math.max(0, Math.min(p, 100))}%`, background:c, boxShadow:`0 0 8px ${alpha(c, 38)}`, transition:'width .6s cubic-bezier(.22,1,.36,1)' }}/>}
      </div>
    </div>
  )
}

const pctText = (v: number | null) => (v === null ? null : `${v}%`)


const colorOf = (type: string) => TYPE_COLORS[type] ?? (type.startsWith('amd') ? TYPE_COLORS.amd : type.startsWith('intel') ? TYPE_COLORS['intel-igpu'] : 'var(--violet)')

/** A dial the hardware gives no figure for: a quiet empty ring that says so, never a broken needle. */
export function NoDial({ label, size }: { label: string; size: number }) {
  const r = size * 0.38, cx = size / 2, cy = size / 2 + size * 0.06
  return (
    <div className="flex flex-col items-center" style={{ minWidth: size, maxWidth: size * 1.3 }} data-dial-missing="true">
      <svg width={size} height={size * 0.86} viewBox={`0 0 ${size} ${size * 0.86}`} role="img" aria-label={`${label} not reported`}>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--border-strong)" strokeWidth={Math.max(4, size * 0.06)} strokeDasharray="3 5" opacity={0.7}/>
        <text x={cx} y={cy + size * 0.06} textAnchor="middle" fill="var(--text-dimmer)" fontSize={size * 0.13} fontFamily="IBM Plex Mono, monospace">not</text>
        <text x={cx} y={cy + size * 0.2} textAnchor="middle" fill="var(--text-dimmer)" fontSize={size * 0.13} fontFamily="IBM Plex Mono, monospace">reported</text>
      </svg>
      <div className="font-mono uppercase tracking-widest text-gray-500" style={{ fontSize: 12, marginTop: -2 }}>{label}</div>
    </div>
  )
}

function dialColor(d: Dial, vendor: string): string {
  if (d.value === null) return 'var(--text-dimmer)'
  if (d.key === 'temp') return d.value > 80 ? 'var(--crit-2)' : d.value > 65 ? 'var(--warn-2)' : 'var(--good)'
  if (d.key === 'power') return zoneColor((d.value / d.max) * 100, 'var(--good)')
  if (d.key === 'video') return 'var(--accent)'
  if (d.key === 'fan') return 'var(--accent-2)'
  return zoneColor((d.value / d.max) * 100, d.key === 'mem' ? vendor : 'var(--violet)')
}

/** One dial with its caption and the last hour under it. Three of these fit across a phone. */
export function DialCell({ d, vendor, size = 84 }: { d: Dial; vendor: string; size?: number }) {
  return (
    <div className="flex flex-col items-center min-w-0" style={{ minHeight: 140 }} title={d.why} data-dial={d.key} data-missing={d.value === null ? 'true' : undefined}>
      {d.value === null
        ? <NoDial label={d.label} size={size}/>
        : <Speedometer value={d.value} label={d.label} unit={d.unit} size={size} color={dialColor(d, vendor)} max={d.max} caption={d.caption ?? undefined}/>}
      <div style={{ height: 16, width: size }} data-spark={d.history.length >= 2 ? d.key : undefined} aria-label={d.history.length >= 2 ? `${d.label}, last hour` : undefined}>{d.history.length >= 2 && <Sparkline data={d.history} color={dialColor(d, vendor)} width={size} height={16} baseline={d.key === 'temp' ? 'min' : 'zero'}/>}</div>
    </div>
  )
}

/** The dials of one GPU, the same for NVIDIA, Intel and AMD. */
export function GpuDials({ type, live, vendor }: { type: string; live: GpuLiveFigures; vendor: string }) {
  const dials = dialsFor(type, live)
  const clocks = clocksLine(live)
  const pcie = pcieLine(live.pcie)
  const sessions = live.encSessions == null ? null : `${live.encSessions} encoder session${live.encSessions === 1 ? '' : 's'}${live.encFps ? ` · ${Math.round(live.encFps)} fps` : ''}`
  const state = live.throttle ?? live.pstate
  const gtt = live.kind === 'amd' && live.gttTotal != null ? `Shared (GTT) ${sizeShort(live.gttUsed)} / ${sizeShort(live.gttTotal)}` : null
  const lines: Array<[string, string | null, boolean?]> = [['Clocks', clocks], ['State', state ?? null, !!live.throttle], ['Link', pcie], ['Encoder', sessions], ['Memory', gtt]]
  return (
    <div data-metrics={live.kind}>
      <div className="grid grid-cols-3 gap-x-1 gap-y-3 justify-items-center">
        {dials.map(d => <DialCell key={d.key} d={d} vendor={vendor}/>)}
      </div>
      <div className="mt-3 space-y-0.5">
        {lineSlots(live.kind).map(k => {
          const e = lines.find(l => l[0] === k)
          const v = e?.[1] ?? null
          return (
            <div key={k} className="flex gap-2 text-xs font-mono" data-line={k.toLowerCase()} data-missing={v === null ? 'true' : undefined} style={{ minHeight: 16 }}>
              <span className="text-gray-500 uppercase tracking-wider shrink-0" style={{ fontSize: 11, width: 58 }}>{k}</span>
              <span className="min-w-0 break-words" style={{ color: v === null ? 'var(--text-dimmer)' : e?.[2] ? 'var(--warn-2)' : 'var(--text-bright)' }}>{v ?? 'not reported'}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Every process using the GPU, with its guest and memory: Plex Transcoder as well as compute jobs. */
export function GpuProcs({ procs, vramTotal }: { procs: NonNullable<GpuLiveFigures['procs']>; vramTotal: number | null }) {
  const colors = ['var(--violet)', 'var(--accent)', 'var(--good)', 'var(--warn)', 'var(--crit-soft)']
  const total = vramTotal && vramTotal > 0 ? vramTotal : null
  if (!procs.length) return <div className="mt-3 text-xs font-mono text-gray-500" data-procs="none">Nothing is using this GPU right now.</div>
  return (
    <div className="mt-3" data-procs="list">
      {total && (
        <div className="h-2 rounded-full overflow-hidden flex mb-2" style={{ background: 'var(--text-faint)' }}>
          {procs.map((p, i) => p.memBytes ? <div key={p.pid} className="h-full" title={`${p.name}: ${sizeShort(p.memBytes)}`} style={{ width: `${Math.min(100, (p.memBytes / total) * 100)}%`, background: colors[i % colors.length] }}/> : null)}
        </div>
      )}
      <div className="space-y-1">
        {procs.map((p, i) => {
          const l = procLine(p)
          return (
            <div key={`${p.pid}-${i}`} className="text-xs font-mono min-w-0" data-proc={p.pid}>
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-2 h-2 rounded-sm shrink-0" style={{ background: colors[i % colors.length] }}/>
                <span className="truncate min-w-0" style={{ color: 'var(--text-bright)' }}>{l.name}</span>
                <span className="text-gray-600 truncate min-w-0">{l.where}</span>
                {l.mem && <span className="ml-auto shrink-0" style={{ color: colors[i % colors.length] }}>{l.mem}</span>}
              </div>
              {l.engines && <div className="pl-4 text-gray-500">{l.engines}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** One GPU in the list: where it is, what it is, its dials, the guests that use it and every process on it. */
export function GpuRow({ node, g, reachable, info }: { node: string; g: OneGpu; reachable: boolean; info?: GPUInfoFull | null }) {
  const color = reachable ? colorOf(g.type) : 'var(--warn-2)'
  const guests = guestsLine(g.guests)
  const live = g.type === 'nvidia' ? withNvidiaInfo(g.live, info) : g.live ?? null
  return (
    <div className="rounded p-2 min-w-0" style={{ background: 'var(--ground-deep)', border: `1px solid ${alpha(color, 13)}` }} data-gpu-row={`${node}`} data-gpu-type={g.type}>
      <div className="flex items-center gap-2 text-xs font-mono min-w-0">
        <span className="truncate min-w-0 flex-1" title={`${node}: ${g.deviceName}`}>
          <b style={{ color }}>{node}</b> <span className="text-gray-500">· {shortGpuLabel(g.deviceName)}</span>
        </span>
        <span className="shrink-0 px-1.5 py-0.5 rounded" style={{ color, border: `1px solid ${alpha(color, 19)}`, fontSize: 11 }}>{g.dedicated ? 'Dedicated' : 'Built-in'}</span>
      </div>
      {guests ? <div className="mt-2 text-xs font-mono text-gray-500" title={guests}>{guests}</div>
        : reachable && <div className="mt-2 text-xs font-mono text-gray-500" data-guests="none">Used by: no guest is given this GPU</div>}
      {reachable && hasFigures(live) && <div className="mt-2"><GpuDials type={g.type} live={live!} vendor={color}/></div>}
      {reachable && !hasFigures(live) && (
        <div className="mt-1.5 flex items-center gap-2 text-xs font-mono" title={missingWhy('Live load', live)}>
          <span style={{ color: 'var(--text-dimmer)' }}>—</span>
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--good)' }}><CheckIcon size={12}/> monitored</span>
        </div>
      )}
      {reachable && live?.procs && <GpuProcs procs={live.procs} vramTotal={live.kind === 'nvidia' ? live.vramTotal : null}/>}
      {!reachable && (
        <div className="mt-1.5 text-xs font-mono"><Link href="/settings/setup-checklist" className="font-semibold" style={{ color: 'var(--warn-2)' }}>not monitored · set up</Link></div>
      )}
    </div>
  )
}

function GpuList({ rows }: { rows: Array<{ node: string; g: OneGpu; reachable: boolean; info?: GPUInfoFull | null }> }) {
  if (!rows.length) return null
  return (
    <div className="space-y-2 mt-3">
      {rows.map((r, i) => <GpuRow key={`${r.node}-${r.g.pciId ?? i}`} node={r.node} g={r.g} reachable={r.reachable} info={r.info}/>)}
    </div>
  )
}

// GPU panel — every GPU in the cluster gets the same dial card, whatever the vendor.
export function GPUPanel({ gpu, gpuStatus }: { gpu: GPUInfoFull | null; gpuStatus?: NodeGPUStatus[] }) {
  const allGPUs = uniqueGpus((gpuStatus ?? []).filter(n => n.gpus.length > 0))
  const anyReachable = allGPUs.some(n => n.reachable)

  // No GPUs detected at all
  if (allGPUs.length === 0) return (
    <section className={vs.panel} aria-label="GPU">
      <CardTitle title="GPU" accent="var(--text-dimmer)"/>
      <p className={vs.empty}>No GPU detected</p>
    </section>
  )

  if (gpu || anyReachable) {
    const home = gpu ? primaryNvidia(allGPUs, gpu.name) : null
    // The NVIDIA card the panel reads directly comes first; every GPU appears exactly once.
    const rows = orderGpus(allGPUs.flatMap(n => n.gpus.map((g, index) => ({ node: n.node, g, reachable: n.reachable, info: home && home.node === n.node && home.index === index ? gpu : null }))))
    const color = gpu ? 'var(--violet)' : 'var(--good)'
    return (
      <section className={vs.panel} aria-label="GPU">
        <div className="mb-1">
          <CardTitle title="GPU" accent={color}
            badge={gpu ? undefined : <span className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: `${alpha(color, 8)}`, color, border: `1px solid ${alpha(color, 19)}` }}>ACTIVE</span>}/>
        </div>
        <GpuList rows={rows}/>
      </section>
    )
  }

  // No exporter reachable — show install instructions
  const uniqueSteps = allGPUs[0]?.install?.steps ?? []
  const allSameSteps = allGPUs.every(n => JSON.stringify(n.install?.steps) === JSON.stringify(uniqueSteps))
  return (
    <section className={vs.panel} aria-label="GPU">
      <div className="mb-3">
        <CardTitle title="GPU" accent="var(--warn-2)" badge={<>
          {allGPUs.every(n => !n.reachable) && <span className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background:'color-mix(in srgb, var(--warn-2) 8%, transparent)', color:'var(--warn-2)', border:'1px solid color-mix(in srgb, var(--warn-2) 19%, transparent)' }}>EXPORTER NOT INSTALLED</span>}
        </>}/>
      </div>
      <div className="flex gap-2 flex-wrap mb-3">
        {allGPUs.map(n => {
          const gpu0 = n.gpus[0]
          const color = TYPE_COLORS[gpu0.type] ?? 'var(--violet)'
          return <span key={n.node} className="text-xs font-mono px-2 py-1 rounded" style={{ background:`${alpha(color, 8)}`, color, border:`1px solid ${alpha(color, 19)}` }}>{n.node} — {TYPE_LABELS[gpu0.type] ?? gpu0.type}</span>
        })}
      </div>
      <div className="mb-3 text-sm" style={{ color:'var(--text-soft)' }}>
        HyperProx can install the GPU reader for you. <a href="/settings/setup-checklist" style={{ color:'var(--accent)' }}>Set up monitoring</a>
      </div>
      <details>
      <summary className="text-xs font-mono mb-2 cursor-pointer" style={{ color:'var(--text-muted)' }}>Do it by hand instead</summary>
      {allSameSteps ? (
        <div className="space-y-1.5">
          <div className="text-sm text-gray-500 mb-1">Run on each Proxmox node:</div>
          {uniqueSteps.map((step, i) => {
            const isCmd = ['docker','apt','curl','systemctl'].some(p => step.startsWith(p))
            return (
              <div key={i} className="flex items-center gap-2">
                <span className="text-xs font-mono flex-1 truncate" style={{ color: isCmd ? 'var(--accent)' : 'var(--text-muted)' }}>{step}</span>
                {isCmd && <button onClick={() => { try { navigator.clipboard.writeText(step) } catch { const el = document.createElement('textarea'); el.value=step; document.body.appendChild(el); el.select(); document.execCommand('copy'); document.body.removeChild(el) } }} className="text-xs font-mono px-1.5 py-0.5 rounded flex-shrink-0" style={{ background:'color-mix(in srgb, var(--accent) 8%, transparent)', color:'var(--accent)', border:'1px solid color-mix(in srgb, var(--accent) 19%, transparent)' }}>copy</button>}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="space-y-2">
          {allGPUs.map(n => n.install && (
            <div key={n.node} className="rounded p-2" style={{ background:'var(--ground-deep)', border:'1px solid var(--text-faint)' }}>
              <div className="text-xs font-mono text-gray-500 mb-1">{n.node}:</div>
              {n.install.steps.map((step, i) => {
                const isCmd = ['docker','apt','curl','systemctl'].some(p => step.startsWith(p))
                return (
                  <div key={i} className="flex items-center gap-2">
                    <span className="text-xs font-mono flex-1 truncate" style={{ color: isCmd ? 'var(--accent)' : 'var(--text-muted)' }}>{step}</span>
                    {isCmd && <button onClick={() => { try { navigator.clipboard.writeText(step) } catch { const el = document.createElement('textarea'); el.value=step; document.body.appendChild(el); el.select(); document.execCommand('copy'); document.body.removeChild(el) } }} className="text-xs font-mono px-1.5 py-0.5 rounded flex-shrink-0" style={{ background:'color-mix(in srgb, var(--accent) 8%, transparent)', color:'var(--accent)', border:'1px solid color-mix(in srgb, var(--accent) 19%, transparent)' }}>copy</button>}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
      </details>
    </section>
  )
}

export type { GpuGuestRef }
