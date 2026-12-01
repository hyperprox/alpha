// Is the local model server up, and is the configured model loaded? A tiny probe, cached, so a router that
// finds it down skips the tier at once instead of waiting out a long timeout.

export type LocalState = 'ready' | 'loading' | 'not_running' | 'offline' | 'unconfigured'
export interface LocalHealth { state: LocalState; detail: string; checkedAt: number }

const TTL_MS = 45_000
const PROBE_MS = 2_500
let cache: { key: string; at: number; value: LocalHealth } | null = null

/** One look at the server: GET {base}/models. Never throws. */
export async function probeLocal(baseUrl: string, model: string, apiKey?: string, fetchFn: typeof fetch = fetch): Promise<LocalHealth> {
  const at = Date.now()
  if (!baseUrl) return { state: 'unconfigured', detail: 'No address is set for the local server.', checkedAt: at }
  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(PROBE_MS),
    })
    if (res.status === 503) return { state: 'loading', detail: 'The server is up and still loading the model.', checkedAt: at }
    if (res.status === 401 || res.status === 403) return { state: 'offline', detail: 'The local server rejected the local key.', checkedAt: at }
    if (!res.ok) return { state: 'offline', detail: `The local server answered HTTP ${res.status}.`, checkedAt: at }
    const body: any = await res.json().catch(() => null)
    const ids: string[] = Array.isArray(body?.data) ? body.data.map((m: any) => String(m?.id ?? '')) : Array.isArray(body?.models) ? body.models.map((m: any) => String(m?.name ?? m?.model ?? '')) : []
    if (!ids.length) return { state: 'not_running', detail: 'The server is up but no model is loaded.', checkedAt: at }
    const want = model.toLowerCase()
    if (want && !ids.some(i => i.toLowerCase() === want || i.toLowerCase().startsWith(want) || i.toLowerCase().includes(want))) {
      return { state: 'not_running', detail: `The server is up but ${model} is not the model it has loaded.`, checkedAt: at }
    }
    return { state: 'ready', detail: 'The model is loaded and answering.', checkedAt: at }
  } catch {
    return { state: 'offline', detail: 'The local model server cannot be reached. It may be switched off on purpose (for example, the GPU is in use).', checkedAt: at }
  }
}

/** The same, remembered for about 45 seconds per address and model. `fresh` skips the memory. */
export async function localHealth(baseUrl: string, model: string, apiKey?: string, fresh = false): Promise<LocalHealth> {
  const key = `${baseUrl}|${model}`
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < TTL_MS) return cache.value
  const value = await probeLocal(baseUrl, model, apiKey)
  cache = { key, at: Date.now(), value }
  return value
}

export function resetLocalHealthCache(): void { cache = null }

export const LOCAL_STATE_WORD: Record<LocalState, string> = {
  ready: 'ready', loading: 'loading', not_running: 'not running', offline: 'server offline', unconfigured: 'not set up',
}
