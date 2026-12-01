// =============================================================================
//  HyperProx — Ollama: what the plug-in reads, and what its buttons do
//
//  Reads (Ollama's own REST API, no login): the version, the installed models and their details (/api/tags), what is
//  loaded now and how it is split between GPU and CPU (/api/ps). Actions: pull a model (streamed, with a progress
//  bar), delete one, unload one, time one (a short benchmark), cancel a pull, and restart the Ollama service. Each is
//  audited before it runs and read back after. Nothing here touches a guest's GPU settings: a model on the CPU only
//  gets an explanation and a link to the Guests page.
// =============================================================================

import { stripAddresses } from '../redact-addresses'
import { CATALOG, FIT_WORDS, fitOf, quantHint, smallerFitting, type Fit, type HostFacts } from './catalog'
import type { OllamaIo } from './client'
import { PullTracker, type PullView } from './pulls'

const GB = 1024 ** 3

export interface LoadedView { sizeBytes: number; vramBytes: number; /** Share of the model held in GPU memory, 0 to 100. */ gpuPercent: number; expiresAt: string | null; contextLength: number | null }
export interface BenchResult { tokensPerSecond: number; evalCount: number; promptTokensPerSecond: number | null; loadMs: number | null; at: string; gpuPercent: number | null }
export interface ModelView {
  name: string
  sizeBytes: number
  family: string | null
  parameterSize: string | null
  quantization: string | null
  format: string | null
  modifiedAt: string | null
  loaded: LoadedView | null
  bench: BenchResult | null
}
/** The guest Ollama was found in, and how. */
export interface GuestView { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; cluster: string | null; how: 'picked' | 'self' | 'config' | 'live' | 'name' }
export interface GuestChoiceView { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; running: boolean; cluster: string | null }
export interface Recommendation { id: string; name: string; note: string; sizeGb: number; kind: string; fit: Fit; fitWords: string; installed: boolean; pulling: boolean }
export interface Consumer { id: string; name: string; detail: string; connected: boolean; usesThis: boolean | null; model: string | null; loadedNow: boolean; lastUsed: string | null }
export type ProblemFixAction = 'restart-service' | 'pull'
export interface Problem {
  id: string; severity: 'bad' | 'warn'; title: string; detail: string
  fix: { action: ProblemFixAction; model?: string; label: string; confirm: string } | null
  /** A page to go to instead of an automatic fix. */
  help: { label: string; href: string } | null
  /** The app-update button: this Ollama's guest and the version it would go to (the Updates machinery does the rest). */
  app?: { provider: 'ollama'; vmid: number; version: string; label: string; /** Set when the guest is on a remote cluster. */ cluster?: string | null } | null
  /** "Which container runs Ollama?": the page shows the picker beside this problem. */
  pick?: { label: string } | null
}
export interface Overview {
  answering: boolean
  error: string | null
  version: string | null
  latestVersion: string | null
  updateAvailable: boolean | null
  models: ModelView[]
  diskBytes: number
  loadedCount: number
  host: { name: string | null; ramBytes: number | null; gpu: { vendor: string; via: string } | null; vramBytes: number | null } | null
  recommendations: Recommendation[]
  consumers: Consumer[]
  pulls: PullView[]
  canRestart: boolean
  /** Where Ollama runs; null when HyperProx cannot tell (the page then asks). */
  guest: GuestView | null
  guestChoices: GuestChoiceView[]
  problems: Problem[]
}

export const ACTIONS = ['pull', 'delete', 'unload', 'benchmark', 'cancel-pull', 'restart-service'] as const
export type OllamaAction = typeof ACTIONS[number]

export class OllamaRefusal extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); this.name = 'OllamaRefusal' }
}

const text = (e: any) => stripAddresses(String(e?.message ?? e).replace(/[\u0000-\u001f]/g, ' ')).slice(0, 160)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown, max = 120): string | null => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, max) : null)

/** `name` and `name:latest` are one model. */
export const canon = (n: string) => (n.includes(':') ? n : `${n}:latest`).toLowerCase()

