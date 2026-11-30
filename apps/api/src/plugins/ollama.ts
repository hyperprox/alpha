// =============================================================================
//  Plug-in — Ollama
//
//  Your own model server as something to look after: the version, the models installed and how much disk they take,
//  what is loaded in memory now and whether it runs on the GPU. Its page adds a speed test per model, pulling,
//  deleting and unloading models, models that fit your hardware, and a fix for each problem (lib/ollama,
//  routes/ollama-plugin.ts; each action is confirmed and audited). The address is the one on the AI page, so there is
//  nothing to set up here; the card reads through lib/ollama's own read-only transport (coreTransport).
//
//  This card and its detail are viewer reads and carry counts and model names only.
// =============================================================================

import { PluginNotConfigured } from '../lib/plugin-host'
import { ollamaProvider } from '../lib/app-updates/ollama-app'
import type { Plugin, PluginContext, PluginDetail, PluginTileData } from '../lib/plugin-host'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`
const notYet = () => new PluginNotConfigured('Not configured yet: connect an Ollama on the AI page, or install one from the Catalogue.')

export interface Reading { version: string | null; models: Array<{ name: string; size: number; loaded: boolean; onGpu: boolean | null }>; loaded: number }

export function readingOf(ver: any, tags: any, ps: any): Reading {
  const loadedMap = new Map<string, { size: number; vram: number }>()
  for (const m of Array.isArray(ps?.models) ? ps.models : []) loadedMap.set(String(m?.name ?? m?.model ?? '').toLowerCase(), { size: Number(m?.size) || 0, vram: Number(m?.size_vram) || 0 })
  const models = (Array.isArray(tags?.models) ? tags.models : []).map((m: any) => {
    const name = String(m?.name ?? m?.model ?? '?').slice(0, 120)
    const l = loadedMap.get(name.toLowerCase())
    return { name, size: Number.isFinite(m?.size) ? m.size : 0, loaded: !!l, onGpu: l ? l.vram > 0 : null }
  })
  return { version: typeof ver?.version === 'string' ? ver.version.slice(0, 30) : null, models, loaded: loadedMap.size }
}

export function tileOf(r: Reading): PluginTileData {
  const cpuOnly = r.models.some(m => m.loaded && m.onGpu === false)
  const disk = r.models.reduce((a, m) => a + m.size, 0)
  return {
    headline: r.models.length ? `${plural(r.models.length, 'model')} installed` : 'no models yet',
    rows: [
      { label: 'Version', value: r.version ?? 'unknown' },
      { label: 'Models', value: `${r.models.length} · ${gb(disk)}` },
      { label: 'Loaded now', value: r.loaded ? `${r.loaded}${cpuOnly ? ' · on CPU only' : ''}` : 'none', tone: cpuOnly ? 'warn' as const : undefined },
    ],
    tone: cpuOnly ? 'warn' : 'good',
  }
}

export function detailOf(r: Reading): PluginDetail {
  const disk = r.models.reduce((a, m) => a + m.size, 0)
  return {
    stats: [
      { label: 'Version', value: r.version ?? '—' },
      { label: 'Models', value: String(r.models.length) },
      { label: 'Disk used', value: gb(disk) },
      { label: 'Loaded now', value: String(r.loaded) },
    ],
    tables: [{
      title: 'Models', empty: 'No models yet. Pull one from the plug-in page.',
      columns: [{ key: 'name', label: 'Model' }, { key: 'size', label: 'Size', align: 'right' }, { key: 'state', label: 'State' }],
      rows: r.models.map(m => ({ name: m.name, size: gb(m.size), state: m.loaded ? (m.onGpu ? 'loaded · GPU' : 'loaded · CPU') : 'on disk' })),
    }],
  }
}

async function read(ctx: PluginContext): Promise<Reading> {
  const [ver, tags, ps] = await Promise.all([
    ctx.get('/api/version', { timeoutMs: 8_000 }), ctx.get('/api/tags', { timeoutMs: 12_000 }), ctx.get('/api/ps', { timeoutMs: 8_000 }).catch(() => null),
  ])
  return readingOf(ver, tags, ps)
}

export const ollamaPlugin: Plugin = {
  manifest: {
    id: 'ollama',
    name: 'Ollama',
    about: 'Shows the models on your Ollama, which are loaded and whether they run on the GPU, with a speed test per model, pull, delete and unload, and models that fit your hardware.',
    description: 'Your own model server: the models installed and their disk use, what is loaded now and whether it runs on the GPU, a speed test per model, pull, delete and unload, and which popular models fit your hardware.',
    kind: 'device', icon: '🦙', baseUrlSetting: 'url', coreTransport: true, auth: { kind: 'none' }, settings: [],
  },
  needsWhat: 'an Ollama connected on the AI page (or installed from the Catalogue)',
  async isConfigured() { return !!(await (await import('../lib/ollama')).ollamaAddress()) },
  async load(ctx: PluginContext) { return tileOf(await read(ctx)) },
  async detail(ctx: PluginContext) { return detailOf(await read(ctx)) },
  appUpdates: [ollamaProvider],
  async summary(ctx: PluginContext) {
    const r = await read(ctx).catch(() => { throw notYet() })
    return { title: 'Ollama', lines: [`Version ${r.version ?? 'unknown'}, ${plural(r.models.length, 'model')} installed, ${r.loaded} loaded now`, ...r.models.slice(0, 20).map(m => m.name)] }
  },
}
