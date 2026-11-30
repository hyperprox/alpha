// =============================================================================
//  HyperProx — Ollama: model pulls in progress
//
//  A pull is started and then watched, not waited for: Ollama streams one line per step (a status, and for each layer
//  a digest with total and completed bytes), and this keeps the running totals for the page's progress bar. A pull
//  registers as running work, so a deploy waits for it. Finished and failed pulls are kept for ten minutes.
// =============================================================================

import { stripAddresses } from '../redact-addresses'
import type { OllamaIo } from './client'

export interface PullView {
  model: string
  state: 'running' | 'done' | 'failed'
  status: string
  /** 0 to 100, or null before the layer sizes are known. */
  percent: number | null
  completedBytes: number
  totalBytes: number
  error: string | null
  startedAt: string
}

interface Job extends PullView { layers: Map<string, { total: number; completed: number }>; ctl: AbortController; endedMs: number | null; cancelled: boolean }

const KEEP_MS = 10 * 60_000
const safe = (s: unknown) => stripAddresses(String(s ?? '').replace(/[\u0000-\u001f]/g, ' ')).slice(0, 160)

export class PullTracker {
  private jobs = new Map<string, Job>()
  constructor(private o: { now?: () => number; busy?: { start(id: string, label: string): void; end(id: string): void } } = {}) {}
  private now = () => (this.o.now ? this.o.now() : Date.now())
  private key = (m: string) => (m.includes(':') ? m : `${m}:latest`).toLowerCase()
  private busyId = (m: string) => `ollama-pull-${this.key(m).replace(/[^a-z0-9._-]/g, '_').slice(0, 60)}`

  list(): PullView[] {
    for (const [k, j] of this.jobs) if (j.endedMs !== null && this.now() - j.endedMs > KEEP_MS) this.jobs.delete(k)
    return [...this.jobs.values()].map(({ layers: _l, ctl: _c, endedMs: _e, cancelled: _x, ...v }) => ({ ...v }))
      .sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || b.startedAt.localeCompare(a.startedAt))
  }

  /** Begin pulling; returns at once. The work is watched through list(). */
  start(io: OllamaIo, model: string): void {
    const ctl = new AbortController()
    const job: Job = { model, state: 'running', status: 'starting', percent: null, completedBytes: 0, totalBytes: 0, error: null, startedAt: new Date(this.now()).toISOString(), layers: new Map(), ctl, endedMs: null, cancelled: false }
    this.jobs.set(this.key(model), job)
    try { this.o.busy?.start(this.busyId(model), `Pulling the model ${model}`) } catch { /* a marker that cannot be written must not stop a pull */ }
    const finish = () => { job.endedMs = this.now(); try { this.o.busy?.end(this.busyId(model)) } catch { /* gone */ } }
    void io.stream('/api/pull', { model, name: model, stream: true }, line => {
      if (typeof line?.error === 'string') { job.state = 'failed'; job.error = safe(line.error); return }
      if (typeof line?.status === 'string') job.status = safe(line.status)
      if (typeof line?.digest === 'string' && Number.isFinite(line.total) && line.total > 0) {
        job.layers.set(line.digest, { total: line.total, completed: Number.isFinite(line.completed) ? Math.min(line.completed, line.total) : 0 })
        let t = 0, c = 0
        for (const l of job.layers.values()) { t += l.total; c += l.completed }
        job.totalBytes = t; job.completedBytes = c; job.percent = t > 0 ? Math.min(99, Math.floor((c / t) * 100)) : null
      }
      if (line?.status === 'success') { job.percent = 100; job.completedBytes = job.totalBytes }
    }, { signal: ctl.signal }).then(() => {
      if (job.state === 'running') { if (job.status === 'success') job.state = 'done'; else { job.state = 'failed'; job.error = job.error ?? 'Ollama closed the download before it finished.' } }
    }).catch(e => {
      if (job.cancelled) { this.jobs.delete(this.key(model)); return }
      job.state = 'failed'; job.error = safe(e?.message ?? e)
    }).finally(() => { if (!job.cancelled) finish(); else { try { this.o.busy?.end(this.busyId(model)) } catch { /* gone */ } } })
  }

  cancel(model: string): boolean {
    const j = this.jobs.get(this.key(model))
    if (!j || j.state !== 'running') return false
    j.cancelled = true; j.ctl.abort()
    return true
  }
}
