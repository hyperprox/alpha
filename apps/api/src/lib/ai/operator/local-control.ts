// =============================================================================
//  HyperProx AI operator — starting, stopping and watching the local model
//
//  The local tier is a server on the network. Two kinds can be controlled from here:
//    llama-server  a systemd service in a guest (found by the port in the address). Start and stop it with systemctl,
//                  from the node, the way Remote access does. "On CPU" starts it with a runtime drop-in under /run that
//                  turns the GPU layers off and hides the GPU, so a reboot or the next normal start puts it back.
//    ollama        loaded through its own API (keep_alive), unloaded the same way.
//  Before a start on the GPU, the free video memory is read. When loading would squeeze what shares the GPU (Plex,
//  Tunarr) the start is refused with the numbers and two ways out: on the CPU, or anyway. Nothing here ever stops
//  another guest. A server HyperProx started is stopped again after it has sat idle (a setting, 15 minutes by default),
//  so the GPU goes back to Plex. A server somebody else started is never stopped automatically.
//
//  Everything outside the model (guest, scripts, GPU figures, Ollama, the stored runtime row) comes in through
//  LocalDeps, so tests run with no network. The only commands sent to a guest are the fixed scripts below; the one
//  value put in them is a unit name checked against UNIT_NAME.
// =============================================================================

import type { LocalHealth, LocalState } from './local-health'
import { LOCAL_STATE_WORD } from './local-health'
import type { OperatorSettings } from './types'

const GB = 1024 ** 3
/** Video memory left for a transcode after the model is loaded. */
export const HEADROOM_BYTES = 1 * GB
export const UNIT_NAME = /^[A-Za-z0-9_.@-]{1,80}\.service$/

export type ServerKind = 'llama-server' | 'ollama'
export type RunMode = 'gpu' | 'cpu'
export type StartMode = 'auto' | 'cpu' | 'anyway'
export const START_MODES: readonly StartMode[] = ['auto', 'cpu', 'anyway']

export interface GuestRef { vmid: number; type: 'lxc' | 'qemu'; name: string; node: string }
/** What one read-only look inside the guest found. */
export interface ServerFacts { unit: string | null; active: boolean; exec: string; modelBytes: number | null; ramAvailBytes: number | null; onCpu: boolean }
export interface GpuFacts { hasGpu: boolean; totalBytes: number | null; usedBytes: number | null; /** Other running guests that share the GPU, by name. */ users: string[] }
export interface OllamaFacts { modelBytes: number | null; loaded: boolean; onGpu: boolean | null }

export interface Runtime {
  /** HyperProx started it, so HyperProx may stop it. */
  startedByUs: boolean
  startedAt: number
  lastUsedAt: number
  mode: RunMode | null
  kind: ServerKind | null
  vramBefore: number | null
  /** Video memory the model really took the last time it loaded on the GPU. */
  learnedBytes: number | null
  /** Seconds the last load took. */
  lastLoadS: number | null
}
export const emptyRuntime = (): Runtime => ({ startedByUs: false, startedAt: 0, lastUsedAt: 0, mode: null, kind: null, vramBefore: null, learnedBytes: null, lastLoadS: null })

export interface LocalDeps {
  settings(): Promise<OperatorSettings>
  health(fresh: boolean): Promise<LocalHealth>
  /** The running guest whose address is the server's, or null. */
  findGuest(baseUrl: string): Promise<GuestRef | null>
  /** Which kind of server answers at this address: ollama when its own API does, else null (a service in the guest). */
  isOllama(baseUrl: string): Promise<boolean>
  facts(g: GuestRef, port: number): Promise<ServerFacts | null>
  gpu(g: GuestRef): Promise<GpuFacts | null>
  run(g: GuestRef, script: string): Promise<{ code: number; output: string }>
  ollama: {
    facts(baseUrl: string, model: string): Promise<OllamaFacts | null>
    load(baseUrl: string, model: string, keepAliveMin: number, cpu: boolean): Promise<void>
    unload(baseUrl: string, model: string): Promise<void>
  }
  /** True while the server is answering a request (llama-server's /slots). Unknown counts as busy. */
  busy(baseUrl: string): Promise<boolean>
  runtime: { get(): Promise<Runtime>; put(r: Runtime): Promise<void> }
  audit(action: string, details: Record<string, unknown>): Promise<void>
  /** A small model for the "set up" offer. */
  recommend(): Promise<{ model: string; sizeGb: number; note: string }>
  now(): number
}