/** A name Ollama can pull: [namespace/]name[:tag], or a Hugging Face repository. No other registry host. */
export const MODEL_NAME = /^(hf\.co\/)?[a-z0-9][a-z0-9._-]{0,60}(\/[a-z0-9][a-z0-9._-]{0,60})?(:[a-z0-9][a-z0-9._-]{0,60})?$/i

export function parseModelsFromTags(tags: any): ModelView[] {
  const list: any[] = Array.isArray(tags?.models) ? tags.models : []
  return list.map(m => {
    const d = m?.details ?? {}
    return {
      name: str(m?.name ?? m?.model, 120) ?? '?',
      sizeBytes: num(m?.size) ?? 0,
      family: str(d.family, 40), parameterSize: str(d.parameter_size, 20), quantization: str(d.quantization_level, 20), format: str(d.format, 20),
      modifiedAt: str(m?.modified_at, 40), loaded: null, bench: null,
    }
  })
}

export function parseLoaded(ps: any): Map<string, LoadedView> {
  const out = new Map<string, LoadedView>()
  for (const m of Array.isArray(ps?.models) ? ps.models : []) {
    const name = str(m?.name ?? m?.model, 120)
    if (!name) continue
    const size = num(m?.size) ?? 0, vram = Math.min(num(m?.size_vram) ?? 0, size || Infinity)
    out.set(canon(name), {
      sizeBytes: size, vramBytes: vram, gpuPercent: size > 0 ? Math.round((vram / size) * 100) : 0,
      expiresAt: str(m?.expires_at, 40), contextLength: num(m?.context_length),
    })
  }
  return out
}

/** Tokens per second from a /api/generate answer, or null when it carries no timing. */
export function benchFrom(r: any, gpuPercent: number | null, at: string): BenchResult | null {
  const n = num(r?.eval_count), d = num(r?.eval_duration)
  if (!n || !d || n <= 0 || d <= 0) return null
  const pn = num(r?.prompt_eval_count), pd = num(r?.prompt_eval_duration), ld = num(r?.load_duration)
  return {
    tokensPerSecond: Math.round((n / (d / 1e9)) * 10) / 10, evalCount: n,
    promptTokensPerSecond: pn && pd && pd > 0 ? Math.round((pn / (pd / 1e9)) * 10) / 10 : null,
    loadMs: ld !== null ? Math.round(ld / 1e6) : null, at, gpuPercent,
  }
}

export const BENCH_PROMPT = 'Write the numbers from 1 to 60 in words, separated by commas, and nothing else.'

export interface BenchStore {
  get(model: string): Promise<BenchResult | null>
  put(model: string, r: BenchResult): Promise<void>
  delete(model: string): Promise<void>
}

export class MemoryBenchStore implements BenchStore {
  rows = new Map<string, BenchResult>()
  async get(m: string) { return this.rows.get(canon(m)) ?? null }
  async put(m: string, r: BenchResult) { this.rows.set(canon(m), r) }
  async delete(m: string) { this.rows.delete(canon(m)) }
}

export interface ConsumerSeed { id: string; name: string; detail: string; connected: boolean; usesThis: boolean | null; model: string | null; lastUsed?: string | null }

export interface OllamaDeps {
  /** The Ollama's client, or null when no address is known. */
  io(): Promise<OllamaIo | null>
  host(): Promise<HostFacts | null>
  /** The newest Ollama release, or null when it could not be read. */
  latest(): Promise<string | null>
  consumers(): Promise<ConsumerSeed[]>
  bench: BenchStore
  /** Whether the guest Ollama runs in is known and may be entered. */
  canRestart(): Promise<boolean>
  /** The guest Ollama runs in (null when it cannot be told) and every guest a person may pick. */
  guestView?(): Promise<{ guest: GuestView | null; choices: GuestChoiceView[] }>
  /** Restart the service in its guest. Throws OllamaRefusal when it cannot. */
  restart(): Promise<void>
  audit(action: string, details: Record<string, unknown>): Promise<void>
  /** Marks a pull as running work, so a deploy waits for it. */
  busy?: { start(id: string, label: string): void; end(id: string): void }
  now?(): number
  sleep?(ms: number): Promise<void>
}

