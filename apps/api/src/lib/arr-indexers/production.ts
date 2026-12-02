// =============================================================================
//  HyperProx — Arr Stack indexers: production wiring
//
//  Prowlarr is reached through the Arr Stack plug-in's own endpoint (its key stays in the plug-in client). Pauses are
//  kept in the small settings table so a restart does not forget when to switch an indexer back on. The timer looks for
//  an ended pause every 15 minutes; it does nothing while HyperProx is locked (the key is in the vault).
// =============================================================================

import { findPlugin } from '../../plugins'
import { pluginEndpointClient } from '../plugin-host'
import { auditOrThrow } from '../audit'
import { isUnlocked } from '../vault/state'
import { wizardStore } from '../catalogue-store'
import { IndexerService, type PauseStore } from './service'

const ROW = 'arr-indexer-pauses'

export const wizardPauses = (): PauseStore => ({
  async load() {
    const r = await wizardStore().get(ROW)
    const d = r && r.kind === 'setting' ? r.data as Record<string, unknown> : {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(d ?? {})) if (/^\d{1,6}$/.test(k) && typeof v === 'string' && !Number.isNaN(Date.parse(v))) out[k] = v
    return out
  },
  async save(p) { await wizardStore().put({ id: ROW, kind: 'setting', owner: 'arrstack', data: p, expiresAt: null }) },
})

let shared: IndexerService | null = null

export function indexerService(): IndexerService {
  if (shared) return shared
  shared = new IndexerService({
    prowlarr: async () => { const p = findPlugin('arrstack'); return p ? pluginEndpointClient(p, 'prowlarr').catch(() => null) : null },
    audit: (action, details) => auditOrThrow(action, 'plugin:arrstack', details),
    now: () => Date.now(),
    pauses: wizardPauses(),
  })
  return shared
}

/** Tests and the demo build set their own (or none). */
export function setIndexerService(s: IndexerService | null): void { shared = s }

/** Switch back on any indexer whose pause has run out. Returns the stop. */
export function startIndexerTimer(svc: { resumeDue(): Promise<unknown> }, log?: (m: string) => void, everyMs = 15 * 60_000): () => void {
  const go = () => { if (isUnlocked()) svc.resumeDue().catch(e => log?.(`[arr-indexers] resume failed: ${e?.message ?? e}`)) }
  const every = setInterval(go, everyMs)
  every.unref?.()
  return () => clearInterval(every)
}
