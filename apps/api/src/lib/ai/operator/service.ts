// The operator service: settings, tier status, spend and the local-tier key, around the router.
import type { OperatorStore } from './store'
import { askOperator, monthSpend, type AskInput, type OperatorDeps, type OperatorResult, type TierCall } from './router'
import { DEFAULT_PRICES, monthStart } from './pricing'
import { localHealth, LOCAL_STATE_WORD, type LocalHealth } from './local-health'
import { LocalControl, type LocalDeps } from './local-control'
import { TIERS, isCloud, normalizeSettings, type OperatorSettings, type Tier } from './types'

export interface ServiceDeps {
  store: OperatorStore
  call: TierCall
  vaultUnlocked: () => boolean
  /** Whether a key is stored for the local tier, and for Anthropic. Never the values. */
  localKeyStored: () => Promise<boolean>
  /** The local tier's key, for the health probe only. Never returned or logged. */
  localKey?: () => Promise<string>
  /** Tests swap the probe; production uses the real, cached one. */
  probe?: (baseUrl: string, model: string, apiKey: string | undefined, fresh: boolean) => Promise<LocalHealth>
  anthropicKeyStored: () => Promise<boolean>
  /** What starting, stopping and watching the local model needs from the cluster. Absent: the controls are off (tests, a build with no cluster). */
  local?: Omit<LocalDeps, 'settings' | 'health'>
  /** Vault writes, for a signed-in session only (lib/credentials.ts refuses an API token). */
  saveLocalKey: (value: string) => Promise<void>
  clearLocalKey: () => Promise<void>
  knownHosts?: () => Promise<string[]>
  audit?: OperatorDeps['audit']
  matcher?: OperatorDeps['matcher']
  scoreTier?: OperatorDeps['scoreTier']
  context?: OperatorDeps['context']
  playbooks?: OperatorDeps['playbooks']
  now?: () => Date
}

export interface TierStatus {
  tier: Tier; enabled: boolean; model: string; cloud: boolean
  configured: boolean
  /** In words: what is still needed, or why the tier is off. Empty when it is ready. */
  missing: string
  /** Enabled and configured. */
  ready: boolean
  /** The local tier only: whether the server is up and the model is loaded. */
  health?: LocalHealth & { word: string }
}

export class OperatorService {
  constructor(private d: ServiceDeps) {}

  private control: LocalControl | null = null
  /** Start, stop and watch the local model; null when this build has no cluster wiring. */
  localControl(): LocalControl | null {
    if (!this.d.local) return null
    return (this.control ??= new LocalControl({
      ...this.d.local,
      settings: () => this.settings(),
      health: async fresh => this.health(await this.settings(), fresh),
    }))
  }

  private now(): Date { return this.d.now?.() ?? new Date() }

  settings(): Promise<OperatorSettings> { return this.d.store.getSettings() }

  /** A partial change merged into the stored settings, validated, not saved. Tiers merge one by one. */
  async preview(patch: unknown): Promise<{ current: OperatorSettings; next: OperatorSettings }> {
    const cur = await this.settings()
    const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, any>
    const next = normalizeSettings({
      ...cur, ...p,
      tiers: Object.fromEntries(TIERS.map(t => [t, { ...cur.tiers[t], ...(p.tiers?.[t] ?? {}) }])),
      classStart: { ...cur.classStart, ...(p.classStart ?? {}) },
      priceOverrides: p.priceOverrides !== undefined ? p.priceOverrides : cur.priceOverrides,
    })
    return { current: cur, next }
  }

  async saveSettings(patch: unknown, by: string): Promise<OperatorSettings> {
    const { next } = await this.preview(patch)
    await this.d.store.saveSettings(next, by)
    return next
  }

  /** The local server and model, probed (cached about 45 s). */
  async health(s: OperatorSettings, fresh = false): Promise<LocalHealth> {
    const key = this.d.localKey ? await this.d.localKey().catch(() => '') : ''
    return (this.d.probe ?? localHealth)(s.localBaseUrl, s.tiers.local.model, key || undefined, fresh)
  }