const semver = (v: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1, 4).map(Number)
export function newer(latest: string | null, current: string | null): boolean | null {
  if (!latest || !current) return null
  const a = semver(latest), b = semver(current)
  if (a.length < 3 || b.length < 3) return null
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

export function problemsOf(o: {
  answering: boolean; error: string | null; models: ModelView[]; host: HostFacts | null; canRestart: boolean; pulls: PullView[]
  version: string | null; latestVersion: string | null; updateAvailable: boolean | null; guest?: GuestView | null
}): Problem[] {
  const out: Problem[] = []
  if (!o.answering) {
    out.push({
      id: 'not-answering', severity: 'bad', title: 'Ollama is not responding',
      detail: `HyperProx cannot reach Ollama${o.error ? ` (${o.error})` : ''}. It may be stopped, or it may be listening only on its own machine.`,
      fix: o.canRestart ? { action: 'restart-service', label: 'Restart Ollama', confirm: 'Restart the Ollama service in its container? Anything it is answering stops, and loaded models are unloaded; installed models stay.' } : null,
      help: null,
      pick: !o.guest ? { label: 'Which container runs Ollama?' } : null,
    })
    return out
  }
  const loaded = o.models.filter(m => m.loaded)
  const cpuOnly = loaded.filter(m => m.loaded!.sizeBytes > 0 && m.loaded!.vramBytes === 0)
  const partial = loaded.filter(m => m.loaded!.vramBytes > 0 && m.loaded!.gpuPercent < 100)
  if (cpuOnly.length) {
    const names = cpuOnly.map(m => m.name).join(', ')
    const detail = !o.host ? `${names} ${cpuOnly.length === 1 ? 'is' : 'are'} running on the CPU only, which is slow. A GPU shared with the machine Ollama runs on makes answers several times faster.`
      : o.host.gpu ? `${names} ${cpuOnly.length === 1 ? 'is' : 'are'} running on the CPU only, although a GPU is shared with ${o.host.name ?? 'its machine'}. Check that the driver inside matches the one on the node, then restart Ollama.`
      : `${names} ${cpuOnly.length === 1 ? 'is' : 'are'} running on the CPU only: no GPU is shared with ${o.host.name ?? 'the machine Ollama runs on'}. Share one on the Guests page (a container takes a GPU as a device); HyperProx does not change it here.`
    out.push({ id: 'cpu-only', severity: 'warn', title: 'Running on CPU only', detail, fix: null, help: { label: 'Open Guests', href: '/infrastructure' } })
  }
  if (partial.length) {
    out.push({ id: 'partial-gpu', severity: 'warn', title: 'Part of a model is on the CPU',
      detail: `${partial.map(m => `${m.name} (${m.loaded!.gpuPercent}% on the GPU)`).join(', ')} does not fit in video memory, so the rest runs on the CPU and answers slowly. A smaller model or a smaller quantisation fits.`, fix: null, help: null })
  }
  const ram = o.host?.ramBytes ?? null
  if (ram) {
    for (const m of o.models) {
      const fitsGpu = !!o.host?.vramBytes && m.sizeBytes <= o.host.vramBytes * 0.9
      if (m.sizeBytes > ram * 0.85 && !fitsGpu) {
        const alt = smallerFitting(m.name, m.sizeBytes, o.host)[0]
        out.push({
          id: `too-big:${m.name}`, severity: 'bad', title: `${m.name} is too big for this machine's memory`,
          detail: `It takes ${(m.sizeBytes / GB).toFixed(1)} GB and the machine has ${(ram / GB).toFixed(1)} GB. ${quantHint(m.name, m.quantization)}${alt ? ` Or pull ${alt.id}, which fits.` : ''}`,
          fix: alt ? { action: 'pull', model: alt.id, label: `Pull ${alt.id}`, confirm: `Pull ${alt.id} (about ${alt.sizeGb} GB) into Ollama? The download takes disk space and network bandwidth; nothing already installed is changed.` } : null,
          help: null,
        })
      }
    }
  }
  for (const p of o.pulls) {
    if (p.state === 'failed') {
      out.push({ id: `pull-failed:${p.model}`, severity: 'warn', title: `Pulling ${p.model} failed`, detail: p.error ?? 'Ollama stopped the download.',
        fix: { action: 'pull', model: p.model, label: 'Try again', confirm: `Pull ${p.model} into Ollama again? What was already downloaded is kept and resumed.` }, help: null })
    }
  }
  if (o.updateAvailable) {
    const g = o.guest ?? null
    out.push({ id: 'update', severity: 'warn', title: `Ollama ${o.latestVersion} is available`,
      detail: g
        ? `This Ollama runs ${o.version}, in ${g.name} (${g.type === 'lxc' ? 'container' : 'VM'} ${g.vmid}). Update it here: a snapshot is taken first where one is possible, it is stopped, upgraded and checked, and installed models are kept.`
        : `This Ollama runs ${o.version}. HyperProx does not know which container it runs in yet. Pick it from the list and HyperProx updates it from here; installed models are kept.`,
      fix: null, help: null, pick: g ? null : { label: 'Which container runs Ollama?' },
      app: g && o.latestVersion ? { provider: 'ollama', vmid: g.vmid, version: o.latestVersion, label: `Update Ollama to ${o.latestVersion}`, cluster: g.cluster } : null })
  } else if (!o.guest && !out.some(p => p.pick)) {
    out.push({ id: 'no-guest', severity: 'warn', title: 'HyperProx does not know which container runs Ollama',
      detail: 'Without it HyperProx cannot restart or update Ollama for you. Pick the container from the list; HyperProx remembers it.', fix: null, help: null, pick: { label: 'Which container runs Ollama?' } })
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1))
}

