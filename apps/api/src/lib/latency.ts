// =============================================================================
//  HyperProx — how long each route takes to answer
//
//  Every response's time is kept per route (the route pattern, never the address with its ids). Once an hour one line
//  per route goes to the log with the hour's and the day's count, p50, p95 and slowest, so a slow route shows up in
//  the journal with numbers. Memory is bounded: at most 300 routes and 2000 samples per route per window.
// =============================================================================

const CAP = 2000
const ROUTES = 300

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[i]
}

export interface RouteStats { route: string; n: number; p50: number; p95: number; max: number }

function stats(route: string, xs: number[]): RouteStats {
  const s = [...xs].sort((a, b) => a - b)
  return { route, n: xs.length, p50: Math.round(percentile(s, 0.5)), p95: Math.round(percentile(s, 0.95)), max: Math.round(s[s.length - 1] ?? 0) }
}

export class LatencyLog {
  private hour = new Map<string, number[]>()
  private day = new Map<string, number[]>()
  private dayStart: number

  constructor(private now: () => number = Date.now) { this.dayStart = now() }

  record(route: string, ms: number): void {
    if (!Number.isFinite(ms)) return
    for (const m of [this.hour, this.day]) {
      let a = m.get(route)
      if (!a) { if (m.size >= ROUTES) return; a = []; m.set(route, a) }
      if (a.length < CAP) a.push(ms)
      else a[Math.floor(Math.random() * CAP)] = ms
    }
  }

  /** The hour's and the day's numbers per route, slowest p95 first; starts a new hour (and a new day after 24 hours). */
  rollover(): Array<{ hour: RouteStats; day: RouteStats }> {
    const out = [...this.hour.entries()].map(([route, xs]) => ({ hour: stats(route, xs), day: stats(route, this.day.get(route) ?? xs) }))
    out.sort((a, b) => b.hour.p95 - a.hour.p95)
    this.hour = new Map()
    if (this.now() - this.dayStart >= 24 * 3_600_000) { this.day = new Map(); this.dayStart = this.now() }
    return out
  }
}

export function startLatencyLog(log: (m: string) => void, opts: { everyMs?: number; log?: LatencyLog } = {}): { record: (route: string, ms: number) => void; stop: () => void; flush: () => void } {
  const l = opts.log ?? new LatencyLog()
  const flush = () => {
    for (const r of l.rollover().slice(0, 60)) {
      log(`[latency] ${r.hour.route} hour n=${r.hour.n} p50=${r.hour.p50}ms p95=${r.hour.p95}ms max=${r.hour.max}ms | day n=${r.day.n} p95=${r.day.p95}ms`)
    }
  }
  const t = setInterval(flush, opts.everyMs ?? 3_600_000)
  t.unref?.()
  return { record: (route, ms) => l.record(route, ms), stop: () => clearInterval(t), flush }
}