export class LocalRefusal extends Error {
  constructor(readonly code: string, message: string, readonly status = 409, readonly extra: Record<string, unknown> = {}) { super(message); this.name = 'LocalRefusal' }
}

export type ChipState = LocalState | 'starting'
export interface LocalStatus {
  state: ChipState
  word: string
  detail: string
  kind: ServerKind | null
  canStart: boolean
  canStop: boolean
  /** Why it cannot be started from here, when it cannot. */
  why: string
  /** On the CPU or the GPU, when it is running. */
  mode: RunMode | null
  loading: { elapsedS: number; expectedS: number | null } | null
  autoUnloadMin: number
  /** Minutes until HyperProx unloads it, when it will. */
  unloadInMin: number | null
  /** No local server at all: what to set up. */
  setup: { model: string; sizeGb: number; note: string; href: string } | null
  pluginHref: string
}

const PLUGIN_HREF = '/plugins/ollama'
const gb = (b: number) => (b / GB).toFixed(1)
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

export function portOf(baseUrl: string): number | null {
  try {
    const u = new URL(baseUrl)
    const p = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : null
  } catch { return null }
}
/** The server's own root: the address without a trailing /v1. */
export const originOf = (baseUrl: string): string => baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')

// ── the fixed scripts ────────────────────────────────────────────────────────

/** One read-only look: the unit that listens on this port, whether it is running, what it is started with, the model size, free memory. */
export function factsScript(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('bad port')
  return [
    `PORT=${port}`,
    `unit=""`,
    `for f in /etc/systemd/system/*.service; do [ -f "$f" ] && grep -qE -- "--port[= ]$PORT( |$)" "$f" && { unit=$(basename "$f"); break; }; done`,
    `echo "unit=$unit"`,
    `echo "ram=$(awk '/MemAvailable/{print $2*1024}' /proc/meminfo)"`,
    `if [ -n "$unit" ]; then`,
    `  echo "active=$(systemctl is-active "$unit" 2>/dev/null)"`,
    `  line=$(grep -m1 '^ExecStart=' "/etc/systemd/system/$unit")`,
    `  echo "exec=$line"`,
    `  m=$(printf '%s' "$line" | sed -n 's/.* -m \\([^ ]*\\).*/\\1/p')`,
    `  [ -n "$m" ] && echo "model=$(stat -c %s "$m" 2>/dev/null)"`,
    `  [ -f "/run/systemd/system/$unit.d/hpx-cpu.conf" ] && echo "cpu=1"`,
    `fi`,
    `true`,
  ].join('\n')
}

export function parseFacts(out: string): ServerFacts {
  const kv = new Map<string, string>()
  for (const l of out.split('\n')) { const i = l.indexOf('='); if (i > 0) kv.set(l.slice(0, i).trim(), l.slice(i + 1).trim()) }
  const unit = kv.get('unit') || ''
  const n = (k: string) => { const v = Number(kv.get(k)); return Number.isFinite(v) && v > 0 ? v : null }
  return { unit: UNIT_NAME.test(unit) ? unit : null, active: kv.get('active') === 'active', exec: kv.get('exec') ?? '', modelBytes: n('model'), ramAvailBytes: n('ram'), onCpu: kv.get('cpu') === '1' }
}

/** Start on the GPU: take any CPU drop-in away, then start. */
export function startScript(unit: string): string {
  if (!UNIT_NAME.test(unit)) throw new Error('bad unit')
  return [`set -e`, `U=${unit}`, `rm -f "/run/systemd/system/$U.d/hpx-cpu.conf"`, `rmdir "/run/systemd/system/$U.d" 2>/dev/null || true`, `systemctl daemon-reload`, `systemctl start "$U"`, `systemctl is-active "$U"`].join('\n')
}

