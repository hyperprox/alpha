// =============================================================================
//  HyperProx — Ollama: the live wiring
//
//  The address is the one saved on the AI page (credential ai/ollama/url, or OLLAMA_URL), so there is nothing to type
//  twice. The machine Ollama runs in is found from that address among the cluster's guests; its memory and any GPU
//  shared with it come from Proxmox (read-only). Reads for the plug-in card go through a read-only transport
//  (coreTransport) that answers three GETs and nothing else. Speed results are kept in the Catalogue's small table.
// =============================================================================

import { wizardStore } from '../catalogue-store'
import { auditOrThrow } from '../audit'
import { getCredential } from '../credentials'
import { setPluginTransport, pluginEndpointClient } from '../plugin-host'
import { homePve } from '../pve-env'
import { listGuests, type ClusterGuest } from '../pve/guests'
import { resolveGuest, forgetGuestResolution, guestChoices, type FoundHow, type GuestChoice } from '../guest-resolve'
import { productionRemoteExecutor } from '../remote/executor'
import { machineId } from '../guest-id'
import { detectGpu } from '../guest-config/gpu'
import { resolvePrometheusUrl } from '../service-health'
import { fetchJson } from '../app-updates/net'
import { registerLongJob, endLongJob } from '../long-jobs'
import type { Machine } from '../remote/types'
import type { ProxmoxClient } from '../proxmox-client'
import type { HostFacts } from './catalog'
import { baseOf, ollamaIo, type OllamaIo } from './client'
import { OllamaRefusal, OllamaService, canon, type GuestView, type BenchResult, type BenchStore, type ConsumerSeed, type OllamaDeps } from './service'

export * from './service'
export * from './catalog'
export { ollamaIo, baseOf } from './client'
export type { OllamaIo } from './client'

export const PLUGIN_ID = 'ollama'
const ROW = 'ollama:bench:'
const RELEASES = 'https://api.github.com/repos/ollama/ollama/releases/latest'
const LATEST_FAIL_MS = 10 * 60_000

/** The address HyperProx knows for Ollama: the AI page's, else the OLLAMA_URL setting. Null when there is none. */
export async function ollamaAddress(): Promise<string | null> {
  const stored = await getCredential('ai', 'ollama', 'url')
  return baseOf(stored || process.env.OLLAMA_URL || null)
}

export const wizardBenchStore = (): BenchStore => ({
  async get(m) { const r = await wizardStore().get(ROW + canon(m)); return r && r.kind === 'setting' ? r.data as BenchResult : null },
  async put(m, d) { await wizardStore().put({ id: ROW + canon(m), kind: 'setting', owner: 'system', data: d, expiresAt: null }) },
  async delete(m) { await wizardStore().delete(ROW + canon(m)) },
})

/** The newest release's number, or null. A failed lookup is not repeated for ten minutes. */
export function makeLatest(get: (u: string) => Promise<any> = u => fetchJson(u), now: () => number = Date.now): () => Promise<string | null> {
  let failedAt: number | null = null
  return async () => {
    if (failedAt !== null && now() - failedAt < LATEST_FAIL_MS) return null
    try {
      const t = (await get(RELEASES))?.tag_name
      const v = typeof t === 'string' ? /^v?(\d+\.\d+\.\d+)/.exec(t)?.[1] ?? null : null
      if (!v) failedAt = now()
      return v
    } catch { failedAt = now(); return null }
  }
}

const homeFetch: Pick<ProxmoxClient, 'fetchStrict'> = {
  fetchStrict: <T>(path: string, method?: string, body?: string, timeoutMs?: number) => homePve().fetchStrict<T>(path, method, body, timeoutMs),
}

export interface Found { guest: ClusterGuest; addr: string; /** The remote cluster it is in; null for the home cluster. */ cluster: string | null; how: FoundHow }

/** The guest Ollama runs in (shared resolver: lib/guest-resolve.ts), or null with the reason it could not be told. */
export async function findOllamaGuest(addr: string): Promise<Found | null> {
  const r = await resolveGuest(addr, PLUGIN_ID)
  return r.guest && r.how ? { guest: r.guest, addr, cluster: r.cluster, how: r.how } : null
}
export function _resetOllamaGuestCache(): void { forgetGuestResolution() }

/** The guest and the choices for the plug-in page: what was found, how, and (always) the list to pick from. */
export async function guestView(): Promise<{ guest: GuestView | null; choices: GuestChoice[] }> {
  const a = await ollamaAddress()
  const f = a ? await findOllamaGuest(a).catch(() => null) : null
  return { guest: f ? { vmid: f.guest.vmid, name: f.guest.name, node: f.guest.node, type: f.guest.type, cluster: f.cluster, how: f.how } : null, choices: await guestChoices().catch(() => []) }
}

async function vramOf(): Promise<number | null> {
  try {
    const base = await resolvePrometheusUrl()
    const r = await fetch(`${base}/api/v1/query?query=nvidia_smi_memory_total_bytes`, { signal: AbortSignal.timeout(2500) }).then(x => x.json() as Promise<any>)
    const rows: any[] = r?.data?.result ?? []
    // Only when exactly one card reports: with several, which one Ollama has cannot be told from here.
    const v = rows.length === 1 ? parseFloat(rows[0]?.value?.[1]) : NaN
    return Number.isFinite(v) && v > 0 ? v : null
  } catch { return null }
}

