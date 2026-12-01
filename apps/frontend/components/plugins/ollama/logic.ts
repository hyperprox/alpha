// =============================================================================
//  HyperProx — the Ollama plug-in page: the pure parts (tested on their own)
// =============================================================================

export interface Loaded { sizeBytes: number; vramBytes: number; gpuPercent: number; expiresAt: string | null; contextLength: number | null }
export interface Bench { tokensPerSecond: number; evalCount: number; promptTokensPerSecond: number | null; loadMs: number | null; at: string; gpuPercent: number | null }
export interface Model {
  name: string; sizeBytes: number; family: string | null; parameterSize: string | null; quantization: string | null; format: string | null
  modifiedAt: string | null; loaded: Loaded | null; bench: Bench | null
}
export type Fit = 'gpu' | 'cpu' | 'tight' | 'no' | 'unknown'
export interface Recommendation { id: string; name: string; note: string; sizeGb: number; kind: string; fit: Fit; fitWords: string; installed: boolean; pulling: boolean }
export interface Consumer { id: string; name: string; detail: string; connected: boolean; usesThis: boolean | null; model: string | null; loadedNow: boolean; lastUsed: string | null }
export interface PullView { model: string; state: 'running' | 'done' | 'failed'; status: string; percent: number | null; completedBytes: number; totalBytes: number; error: string | null; startedAt: string }
export type FixAction = 'restart-service' | 'pull'
export interface Problem {
  id: string; severity: 'bad' | 'warn'; title: string; detail: string
  fix: { action: FixAction; model?: string; label: string; confirm: string } | null
  help: { label: string; href: string } | null
  /** The Update button: the guest and the version it goes to. The Updates machinery does the work (AppUpdateDialog). */
  app?: { provider: string; vmid: number; version: string; label: string; cluster?: string | null } | null
  /** "Which container runs Ollama?": the picker is drawn under the problem. */
  pick?: { label: string } | null
}
export interface Overview {
  answering: boolean; error: string | null; version: string | null; latestVersion: string | null; updateAvailable: boolean | null
  models: Model[]; diskBytes: number; loadedCount: number
  host: { name: string | null; ramBytes: number | null; gpu: { vendor: string; via: string } | null; vramBytes: number | null } | null
  recommendations: Recommendation[]; consumers: Consumer[]; pulls: PullView[]; canRestart: boolean; problems: Problem[]
  guest?: { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; cluster: string | null; how: string } | null
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function size(bytes: number | null | undefined): string {
  if (!bytes) return '—'
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** Loaded models first, then the largest. */
export const shelfOrder = (m: Model[]) => [...m].sort((a, b) => Number(!!b.loaded) - Number(!!a.loaded) || b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name))

/** The line under a model's name: family, parameters, quantisation. */
export const modelFacts = (m: Pick<Model, 'family' | 'parameterSize' | 'quantization'>) => [m.family, m.parameterSize, m.quantization].filter(Boolean).join(' · ') || 'no details'

/** Where a loaded model runs, in words. */
export function placement(l: Loaded | null): { text: string; tone: 'good' | 'warn' | 'crit' | 'dim' } {
  if (!l) return { text: 'on disk', tone: 'dim' }
  if (l.gpuPercent >= 100) return { text: 'all on the GPU', tone: 'good' }
  if (l.gpuPercent <= 0) return { text: 'CPU only', tone: 'warn' }
  return { text: `${l.gpuPercent}% GPU, ${100 - l.gpuPercent}% CPU`, tone: 'warn' }
}

/** "unloads in 4 min", from Ollama's expires_at. Ollama's far-future stamp (kept loaded) reads "stays loaded". */
export function expiry(expiresAt: string | null, now: number): string {
  if (!expiresAt) return 'loaded'
  const t = Date.parse(expiresAt)
  if (!Number.isFinite(t)) return 'loaded'
  const s = Math.round((t - now) / 1000)
  if (s > 365 * 86400) return 'stays loaded'
  if (s <= 0) return 'unloading'
  return s < 90 ? `unloads in ${s} s` : `unloads in ${Math.round(s / 60)} min`
}

/** The top of a speed gauge: a round number above the figure, never below 40. */
export const gaugeMax = (tps: number) => Math.max(40, Math.ceil(tps / 20) * 20)

export const fitTone = (f: Fit): 'good' | 'warn' | 'bad' | 'accent' => f === 'gpu' ? 'good' : f === 'cpu' ? 'accent' : f === 'tight' ? 'warn' : f === 'no' ? 'bad' : 'accent'

/** Recommendations to show: what fits first, then smaller first; installed ones last. */
export function shownRecommendations(r: Recommendation[]): Recommendation[] {
  const rank: Record<Fit, number> = { gpu: 0, cpu: 1, tight: 2, unknown: 3, no: 4 }
  return [...r].sort((a, b) => Number(a.installed) - Number(b.installed) || rank[a.fit] - rank[b.fit] || a.sizeGb - b.sizeGb)
}

/** Whether the page should keep re-reading (a pull is running). */
export const anyPulling = (o: Overview | null) => !!o?.pulls.some(p => p.state === 'running')

export const MODEL_NAME = /^(hf\.co\/)?[a-z0-9][a-z0-9._-]{0,60}(\/[a-z0-9][a-z0-9._-]{0,60})?(:[a-z0-9][a-z0-9._-]{0,60})?$/i