/** Start on the CPU: a runtime drop-in under /run (gone at the next reboot) with no GPU layers and the GPU hidden. */
export function startCpuScript(unit: string): string {
  if (!UNIT_NAME.test(unit)) throw new Error('bad unit')
  return [
    `set -e`, `U=${unit}`,
    `EXEC=$(grep -m1 '^ExecStart=' "/etc/systemd/system/$U" | sed 's/^ExecStart=//')`,
    `EXEC=$(printf '%s' "$EXEC" | sed -E 's/ --n-cpu-moe [0-9]+//; s/ -ngl [0-9]+/ -ngl 0/; s/ --n-gpu-layers [0-9]+/ -ngl 0/')`,
    `case "$EXEC" in *" -ngl 0"*) ;; *) EXEC="$EXEC -ngl 0";; esac`,
    `mkdir -p "/run/systemd/system/$U.d"`,
    `printf '[Service]\\nEnvironment=CUDA_VISIBLE_DEVICES=-1\\nExecStart=\\nExecStart=%s\\n' "$EXEC" > "/run/systemd/system/$U.d/hpx-cpu.conf"`,
    `systemctl daemon-reload`, `systemctl start "$U"`, `systemctl is-active "$U"`,
  ].join('\n')
}

export function stopScript(unit: string): string {
  if (!UNIT_NAME.test(unit)) throw new Error('bad unit')
  return [`set -e`, `U=${unit}`, `systemctl stop "$U"`, `systemctl is-active "$U" || true`].join('\n')
}

/** What a llama-server start takes from the GPU, in bytes: what it took last time, else a guess from how it is started. */
export function gpuNeedBytes(f: ServerFacts, learned: number | null): number {
  if (learned && learned > 0) return learned
  if (/ -ngl 0( |$)/.test(f.exec)) return 0
  const m = f.modelBytes ?? 4 * GB
  return /--n-cpu-moe /.test(f.exec) ? Math.round(m * 0.35 + 1 * GB) : Math.round(m * 1.1 + 0.8 * GB)
}

export interface Plan { run: RunMode; needBytes: number; freeBytes: number | null; ramNeedBytes: number; ramAvailBytes: number | null }

export class LocalControl {
  /** In memory only: when this process saw the start, so the chip can say "loading" before the server answers. */
  private starting: { at: number } | null = null
  private rt: Runtime | null = null
  private savedAt = 0
  private factsCache: { key: string; at: number; v: { guest: GuestRef | null; facts: ServerFacts | null; ollama: boolean } } | null = null
  private busyTick = false
  constructor(private d: LocalDeps) {}

  private async runtime(): Promise<Runtime> { return (this.rt ??= await this.d.runtime.get().catch(() => emptyRuntime())) }
  private async save(r: Runtime): Promise<void> { this.rt = r; this.savedAt = this.d.now(); await this.d.runtime.put(r).catch(() => undefined) }

  /** Call when the local tier answers a question: the idle clock restarts. Written to the database at most once a minute. */
  async touch(): Promise<void> {
    const r = await this.runtime()
    if (!r.startedByUs) return
    r.lastUsedAt = this.d.now()
    if (this.d.now() - this.savedAt > 60_000) await this.save(r)
  }

  /** Where the server runs and how it is started. Remembered for 30 seconds; a start or stop forgets it. */
  private async where(baseUrl: string): Promise<{ guest: GuestRef | null; facts: ServerFacts | null; ollama: boolean }> {
    if (this.factsCache && this.factsCache.key === baseUrl && this.d.now() - this.factsCache.at < 30_000) return this.factsCache.v
    const ollama = await this.d.isOllama(baseUrl).catch(() => false)
    const guest = await this.d.findGuest(baseUrl).catch(() => null)
    const port = portOf(baseUrl)
    const facts = guest && port && !ollama ? await this.d.facts(guest, port).catch(() => null) : null
    const v = { guest, facts, ollama }
    this.factsCache = { key: baseUrl, at: this.d.now(), v }
    return v
  }