async function hostFacts(): Promise<HostFacts | null> {
  const addr = await ollamaAddress()
  const f = addr ? await findOllamaGuest(addr) : null
  if (!f) return null
  const g = f.guest
  const cfg = f.cluster ? null : await homePve().getVMConfig(g.node, g.vmid, g.type).catch(() => null)
  const gpu = cfg ? detectGpu(g.type, cfg as any).entries[0] : null
  return {
    name: g.name, ramBytes: Number(g.raw?.maxmem) > 0 ? Number(g.raw.maxmem) : null,
    gpu: gpu ? { vendor: gpu.vendor, via: gpu.via } : null,
    vramBytes: gpu?.vendor === 'nvidia' ? await vramOf() : null,
  }
}

async function consumers(): Promise<ConsumerSeed[]> {
  const addr = await ollamaAddress()
  const [model, saved] = await Promise.all([getCredential('ai', 'ollama', 'model').catch(() => null), getCredential('ai', 'ollama', 'url').catch(() => null)])
  const out: ConsumerSeed[] = [{
    id: 'hyperprox-assistant', name: 'HyperProx assistant', detail: 'The AI panel and the deployment wizard',
    connected: !!saved, usesThis: !!saved, model: model || null,
  }]
  const { findPlugin } = await import('../../plugins')
  const ow = findPlugin('openwebui')
  const c = ow ? await pluginEndpointClient(ow).catch(() => null) : null
  if (!c) out.push({ id: 'openwebui', name: 'Open WebUI', detail: 'The chat page for your models', connected: false, usesThis: null, model: null })
  else {
    let uses: boolean | null = null
    try {
      const cfg = await c.get('/ollama/config', 10_000)
      const hosts = (Array.isArray(cfg?.OLLAMA_BASE_URLS) ? cfg.OLLAMA_BASE_URLS : []).map((u: unknown) => baseOf(String(u))?.toLowerCase()).filter(Boolean)
      uses = !!addr && hosts.includes(addr.toLowerCase())
    } catch { uses = null }
    out.push({ id: 'openwebui', name: 'Open WebUI', detail: 'The chat page for your models', connected: true, usesThis: uses, model: null })
  }
  return out
}

const RESTART = `if systemctl list-unit-files ollama.service 2>/dev/null | grep -q '^ollama.service'; then
  systemctl restart ollama.service && sleep 2 && systemctl is-active ollama.service
else
  IDS=$(command -v docker >/dev/null 2>&1 && docker ps --format '{{.ID}} {{.Image}}' 2>/dev/null | awk '$2 ~ /(^|\\/)ollama\\/ollama(:|@|$)/ {print $1}')
  [ "$(printf %s "$IDS" | grep -c .)" = 1 ] || { echo "no-unit"; exit 3; }
  docker restart $IDS >/dev/null && sleep 2 && docker inspect --format '{{.State.Status}}' $IDS
fi`

export function productionOllama(): OllamaService {
  const executor = productionRemoteExecutor(homeFetch)
  const deps: OllamaDeps = {
    io: async () => { const a = await ollamaAddress(); return a ? ollamaIo(a) : null },
    host: hostFacts,
    latest: makeLatest(),
    consumers,
    bench: wizardBenchStore(),
    canRestart: async () => { const a = await ollamaAddress(); const f = a ? await findOllamaGuest(a).catch(() => null) : null; return !!f && !f.cluster },
    guestView,
        restart: async () => {
      const a = await ollamaAddress()
      const f = a ? await findOllamaGuest(a) : null
      if (!f) throw new OllamaRefusal('no_guest', 'HyperProx does not know which container Ollama runs in yet. Pick it on the plug-in page.', 409)
      if (f.cluster) throw new OllamaRefusal('remote', 'Ollama runs on another cluster, and HyperProx restarts services only on the home cluster from here.', 409)
      const m: Machine = { id: machineId({ type: f.guest.type, vmid: f.guest.vmid }), kind: f.guest.type, name: f.guest.name, node: f.guest.node, vmid: f.guest.vmid, running: true }
      const r = await executor.run(m, RESTART, { timeoutMs: 60_000, maxOutputBytes: 20_000 }).catch((e: any) => { throw new OllamaRefusal('refused', `HyperProx could not enter the container (${String(e?.message ?? e).slice(0, 120)}).`, 409) })
      if (/no-unit/.test(r.output)) throw new OllamaRefusal('no_service', 'Ollama does not run as a service or as a single Docker container in that guest, so HyperProx did not restart it.', 409)
      if (r.code !== 0) throw new OllamaRefusal('failed', 'The restart command failed. Check the container.', 502)
    },
    audit: (a, d) => auditOrThrow(a, 'plugin:ollama', d),
    busy: { start: (id, label) => registerLongJob({ id, owner: PLUGIN_ID, label, detached: false }), end: id => endLongJob(id) },
  }
  return new OllamaService(deps)
}

let svc: OllamaService | null = null
export function ollamaService(): OllamaService { return svc ?? (svc = productionOllama()) }
export function setOllamaService(s: OllamaService | null): void { svc = s }

/** The card's reads: three GETs, nothing else. */
export function installOllamaPluginTransport(): void {
  setPluginTransport(PLUGIN_ID, async (method, path, timeoutMs) => {
    if (method !== 'GET') throw new Error('The Ollama plug-in card only reads.')
    if (path !== '/api/version' && path !== '/api/tags' && path !== '/api/ps') throw new Error('That is not something the Ollama plug-in card may read.')
    const a = await ollamaAddress()
    if (!a) throw new Error('Not configured yet: connect an Ollama on the AI page.')
    return ollamaIo(a).get(path, timeoutMs ?? 10_000)
  })
}
installOllamaPluginTransport()
