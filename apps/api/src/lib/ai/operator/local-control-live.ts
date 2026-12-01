// The live wiring for the local model controls (local-control.ts): the cluster's guests, the node login through Remote
// access, the GPU figures, Ollama's own API and the stored runtime row. Nothing here is secret; the local key is read only
// to ask the server whether it is busy.

import { auditOrThrow } from '../../audit'
import { wizardStore } from '../../catalogue-store'
import { homePve } from '../../pve-env'
import { configGpuKind } from '../../wizard-placement'
import { gpuGuests, readGpuLive } from '../../gpu-live'
import { livePromQuery } from '../../clusters/overview'
import { productionRemoteExecutor } from '../../remote/executor'
import { machineId } from '../../guest-id'
import { findOllamaGuest, ollamaIo, canon, CATALOG } from '../../ollama'
import type { Machine } from '../../remote/types'
import type { ProxmoxClient } from '../../proxmox-client'
import { factsScript, originOf, parseFacts, emptyRuntime, type GuestRef, type LocalDeps, type Runtime } from './local-control'

const ROW = 'operator:local-runtime'

const homeFetch: Pick<ProxmoxClient, 'fetchStrict'> = {
  fetchStrict: <T>(path: string, method?: string, body?: string, timeoutMs?: number) => homePve().fetchStrict<T>(path, method, body, timeoutMs),
}

export const runtimeStore = (): LocalDeps['runtime'] => ({
  async get(): Promise<Runtime> {
    const r = await wizardStore().get(ROW)
    return r && r.kind === 'setting' ? { ...emptyRuntime(), ...(r.data as Partial<Runtime>) } : emptyRuntime()
  },
  async put(v: Runtime): Promise<void> { await wizardStore().put({ id: ROW, kind: 'setting', owner: 'system', data: v as any, expiresAt: null }) },
})

const machineOf = (g: GuestRef): Machine => ({ id: machineId({ type: g.type, vmid: g.vmid }), kind: g.type, name: g.name, node: g.node, vmid: g.vmid, running: true })

/** The pieces of LocalDeps that talk to the cluster. `settings` and `health` come from the operator service. */
export function liveLocalDeps(localKey: () => Promise<string>): Omit<LocalDeps, 'settings' | 'health'> {
  const executor = productionRemoteExecutor(homeFetch)
  return {
    async findGuest(baseUrl) {
      const f = await findOllamaGuest(baseUrl)
      return f ? { vmid: f.guest.vmid, type: f.guest.type as 'lxc' | 'qemu', name: f.guest.name, node: f.guest.node } : null
    },
    async isOllama(baseUrl) {
      try {
        const r = await fetch(`${originOf(baseUrl)}/api/version`, { signal: AbortSignal.timeout(2500) })
        if (!r.ok) return false
        return typeof ((await r.json().catch(() => null)) as any)?.version === 'string'
      } catch { return false }
    },
    async facts(g, port) {
      const r = await executor.run(machineOf(g), factsScript(port), { timeoutMs: 30_000, maxOutputBytes: 20_000 })
      return r.code === 0 ? parseFacts(r.output) : null
    },
    async gpu(g) {
      const pve = homePve()
      const cfg = await pve.getVMConfig(g.node, g.vmid, g.type).catch(() => null)
      const kind = cfg ? configGpuKind(cfg as any) : 'discrete'   // unreadable: assume it has one, the safer side
      const [guests, live] = await Promise.all([gpuGuests(pve, [g.node]).catch(() => null), readGpuLive(livePromQuery).catch(() => null)])
      const card = live?.nvidia(g.node)[0]
      const users = (guests?.[g.node]?.discrete ?? []).filter(x => x.vmid !== g.vmid && x.status === 'running').map(x => x.name).filter(Boolean)
      return { hasGpu: kind === 'discrete', totalBytes: card?.vramTotal ?? null, usedBytes: card?.vramUsed ?? null, users }
    },
    async run(g, script) {
      const r = await executor.run(machineOf(g), script, { timeoutMs: 90_000, maxOutputBytes: 20_000 })
      return { code: r.code, output: r.output }
    },
    ollama: {
      async facts(baseUrl, model) {
        const io = ollamaIo(originOf(baseUrl))
        const tags: any = await io.get('/api/tags', 10_000).catch(() => null)
        const have = (Array.isArray(tags?.models) ? tags.models : []).find((m: any) => canon(String(m?.name ?? m?.model ?? '')) === canon(model))
        if (!have) return null
        const ps: any = await io.get('/api/ps', 8_000).catch(() => null)
        const run = (Array.isArray(ps?.models) ? ps.models : []).find((m: any) => canon(String(m?.name ?? m?.model ?? '')) === canon(model))
        return { modelBytes: Number(have.size) > 0 ? Number(have.size) : null, loaded: !!run, onGpu: run ? Number(run.size_vram) > 0 : null }
      },
      async load(baseUrl, model, keepAliveMin, cpu) {
        await ollamaIo(originOf(baseUrl)).post('/api/generate', { model, prompt: '', stream: false, keep_alive: `${keepAliveMin}m`, ...(cpu ? { options: { num_gpu: 0 } } : {}) }, 300_000)
      },
      async unload(baseUrl, model) { await ollamaIo(originOf(baseUrl)).post('/api/generate', { model, keep_alive: 0, stream: false }, 30_000) },
    },
    async busy(baseUrl) {
      const key = await localKey().catch(() => '')
      const r = await fetch(`${originOf(baseUrl)}/slots`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(3000) })
      if (!r.ok) return true
      const slots: any = await r.json().catch(() => null)
      return !Array.isArray(slots) || slots.some(x => x?.is_processing === true || x?.state === 1)
    },
    runtime: runtimeStore(),
    audit: (action, details) => auditOrThrow(action, 'ai:operator', details),
    async recommend() {
      const m = CATALOG.find(c => c.id === 'llama3.2:3b')!
      return { model: m.id, sizeGb: m.sizeGb, note: `${m.note} It runs on almost any machine, with or without a GPU.` }
    },
    now: () => Date.now(),
  }
}