  async status(fresh = false): Promise<LocalStatus> {
    const s = await this.d.settings()
    const base: LocalStatus = {
      state: 'unconfigured', word: LOCAL_STATE_WORD.unconfigured, detail: '', kind: null, canStart: false, canStop: false, why: '', mode: null,
      loading: null, autoUnloadMin: s.localAutoUnloadMin, unloadInMin: null, setup: null, pluginHref: PLUGIN_HREF,
    }
    if (!s.localBaseUrl) {
      const r = await this.d.recommend().catch(() => null)
      return { ...base, detail: 'No local model is set up.', setup: r ? { ...r, href: PLUGIN_HREF } : null }
    }
    const h = await this.d.health(fresh)
    const w = await this.where(s.localBaseUrl)
    const kind: ServerKind | null = w.ollama ? 'ollama' : w.facts?.unit ? 'llama-server' : null
    const rt = await this.runtime()
    const out: LocalStatus = { ...base, kind, state: h.state, word: LOCAL_STATE_WORD[h.state], detail: h.detail }

    if (h.state === 'ready') {
      this.starting = null
      out.canStop = !!kind && (kind === 'ollama' || !!w.facts?.unit)
      out.mode = w.facts?.onCpu ? 'cpu' : rt.mode
      if (rt.startedByUs && rt.startedAt && !rt.lastLoadS) { rt.lastLoadS = Math.max(1, Math.round((this.d.now() - rt.startedAt) / 1000)); await this.afterLoad(rt, w.guest) }
      if (rt.startedByUs && kind === 'llama-server' && s.localAutoUnloadMin > 0) {
        const left = s.localAutoUnloadMin - (this.d.now() - Math.max(rt.startedAt, rt.lastUsedAt)) / 60_000
        out.unloadInMin = Math.max(0, Math.ceil(left))
      }
      return out
    }
    if (this.starting && this.d.now() - this.starting.at < 10 * 60_000 && (h.state === 'loading' || h.state === 'offline' || h.state === 'not_running')) {
      out.state = 'starting'; out.word = 'loading'; out.detail = 'The model is loading.'
      out.loading = { elapsedS: Math.round((this.d.now() - this.starting.at) / 1000), expectedS: rt.lastLoadS }
      return out
    }
    this.starting = null
    if (h.state === 'loading') { out.loading = { elapsedS: 0, expectedS: rt.lastLoadS }; return out }
    // Down or empty: can HyperProx start it?
    if (kind === 'ollama') {
      out.canStart = h.state === 'not_running'
      out.why = out.canStart ? '' : 'Ollama is not answering, so there is nothing to load into.'
      out.state = h.state === 'not_running' ? 'not_running' : out.state
      return out
    }
    if (kind === 'llama-server' && w.facts) {
      if (!w.facts.active) { out.state = 'not_running'; out.word = LOCAL_STATE_WORD.not_running; out.detail = 'The local model server is switched off.'; out.canStart = true; return out }
      out.why = 'The service is running but does not answer.'
      return out
    }
    out.why = !w.guest ? 'HyperProx cannot tell which guest runs the local server, so it cannot start it.' : 'HyperProx cannot find a service for that address in the guest.'
    return out
  }

  /** After the first answer of a fresh load: how much video memory it took, kept for the next check. */
  private async afterLoad(rt: Runtime, guest: GuestRef | null): Promise<void> {
    if (rt.mode === 'gpu' && rt.vramBefore !== null && guest) {
      const g = await this.d.gpu(guest).catch(() => null)
      if (g?.usedBytes != null) { const took = g.usedBytes - rt.vramBefore; if (took > 0.3 * GB) rt.learnedBytes = took }
    }
    await this.save(rt)
  }