export function parseAction(b: unknown): { action: OllamaAction; model: string | null } {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new OllamaRefusal('bad_request', 'Send a JSON body.')
  const { action, model } = b as Record<string, unknown>
  if (!(ACTIONS as readonly string[]).includes(action as string)) throw new OllamaRefusal('bad_request', 'Unknown action.')
  const needsModel = action !== 'restart-service'
  if (!needsModel) return { action: action as OllamaAction, model: null }
  if (typeof model !== 'string' || !MODEL_NAME.test(model.trim())) throw new OllamaRefusal('bad_request', 'Name a model such as llama3.2:3b.')
  return { action: action as OllamaAction, model: model.trim() }
}

export class OllamaService {
  readonly pulls: PullTracker
  private benching = false
  constructor(private d: OllamaDeps) { this.pulls = new PullTracker({ now: d.now, busy: d.busy }) }

  private now = () => (this.d.now ? this.d.now() : Date.now())
  private sleep = (ms: number) => (this.d.sleep ? this.d.sleep(ms) : new Promise<void>(r => setTimeout(r, ms)))

  private async requireIo(): Promise<OllamaIo> {
    const io = await this.d.io()
    if (!io) throw new OllamaRefusal('not_connected', 'HyperProx does not know an Ollama yet. Connect one on the AI page, or install one from the Catalogue.', 409)
    return io
  }

  /** Whether a read of Ollama is possible at all (an address is known). */
  async connected(): Promise<boolean> { return !!(await this.d.io().catch(() => null)) }

