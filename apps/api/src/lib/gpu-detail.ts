// =============================================================================
//  HyperProx — the GPU figures Prometheus does not carry: video engines, clocks, fan, performance state,
//  throttle reason, PCIe link and encoder sessions (NVIDIA), and every process using a GPU with its guest.
//
//  One read-only script goes to each node over HyperProx's existing node login (stdin, never a file on the
//  node). It only asks: nvidia-smi queries and pmon, and the DRM lines of /proc fdinfo. It loads nothing on the
//  GPU and never touches a driver. The reader below is pure so it can be tested without a node.
//
//  Nothing here throws: a figure the hardware does not give is null.
// =============================================================================

export interface GpuProc {
  pid: number
  /** The process name as the kernel knows it ("Plex Transcoder"). */
  name: string
  /** The container or VM it runs in, from its cgroup; null for a process on the node itself. */
  vmid: number | null
  /** GPU memory it holds, in bytes, when the driver says. */
  memBytes: number | null
  /** NVIDIA: compute or graphics. */
  kind: 'compute' | 'graphics' | 'both' | null
  /** NVIDIA, last sample: shader, encoder and decoder use, 0-100. */
  sm: number | null
  enc: number | null
  dec: number | null
}

export interface NvDetail {
  index: number
  encPct: number | null
  decPct: number | null
  clockMHz: number | null
  memClockMHz: number | null
  fanPct: number | null
  pstate: string | null
  throttleMask: number | null
  pcie: { gen: number; width: number; maxGen: number | null; maxWidth: number | null } | null
  encSessions: number | null
  encFps: number | null
  powerLimitW: number | null
}

export interface NodeDetail {
  nvidia: NvDetail[]
  /** NVIDIA processes by GPU index. */
  nvProcs: Record<number, GpuProc[]>
  /** Processes holding the built-in graphics (Intel or AMD, by DRM fdinfo). */
  drmProcs: GpuProc[]
}

/** Read-only. Sent on stdin to `bash -s`. */
export const GPU_DETAIL_SCRIPT = [
  "if command -v nvidia-smi >/dev/null 2>&1; then",
  "  echo '#NV'",
  "  nvidia-smi --query-gpu=index,utilization.encoder,utilization.decoder,clocks.gr,clocks.mem,fan.speed,pstate,clocks_throttle_reasons.active,pcie.link.gen.current,pcie.link.width.current,pcie.link.gen.max,pcie.link.width.max,encoder.stats.sessionCount,encoder.stats.averageFps,power.limit --format=csv,noheader,nounits 2>/dev/null",
  "  echo '#PMON'",
  "  nvidia-smi pmon -c 1 -s um 2>/dev/null | while read -r idx pid type sm mem enc dec jpg ofa fb ccpm cmd; do",
  "    case \"$idx\" in '#'*) continue;; esac",
  "    ct=$(grep -oP '(?<=lxc/)\\d+|(?<=qemu/)\\d+' /proc/$pid/cgroup 2>/dev/null | head -1)",
  "    echo \"$idx|$pid|$type|$sm|$enc|$dec|$fb|$ct|$cmd\"",
  "  done",
  "fi",
  "echo '#DRM'",
  "grep -H -E '^(drm-driver|drm-client-id|drm-memory-[a-z0-9]+|drm-resident-[a-z0-9]+):' /proc/[0-9]*/fdinfo/* 2>/dev/null | head -4000",
  "echo '#PIDS'",
  "for p in $(grep -l '^drm-driver:' /proc/[0-9]*/fdinfo/* 2>/dev/null | cut -d/ -f3 | sort -u | head -200); do",
  "  echo \"$p|$(grep -oP '(?<=lxc/)\\d+|(?<=qemu/)\\d+' /proc/$p/cgroup 2>/dev/null | head -1)|$(cat /proc/$p/comm 2>/dev/null)\"",
  "done",
  "true",
].join('\n')