  /** What loading would need and what is free. Throws LocalRefusal with the plain sentence and the ways out. */
  async plan(mode: StartMode): Promise<Plan> {
    const s = await this.d.settings()
    const w = await this.where(s.localBaseUrl)
    const rt = await this.runtime()
    let needBytes: number, modelBytes: number | null, ramAvail: number | null
    let guest = w.guest
    if (w.ollama) {
      const f = await this.d.ollama.facts(s.localBaseUrl, s.tiers.local.model)
      if (!f) throw new LocalRefusal('not_found', 'Ollama does not list that model. Pull it on the Ollama plug-in first.')
      modelBytes = f.modelBytes
      needBytes = modelBytes ? Math.round(modelBytes * 1.15 + 0.8 * GB) : 4 * GB
      ramAvail = guest ? (await this.d.facts(guest, 1).catch(() => null))?.ramAvailBytes ?? null : null
    } else {
      if (!w.facts?.unit || !guest) throw new LocalRefusal('cannot_start', 'HyperProx cannot start this server from here.')
      modelBytes = w.facts.modelBytes
      needBytes = gpuNeedBytes(w.facts, rt.learnedBytes)
      ramAvail = w.facts.ramAvailBytes
    }
    const g = guest ? await this.d.gpu(guest).catch(() => null) : null
    const noGpu = !!g && !g.hasGpu
    const cpuRam = (modelBytes ?? 0) + Math.round(1.5 * GB)
    const gpuRam = Math.max(0, (modelBytes ?? 0) - needBytes) + 1 * GB
    const ok = (need: number) => ramAvail === null || ramAvail >= need

    if (mode === 'cpu' || noGpu || needBytes === 0) {
      if (!ok(cpuRam)) throw new LocalRefusal('no_memory', `Not enough memory to load it on the CPU: it needs about ${gb(cpuRam)} GB and the guest has ${gb(ramAvail ?? 0)} GB available.`)
      return { run: 'cpu', needBytes: 0, freeBytes: g?.totalBytes != null && g.usedBytes != null ? g.totalBytes - g.usedBytes : null, ramNeedBytes: cpuRam, ramAvailBytes: ramAvail }
    }
    if (!ok(gpuRam)) {
      throw new LocalRefusal('no_memory', `Not enough memory to load it: it needs about ${gb(gpuRam)} GB of RAM besides the GPU and the guest has ${gb(ramAvail ?? 0)} GB available.`, 409,
        { options: ok(cpuRam) ? ['cpu'] : [] })
    }
    const free = g?.totalBytes != null && g.usedBytes != null ? g.totalBytes - g.usedBytes : null
    if (mode !== 'anyway') {
      const squeeze = free === null || free < needBytes + HEADROOM_BYTES
      if (squeeze) {
        const who = g?.users?.length ? `${g.users.map(cap).join(' and ')} ${g.users.length > 1 ? 'are' : 'is'} using the GPU` : free === null ? 'HyperProx cannot read the GPU\'s free memory' : 'The GPU is busy'
        const nums = free === null ? `loading needs about ${gb(needBytes)} GB` : `loading needs ${gb(needBytes)} GB, ${gb(Math.max(0, free))} GB free`
        const cpuOk = ok(cpuRam)
        throw new LocalRefusal('gpu_tight', `${who}: ${nums}. Loading now would squeeze it${free !== null ? ` (${gb(HEADROOM_BYTES)} GB is kept free for a transcode)` : ''}.`, 409,
          { options: cpuOk ? ['cpu', 'anyway'] : ['anyway'], needBytes, freeBytes: free })
      }
    }
    return { run: 'gpu', needBytes, freeBytes: free, ramNeedBytes: gpuRam, ramAvailBytes: ramAvail }
  }