  async overview(): Promise<Overview> {
    const io = await this.requireIo()
    const [ver, tags, ps] = await Promise.all([
      io.get('/api/version', 8_000).catch((e: unknown) => ({ __error: text(e) })),
      io.get('/api/tags', 15_000).catch((e: unknown) => ({ __error: text(e) })),
      io.get('/api/ps', 10_000).catch(() => null),
    ])
    const answering = !(ver as any)?.__error || !(tags as any)?.__error
    const error = answering ? null : text((ver as any).__error ?? (tags as any).__error)
    const [host, latest, seeds, canRestart, gv] = await Promise.all([
      this.d.host().catch(() => null), answering ? this.d.latest().catch(() => null) : Promise.resolve(null),
      this.d.consumers().catch(() => [] as ConsumerSeed[]), this.d.canRestart().catch(() => false),
      this.d.guestView ? this.d.guestView().catch(() => null) : Promise.resolve(null),
    ])
    const version = answering && typeof (ver as any)?.version === 'string' ? String((ver as any).version).slice(0, 30) : null
    const models = answering && !(tags as any)?.__error ? parseModelsFromTags(tags) : []
    const loaded = parseLoaded(ps)
    for (const m of models) { m.loaded = loaded.get(canon(m.name)) ?? null; m.bench = await this.d.bench.get(m.name).catch(() => null) }
    const loadedNames = new Set(loaded.keys())
    const pulls = this.pulls.list()
    const installed = new Set(models.map(m => canon(m.name)))
    const pulling = new Set(pulls.filter(p => p.state === 'running').map(p => canon(p.model)))
    const recommendations: Recommendation[] = CATALOG.map(c => {
      const fit = fitOf(c.sizeGb, host)
      return { id: c.id, name: c.name, note: c.note, sizeGb: c.sizeGb, kind: c.kind, fit, fitWords: FIT_WORDS[fit], installed: installed.has(canon(c.id)), pulling: pulling.has(canon(c.id)) }
    })
    const consumers: Consumer[] = seeds.map(s => ({
      id: s.id, name: s.name, detail: s.detail, connected: s.connected, usesThis: s.usesThis, model: s.model,
      loadedNow: !!s.model && loadedNames.has(canon(s.model)), lastUsed: s.lastUsed ?? null,
    }))
    const updateAvailable = newer(latest, version)
    return {
      answering, error, version, latestVersion: latest, updateAvailable, models,
      diskBytes: models.reduce((a, m) => a + m.sizeBytes, 0), loadedCount: loaded.size,
      host: host ? { name: host.name, ramBytes: host.ramBytes, gpu: host.gpu, vramBytes: host.vramBytes } : null,
      recommendations, consumers, pulls, canRestart, guest: gv?.guest ?? null, guestChoices: gv?.choices ?? [],
      problems: problemsOf({ answering, error, models, host, canRestart, pulls, version, latestVersion: latest, updateAvailable, guest: gv?.guest ?? null }),
    }
  }

  /** Model details for a drawer: context length, capabilities, template presence. Read-only. */
  async show(model: string): Promise<{ contextLength: number | null; capabilities: string[]; architecture: string | null }> {
    if (!MODEL_NAME.test(model)) throw new OllamaRefusal('bad_request', 'Name a model such as llama3.2:3b.')
    const io = await this.requireIo()
    const r = await io.post('/api/show', { model }, 15_000).catch((e: unknown) => { throw new OllamaRefusal('unreachable', `Ollama could not describe that model (${text(e)}).`, 502) })
    const info = r?.model_info && typeof r.model_info === 'object' ? r.model_info : {}
    const ctxKey = Object.keys(info).find(k => k.endsWith('.context_length'))
    return {
      contextLength: ctxKey ? num(info[ctxKey]) : null,
      capabilities: (Array.isArray(r?.capabilities) ? r.capabilities : []).map((c: unknown) => str(c, 30)).filter(Boolean) as string[],
      architecture: str(info['general.architecture'], 30),
    }
  }