const num = (s: string | undefined): number | null => {
  const t = String(s ?? '').trim()
  if (!t || /n\/a|not supported|\[not/i.test(t) || t === '-') return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

/** "1234 KiB" / "2 MiB" to bytes (fdinfo gives KiB when no unit is written). */
function bytesOf(v: string): number | null {
  const m = /^\s*(\d+)\s*(B|KiB|MiB|GiB)?\s*$/i.exec(v)
  if (!m) return null
  const mul: Record<string, number> = { b: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 }
  return Number(m[1]) * mul[(m[2] ?? 'KiB').toLowerCase()]
}

/** What the throttle bitmask means, in plain words. Null when nothing is slowing the card. */
export function throttleWords(mask: number | null): string | null {
  if (mask === null) return null
  if (mask & (0x40 | 0x20)) return 'slowed down: too hot'
  if (mask & 0x8) return 'slowed down: hardware slowdown'
  if (mask & (0x80 | 0x4)) return 'slowed down: power limit'
  if (mask & 0x2) return 'clocks set by an application'
  return null
}

/** The performance state in words: P0 is full speed, P8 and above is idle. */
export function pstateWords(p: string | null): string | null {
  const n = /^P(\d+)$/i.exec(p ?? '')
  if (!n) return null
  const v = Number(n[1])
  return v === 0 ? 'full speed (P0)' : v <= 2 ? `working (P${v})` : v <= 5 ? `light load (P${v})` : `idle (P${v})`
}

export function parseGpuDetail(out: string): NodeDetail {
  const res: NodeDetail = { nvidia: [], nvProcs: {}, drmProcs: [] }
  const sections: Record<string, string[]> = {}
  let cur = ''
  for (const line of String(out ?? '').split('\n')) {
    if (/^#(NV|PMON|DRM|PIDS)$/.test(line.trim())) { cur = line.trim(); sections[cur] = []; continue }
    if (cur && line.trim()) sections[cur].push(line)
  }
  for (const l of sections['#NV'] ?? []) {
    const f = l.split(',').map(x => x.trim())
    if (f.length < 15) continue
    const idx = num(f[0])
    if (idx === null) continue
    const mask = /^0x[0-9a-f]+$/i.test(f[7]) ? parseInt(f[7], 16) : null
    const gen = num(f[8]), width = num(f[9])
    res.nvidia.push({
      index: idx, encPct: num(f[1]), decPct: num(f[2]), clockMHz: num(f[3]), memClockMHz: num(f[4]), fanPct: num(f[5]),
      pstate: /^P\d+$/i.test(f[6]) ? f[6].toUpperCase() : null, throttleMask: mask,
      pcie: gen !== null && width !== null ? { gen, width, maxGen: num(f[10]), maxWidth: num(f[11]) } : null,
      encSessions: num(f[12]), encFps: num(f[13]), powerLimitW: num(f[14]),
    })
  }
  for (const l of sections['#PMON'] ?? []) {
    const f = l.split('|')
    if (f.length < 9) continue
    const idx = Number(f[0]), pid = Number(f[1])
    if (!Number.isFinite(idx) || !pid) continue
    const fb = num(f[6])
    const t = f[2].trim()
    const p: GpuProc = {
      pid, name: f.slice(8).join('|').trim() || 'process', vmid: /^\d+$/.test(f[7]) ? Number(f[7]) : null,
      memBytes: fb === null ? null : fb * 1024 * 1024, kind: t === 'C' ? 'compute' : t === 'G' ? 'graphics' : t === 'C+G' ? 'both' : null,
      sm: num(f[3]), enc: num(f[4]), dec: num(f[5]),
    }
    ;(res.nvProcs[idx] ??= []).push(p)
  }
  // DRM clients: "/proc/PID/fdinfo/FD:key:\tvalue". One client may be open on several descriptors; count it once.
  const meta = new Map<number, { vmid: number | null; name: string }>()
  for (const l of sections['#PIDS'] ?? []) {
    const [pid, ct, ...nm] = l.split('|')
    if (/^\d+$/.test(pid)) meta.set(Number(pid), { vmid: /^\d+$/.test(ct) ? Number(ct) : null, name: nm.join('|').trim() })
  }
  const perFd = new Map<string, { pid: number; client: string; mem: number }>()
  for (const l of sections['#DRM'] ?? []) {
    const m = /^\/proc\/(\d+)\/fdinfo\/(\d+):(drm-[a-z0-9-]+):\s*(.*)$/.exec(l)
    if (!m) continue
    const key = `${m[1]}/${m[2]}`
    const e = perFd.get(key) ?? { pid: Number(m[1]), client: '', mem: 0 }
    if (m[3] === 'drm-client-id') e.client = m[4].trim()
    else if (/^drm-(memory|resident)-/.test(m[3])) e.mem += bytesOf(m[4]) ?? 0
    perFd.set(key, e)
  }
  const clients = new Map<string, { pid: number; mem: number }>()
  for (const [key, e] of perFd) {
    const id = `${e.pid}:${e.client || key}`
    const prev = clients.get(id)
    if (!prev || e.mem > prev.mem) clients.set(id, { pid: e.pid, mem: e.mem })
  }
  const byPid = new Map<number, number>()
  for (const c of clients.values()) byPid.set(c.pid, (byPid.get(c.pid) ?? 0) + c.mem)
  for (const [pid, mem] of byPid) {
    const mt = meta.get(pid)
    res.drmProcs.push({ pid, name: mt?.name || 'process', vmid: mt?.vmid ?? null, memBytes: mem > 0 ? mem : null, kind: null, sm: null, enc: null, dec: null })
  }
  res.drmProcs.sort((a, b) => (b.memBytes ?? 0) - (a.memBytes ?? 0) || a.pid - b.pid)
  return res
}

// ── reading it from a node ──────────────────────────────────────────────────

const CACHE_MS = 10_000
const cache = new Map<string, { at: number; value: NodeDetail | null }>()
export function _resetGpuDetailCache(): void { cache.clear() }

export async function readNodeDetail(node: string, hostOf: (node: string) => Promise<string>, now: number = Date.now()): Promise<NodeDetail | null> {
  const hit = cache.get(node)
  if (hit && now - hit.at < (hit.value ? CACHE_MS : 60_000)) return hit.value
  let value: NodeDetail | null = null
  try {
    const { nodeExec } = await import('./node-exec')
    const r = await nodeExec(node, 'bash -s', { host: hostOf, input: GPU_DETAIL_SCRIPT, timeoutMs: 8_000, maxOutputBytes: 512 * 1024 })
    if (r && r.code === 0) value = parseGpuDetail(r.output)
  } catch { value = null }
  cache.set(node, { at: now, value })
  return value
}