  async start(mode: StartMode, actor: string): Promise<{ message: string; mode: RunMode }> {
    const st = await this.status(true)
    if (st.state === 'ready') return { message: 'The local model is already loaded.', mode: st.mode ?? 'gpu' }
    if (st.state === 'starting' || st.loading) throw new LocalRefusal('already', 'The local model is already loading.')
    if (!st.canStart) throw new LocalRefusal('cannot_start', st.why || 'The local model cannot be started from here.')
    const s = await this.d.settings()
    const plan = await this.plan(mode)
    const w = await this.where(s.localBaseUrl)
    const rt = await this.runtime()
    const vramBefore = plan.run === 'gpu' && w.guest ? (await this.d.gpu(w.guest).catch(() => null))?.usedBytes ?? null : null
    await this.d.audit('ai.operator.local.start', { by: actor, kind: w.ollama ? 'ollama' : 'llama-server', mode: plan.run, requested: mode, guest: w.guest?.vmid ?? null })
    if (w.ollama) {
      await this.d.ollama.load(s.localBaseUrl, s.tiers.local.model, Math.max(1, s.localAutoUnloadMin || 15), plan.run === 'cpu')
    } else {
      const unit = w.facts!.unit!
      const r = await this.d.run(w.guest!, plan.run === 'cpu' ? startCpuScript(unit) : startScript(unit))
      if (r.code !== 0) throw new LocalRefusal('failed', 'The start command failed. Check the guest.', 502)
    }
    this.factsCache = null
    this.starting = { at: this.d.now() }
    await this.save({ ...rt, startedByUs: true, startedAt: this.d.now(), lastUsedAt: this.d.now(), mode: plan.run, kind: w.ollama ? 'ollama' : 'llama-server', vramBefore, lastLoadS: null })
    return { message: plan.run === 'cpu' ? 'Loading the local model on the CPU. This is slower.' : 'Loading the local model.', mode: plan.run }
  }

  async stop(actor: string, why: 'manual' | 'idle' = 'manual'): Promise<{ message: string }> {
    const s = await this.d.settings()
    if (!s.localBaseUrl) throw new LocalRefusal('cannot_stop', 'No local model is set up.')
    const w = await this.where(s.localBaseUrl)
    await this.d.audit(why === 'idle' ? 'ai.operator.local.auto-unload' : 'ai.operator.local.stop', { by: actor, kind: w.ollama ? 'ollama' : 'llama-server', guest: w.guest?.vmid ?? null })
    if (w.ollama) await this.d.ollama.unload(s.localBaseUrl, s.tiers.local.model)
    else {
      if (!w.guest || !w.facts?.unit) throw new LocalRefusal('cannot_stop', 'HyperProx cannot stop this server from here.')
      const r = await this.d.run(w.guest, stopScript(w.facts.unit))
      if (r.code !== 0) throw new LocalRefusal('failed', 'The stop command failed. Check the guest.', 502)
    }
    this.factsCache = null; this.starting = null
    const rt = await this.runtime()
    await this.save({ ...rt, startedByUs: false, mode: null, vramBefore: null })
    return { message: 'The local model was unloaded and its memory is free.' }
  }

  /** Once a minute: unload a server HyperProx started after it has been idle for the configured time. */
  async tick(): Promise<'unloaded' | 'kept' | 'idle-off'> {
    if (this.busyTick) return 'kept'
    this.busyTick = true
    try {
      const s = await this.d.settings()
      const rt = await this.runtime()
      if (!rt.startedByUs || s.localAutoUnloadMin <= 0 || !s.localBaseUrl) return 'idle-off'
      if (rt.kind === 'ollama') return 'kept'            // Ollama frees it by itself (keep_alive, set at load)
      if (this.starting && this.d.now() - this.starting.at < 10 * 60_000) return 'kept'
      const h = await this.d.health(true)
      if (h.state === 'offline' || h.state === 'not_running') { await this.save({ ...rt, startedByUs: false, mode: null }); return 'idle-off' }
      if (h.state !== 'ready') return 'kept'
      const idle = this.d.now() - Math.max(rt.startedAt, rt.lastUsedAt)
      if (idle < s.localAutoUnloadMin * 60_000) return 'kept'
      if (await this.d.busy(s.localBaseUrl).catch(() => true)) return 'kept'
      await this.stop('system', 'idle')
      return 'unloaded'
    } finally { this.busyTick = false }
  }
}
