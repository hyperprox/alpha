// Demo fixtures: the Ollama plug-in (model shelf, speed gauges, who uses it, models that fit) and the one-line "what does
// this do" note at the top of each plug-in page. Invented models and numbers only; every action on the page is refused by the API.
import { GiB, iso, HOUR, MIN, DAY } from './data'
import type { FixtureRoute } from './types'

const ok = (data: unknown) => ({ success: true, data })

export const OLLAMA_PLUGIN = {
  id: 'ollama', name: 'Ollama', icon: '🧠', kind: 'device', coreTransport: true, baseUrlSetting: 'url', auth: { kind: 'none' }, settings: [] as unknown[],
  description: 'Your own model server: which models are installed and loaded, and whether they run on the GPU.', refreshSeconds: 30,
}

/** One plain sentence per plug-in page, shown at the top (the manifest's `about`). */
export const ABOUT: Record<string, string> = {
  'home-assistant': 'Shows what in your smart home has stopped responding, what is low on battery and what is waiting for an update, so you can find a dead sensor without opening Home Assistant.',
  plex: 'Shows who is watching right now, what is transcoding and what nobody watches, with the tools to clear out what is never played and to manage Live TV channels.',
  arrstack: 'Shows your Sonarr, Radarr, Prowlarr and qBittorrent download queue live, explains why items are stuck, and fixes them with one click.',
  unmanic: 'Shows the transcode workers on every node, what is encoding right now and how deep the queue is, so you can see whether the converters are keeping up.',
  mikrotik: "Shows your MikroTik router's internet throughput and how many devices are on the network. Changes go through a previewed plan with a safety undo.",
  meshcentral: 'Finds MeshCentral installed with npm in any guest and keeps it updated from the Updates page, checking that sign-in still works afterwards.',
  qnap: 'Shows each QNAP NAS: drive bays and health, volumes, shares, temperatures and firmware. Restarting or shutting it down asks you to confirm first.',
  homepage: 'Keeps a Homepage dashboard filled in with every service on your cluster, grouped, with links and up or down dots. Your own groups and edits are left alone.',
  nextcloud: "Shows each Nextcloud's version and available update and groups its setup warnings by how serious they are, with a fix or a guided step for each.",
  pbs: 'Shows each Proxmox Backup Server: its datastores, every backup group with its newest snapshot and verify state, and failed tasks.',
  asus: "Shows each ASUS router's internet status, Wi-Fi bands and connected devices, and manages its AiMesh nodes. Rebooting or changing anything asks you to confirm first.",
  ollama: 'Shows the models on your Ollama, which are loaded and whether they run on the GPU, with a speed test per model, pull, delete and unload, and models that fit your hardware.',
}

const model = (name: string, gb: number, family: string, params: string, quant: string, loaded: { gpu: number; mins: number | null } | null, tps: number | null) => ({
  name, sizeBytes: Math.round(gb * GiB), family, parameterSize: params, quantization: quant, format: 'gguf', modifiedAt: iso(9 * DAY),
  loaded: loaded ? { sizeBytes: Math.round(gb * 1.15 * GiB), vramBytes: Math.round(gb * 1.15 * GiB * loaded.gpu / 100), gpuPercent: loaded.gpu, expiresAt: loaded.mins === null ? '2999-01-01T00:00:00Z' : new Date(Date.now() + loaded.mins * MIN).toISOString(), contextLength: 8192 } : null,
  bench: tps ? { tokensPerSecond: tps, evalCount: 128, promptTokensPerSecond: tps * 9, loadMs: 1800, at: iso(2 * DAY), gpuPercent: loaded?.gpu ?? 100 } : null,
})

const rec = (id: string, name: string, note: string, sizeGb: number, kind: string, fit: string, fitWords: string, installed = false) => ({ id, name, note, sizeGb, kind, fit, fitWords, installed, pulling: false })

function overview() {
  const models = [
    model('qwen3:8b', 5.2, 'qwen3', '8B', 'Q4_K_M', { gpu: 100, mins: 4 }, 58.3),
    model('llama3.2:3b', 2.0, 'llama', '3B', 'Q4_K_M', null, 112.6),
    model('gemma3:12b', 8.1, 'gemma3', '12B', 'Q4_K_M', { gpu: 100, mins: null }, 34.9),
    model('nomic-embed-text', 0.3, 'nomic-bert', '137M', 'F16', null, null),
  ]
  return {
    answering: true, error: null, version: '0.12.9', latestVersion: '0.12.9', updateAvailable: false, models, diskBytes: models.reduce((a, m) => a + m.sizeBytes, 0), loadedCount: models.filter(m => m.loaded).length,
    host: { name: 'ollama (CT 306)', ramBytes: 32 * GiB, gpu: { vendor: 'NVIDIA', via: 'passthrough' }, vramBytes: 12 * GiB },
    recommendations: [
      rec('qwen3:8b', 'Qwen3 8B', 'A good all-round chat model.', 5.2, 'chat', 'gpu', 'fits on the GPU', true),
      rec('qwen3:14b', 'Qwen3 14B', 'Stronger answers; fills most of the GPU.', 9.3, 'chat', 'tight', 'tight on the GPU'),
      rec('qwen2.5-coder:7b', 'Qwen2.5 Coder 7B', 'Writes and explains code.', 4.7, 'code', 'gpu', 'fits on the GPU'),
      rec('gemma3:27b', 'Gemma 3 27B', 'Large; would mostly run on the CPU.', 17, 'chat', 'cpu', 'runs on the CPU, slowly'),
    ],
    consumers: [
      { id: 'openwebui', name: 'Open WebUI', detail: 'Chat page at chat.example.com', connected: true, usesThis: true, model: 'qwen3:8b', loadedNow: true, lastUsed: iso(14 * MIN) },
      { id: 'hyperprox', name: 'HyperProx deployment wizard', detail: 'Plans for new guests', connected: true, usesThis: true, model: 'qwen3:8b', loadedNow: false, lastUsed: iso(2 * DAY) },
    ],
    pulls: [], canRestart: true, problems: [],
  }
}

export const OLLAMA_DATA = () => ({ ok: true, headline: '4 models installed', tone: 'good', rows: [{ label: 'Version', value: '0.12.9' }, { label: 'Models', value: '4 · 15.6 GB' }, { label: 'Loaded now', value: '2 (all on the GPU)', tone: 'good' }] })

export const OLLAMA_ROUTES: FixtureRoute[] = [
  { path: '/api/plugins/ollama/overview', get: () => ok(overview()) },
]
void HOUR