  async tiers(fresh = false): Promise<TierStatus[]> {
    const s = await this.settings()
    const out: TierStatus[] = []
    for (const t of TIERS) {
      const r = await this.readiness(t, s)
      const h = t === 'local' && s.tiers.local.enabled && r.configured ? await this.health(s, fresh) : undefined
      out.push({ tier: t, enabled: s.tiers[t].enabled, model: s.tiers[t].model, cloud: isCloud(t), configured: r.configured && (!h || h.state === 'ready'), missing: h && h.state !== 'ready' ? `the local model (${LOCAL_STATE_WORD[h.state]})` : r.missing, ready: s.tiers[t].enabled && r.configured && (!h || h.state === 'ready'), ...(h ? { health: { ...h, word: LOCAL_STATE_WORD[h.state] } } : {}) })
    }
    return out
  }

  /** Is the tier set up, apart from whether it is switched on? */
  private async readiness(tier: Tier, s: OperatorSettings): Promise<{ configured: boolean; missing: string }> {
    if (!this.d.vaultUnlocked()) return { configured: false, missing: 'HyperProx is locked' }
    if (tier === 'local') {
      if (!s.localBaseUrl) return { configured: false, missing: 'an address for the local server' }
      if (!s.tiers.local.model) return { configured: false, missing: 'a model name' }
      return { configured: true, missing: '' }
    }
    return (await this.d.anthropicKeyStored().catch(() => false))
      ? { configured: true, missing: '' }
      : { configured: false, missing: 'an Anthropic key (AI, Providers)' }
  }

  async spend(): Promise<{ month: string; monthUsd: number; capUsd: number; byTier: Record<Tier, { calls: number; usd: number }>; prices: typeof DEFAULT_PRICES }> {
    const now = this.now(), s = await this.settings()
    const rows = await this.d.store.usageSince(monthStart(now))
    const byTier = Object.fromEntries(TIERS.map(t => [t, { calls: 0, usd: 0 }])) as Record<Tier, { calls: number; usd: number }>
    for (const r of rows) { byTier[r.tier].calls++; byTier[r.tier].usd = Math.round((byTier[r.tier].usd + r.costUsd) * 1e6) / 1e6 }
    return {
      month: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`,
      monthUsd: await monthSpend(this.d.store, now), capUsd: s.monthlyCapUsd, byTier,
      prices: Object.fromEntries(TIERS.map(t => [t, s.priceOverrides[t] ?? DEFAULT_PRICES[t]])) as typeof DEFAULT_PRICES,
    }
  }

  async keyStatus(): Promise<{ localKeyStored: boolean; anthropicKeyStored: boolean; locked: boolean }> {
    if (!this.d.vaultUnlocked()) return { localKeyStored: false, anthropicKeyStored: false, locked: true }
    return { localKeyStored: await this.d.localKeyStored().catch(() => false), anthropicKeyStored: await this.d.anthropicKeyStored().catch(() => false), locked: false }
  }

  async setLocalKey(value: string): Promise<void> {
    if (value === '') await this.d.clearLocalKey()
    else await this.d.saveLocalKey(value)
  }

  /** What the router needs, built from this service. Also what a chat connector's askOperator() call uses. */
  routerDeps(): OperatorDeps {
    return {
      store: this.d.store, call: this.d.call, vaultUnlocked: this.d.vaultUnlocked, knownHosts: this.d.knownHosts, audit: this.d.audit, now: this.d.now,
      matcher: this.d.matcher, scoreTier: this.d.scoreTier, context: this.d.context, playbooks: this.d.playbooks,
      tierReady: async (t, s) => {
        const r = await this.readiness(t, s)
        if (t === 'local' && r.configured) {
          const h = await this.health(s)
          if (h.state !== 'ready') return { ready: false, missing: `the local model is ${LOCAL_STATE_WORD[h.state]}` }
        }
        return { ready: r.configured, missing: r.missing ? `it still needs ${r.missing}` : undefined }
      },
    }
  }

  ask(input: AskInput): Promise<OperatorResult> { return askOperator(input, this.routerDeps()) }

  /** The read-only summary the AI's knowledge sources use. No secrets, no questions, no answers. */
  async summary(): Promise<{ tiers: TierStatus[]; spend: Awaited<ReturnType<OperatorService['spend']>>; settings: OperatorSettings }> {
    return { tiers: await this.tiers(), spend: await this.spend(), settings: await this.settings() }
  }
}