  async run(raw: unknown, actor: string): Promise<{ message: string }> {
    const { action, model } = parseAction(raw)
    const io = await this.requireIo()

    if (action === 'restart-service') {
      if (!(await this.d.canRestart().catch(() => false))) throw new OllamaRefusal('no_guest', 'HyperProx does not know which container Ollama runs in, so it cannot restart it. Pick the container on this page first.', 409)
      await this.d.audit('ollama.restart-service', { by: actor })
      await this.d.restart()
      for (let i = 0; i < 15; i++) {
        if (await io.get('/api/version', 4_000).then(() => true, () => false)) return { message: 'Ollama was restarted and answers again.' }
        await this.sleep(2_000)
      }
      throw new OllamaRefusal('not_applied', 'Ollama was restarted but does not answer yet. Give it a minute, then read again.', 502)
    }

    const m = model!
    if (action === 'pull') {
      const running = this.pulls.list().filter(p => p.state === 'running')
      if (running.some(p => canon(p.model) === canon(m))) throw new OllamaRefusal('already', `${m} is already being pulled.`, 409)
      if (running.length >= 2) throw new OllamaRefusal('busy', 'Two models are being pulled already. Wait for one to finish.', 409)
      await this.d.audit('ollama.pull', { by: actor, model: m })
      this.pulls.start(io, m)
      return { message: `Pulling ${m}. The bar shows how far it has got.` }
    }

    if (action === 'cancel-pull') {
      if (!this.pulls.cancel(m)) throw new OllamaRefusal('not_found', `${m} is not being pulled.`, 404)
      await this.d.audit('ollama.cancel-pull', { by: actor, model: m })
      return { message: `Stopped pulling ${m}. What was downloaded is kept, so pulling it again resumes.` }
    }

    const tags = parseModelsFromTags(await io.get('/api/tags', 15_000).catch((e: unknown) => { throw new OllamaRefusal('unreachable', `Ollama does not answer (${text(e)}). Nothing was changed.`, 502) }))
    const have = tags.find(t => canon(t.name) === canon(m))
    if (!have) throw new OllamaRefusal('not_found', `${m} is not installed.`, 404)

    if (action === 'delete') {
      await this.d.audit('ollama.delete', { by: actor, model: have.name })
      await io.del('/api/delete', { model: have.name, name: have.name }, 30_000).catch((e: unknown) => { throw new OllamaRefusal('failed', `Ollama did not delete it (${text(e)}).`, 502) })
      const back = parseModelsFromTags(await io.get('/api/tags', 15_000).catch(() => null))
      if (back.some(t => canon(t.name) === canon(have.name))) throw new OllamaRefusal('not_applied', 'Ollama still lists the model.', 502)
      await this.d.bench.delete(have.name).catch(() => {})
      return { message: `${have.name} was deleted, freeing ${(have.sizeBytes / GB).toFixed(1)} GB.` }
    }

    if (action === 'unload') {
      const isLoaded = () => io.get('/api/ps', 10_000).then(ps => parseLoaded(ps).has(canon(have.name)), () => true)
      if (!(await isLoaded())) return { message: `${have.name} is not loaded.` }
      await this.d.audit('ollama.unload', { by: actor, model: have.name })
      await io.post('/api/generate', { model: have.name, keep_alive: 0, stream: false }, 30_000).catch((e: unknown) => { throw new OllamaRefusal('failed', `Ollama did not unload it (${text(e)}).`, 502) })
      for (let i = 0; i < 6; i++) { if (!(await isLoaded())) return { message: `${have.name} was unloaded and its memory is free.` }; await this.sleep(500) }
      throw new OllamaRefusal('not_applied', 'Ollama still shows the model as loaded.', 502)
    }

    // benchmark
    if (this.benching) throw new OllamaRefusal('busy', 'A speed test is already running.', 409)
    this.benching = true
    try {
      await this.d.audit('ollama.benchmark', { by: actor, model: have.name })
      const r = await io.post('/api/generate', { model: have.name, prompt: BENCH_PROMPT, stream: false, options: { num_predict: 96, temperature: 0, seed: 1 } }, 240_000)
        .catch((e: unknown) => { throw new OllamaRefusal('failed', `The speed test did not finish (${text(e)}).`, 502) })
      const ps = parseLoaded(await io.get('/api/ps', 10_000).catch(() => null))
      const res = benchFrom(r, ps.get(canon(have.name))?.gpuPercent ?? null, new Date(this.now()).toISOString())
      if (!res) throw new OllamaRefusal('no_result', 'Ollama answered without timings, so no speed could be worked out.', 502)
      await this.d.bench.put(have.name, res)
      return { message: `${have.name} answers at ${res.tokensPerSecond} tokens per second.` }
    } finally { this.benching = false }
  }
}
