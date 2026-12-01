'use client'

// =============================================================================
//  HyperProx — AI, Operator, Tiers
//
//  The ladder of models the operator climbs (local, Haiku, Sonnet, Opus), what each costs, what is hidden before
//  anything leaves. Asking it a question happens in the AI side panel, on every page. The local model's key is pasted here and goes straight to the
//  vault: this page is only ever told "stored" or "not stored".
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson } from '@/lib/api'
import { Page, HudHeader, Panel } from '@/components/visual/kit'
import { Ladder, SpendMeter } from '@/components/ai/operator/OperatorView'
import { LocalModelControl } from '@/components/ai/operator/LocalModel'
import s from '@/components/ai/operator/operator.module.css'
import f from './form.module.css'
import { TIERS, parseTopics, tierWord, type Spend, type Tier, type TierStatus } from '@/lib/operator-view'

interface Settings {
  tiers: Record<Tier, { enabled: boolean; model: string }>
  localBaseUrl: string
  opusNeedsApproval: boolean
  monthlyCapUsd: number
  redactBeforeCloud: boolean
  localOnlyTopics: string[]
  localAutoUnloadMin: number
}
interface Keys { localKeyStored: boolean; anthropicKeyStored: boolean; locked: boolean }

export default function OperatorPage() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [keys, setKeys] = useState<Keys | null>(null)
  const [tiers, setTiers] = useState<TierStatus[]>([])
  const [spend, setSpend] = useState<Spend | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [topics, setTopics] = useState('')
  const [keyText, setKeyText] = useState('')
  // Where the last change went: the word "Saved" (or why not) shows beside the field that was edited, not only at the top.
  const [near, setNear] = useState<{ key: string; ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const [a, b, c] = await Promise.all([
      apiJson<{ settings: Settings; keys: Keys }>('/api/ai/operator/settings'),
      apiJson<{ tiers: TierStatus[] }>('/api/ai/operator/tiers'),
      apiJson<Spend>('/api/ai/operator/spend'),
    ])
    if (!a.ok) { setError(a.error ?? 'The operator settings could not be read.'); return }
    setError('')
    setSettings(a.body!.settings); setKeys(a.body!.keys); setTopics(a.body!.settings.localOnlyTopics.join('\n'))
    if (b.ok) setTiers(b.body!.tiers)
    if (c.ok) setSpend(c.body!)
  }, [])
  useEffect(() => { void load() }, [load])

  const save = async (patch: Record<string, unknown>, what: string, key = what) => {
    setSaved(''); setError(''); setNear(null)
    const r = await apiJson<{ settings: Settings }>('/api/ai/operator/settings', 'PUT', patch)
    if (!r.ok) { setNear({ key, ok: false, text: r.error ?? 'That did not save.' }); setError(r.error ?? 'That did not save.'); return }
    setSaved(`${what} saved.`)
    setNear({ key, ok: true, text: `Saved at ${new Date().toLocaleTimeString()}` })
    await load()
  }
  const Near = ({ k }: { k: string }) => near?.key === k
    ? <span className={near.ok ? f.ok : f.error} role={near.ok ? 'status' : 'alert'} style={{ marginLeft: 8 }}>{near.text}</span> : null
  const invalid = (k: string, text: string) => { setSaved(''); setNear({ key: k, ok: false, text }) }

  const saveKey = async (clear = false) => {
    setSaved(''); setError('')
    const r = await apiJson<{ stored: boolean }>('/api/ai/operator/key', 'PUT', { key: clear ? '' : keyText })
    setKeyText('')                       // never keep a pasted key on the page
    if (!r.ok) { setError(r.error ?? 'The key was not saved.'); return }
    setSaved(r.body!.stored ? 'Key stored in the vault.' : 'Key removed from the vault.')
    await load()
  }

  if (!settings) {
    return <Page><p className={f.hint}>{error || 'Loading the operator...'}</p></Page>
  }
  const locked = keys?.locked

  return (
    <Page>
      <HudHeader level={2} icon="plugin" label="AI operator"
        eyebrow="AI / Operator"
        title="Tiers"
        chips={[
          { label: 'Ready tiers', value: `${tiers.filter(t => t.ready).length} of ${tiers.length || TIERS.length}`, tone: tiers.some(t => t.ready) ? 'good' : 'warn' },
          { label: 'Opus', value: settings.opusNeedsApproval ? 'asks first' : 'runs freely', tone: settings.opusNeedsApproval ? 'good' : 'warn' },
          { label: 'Privacy', value: settings.redactBeforeCloud ? 'hidden before cloud' : 'not hidden', tone: settings.redactBeforeCloud ? 'good' : 'warn' },
        ]} />
      <p className={f.hint}><Link href="/ai">Back to AI</Link> · <Link href="/ai/handbook">Handbook: playbooks and house rules</Link> · Ask the operator in the AI side panel, on the right of every page.</p>

      {locked && <p className={f.notice} role="status">HyperProx is locked, so keys cannot be read or saved. Sign in to unlock it.</p>}
      {error && <p className={f.error} role="alert">{error}</p>}
      {saved && <p className={f.ok} role="status">{saved}</p>}

      <Panel title="The ladder" sub="A question starts on the cheapest tier that can handle it and moves up only when it has to.">
        <Ladder tiers={tiers} />
      </Panel>

      <Panel title="Spend" sub="Estimated from token counts, not billed. Your provider's invoice is the real figure.">
        {spend && <SpendMeter spend={spend} />}
        <label className={f.field}>
          <span className={f.label}>Monthly cap in US dollars (0 means no cap)<Near k="The cap" /></span>
          <input className={f.input} type="number" min={0} step="1" defaultValue={settings.monthlyCapUsd}
            onBlur={e => { const v = Number(e.target.value); if (!Number.isFinite(v) || v < 0) { invalid('The cap', 'Enter a number, 0 or more.'); return } if (v !== settings.monthlyCapUsd) void save({ monthlyCapUsd: v }, 'The cap') }} />
        </label>
      </Panel>

      <Panel title="Local model" sub="Any server that speaks the OpenAI chat format. Nothing you ask it leaves your network.">
        <LocalModelControl />
        <label className={f.field}>
          <span className={f.label}>Unload after this many idle minutes (0 keeps it loaded)<Near k="The idle time" /></span>
          <input className={f.input} type="number" min={0} max={1440} step="1" defaultValue={settings.localAutoUnloadMin}
            onBlur={e => { const v = Number(e.target.value); if (!Number.isInteger(v) || v < 0 || v > 1440) { invalid('The idle time', 'Enter whole minutes, 0 to 1440.'); return } if (v !== settings.localAutoUnloadMin) void save({ localAutoUnloadMin: v }, 'The idle time') }} />
        </label>
        <p className={f.hint}>HyperProx unloads a local model it started once it has sat idle this long, so the GPU goes back to Plex and Tunarr. A model that was already running when you opened this page is left alone.</p>
        <label className={f.field}>
          <span className={f.label}>Address<Near k="The address" /></span>
          <input className={f.input} defaultValue={settings.localBaseUrl} placeholder="http://10.0.0.5:8080/v1" inputMode="url"
            onBlur={e => { const v = e.target.value.trim(); if (v && !/^https?:\/\//i.test(v)) { invalid('The address', 'The address starts with http:// or https://.'); return } if (v !== settings.localBaseUrl) void save({ localBaseUrl: v }, 'The address') }} />
        </label>
        <label className={f.field}>
          <span className={f.label}>Model name<Near k="The model name" /></span>
          <input className={f.input} defaultValue={settings.tiers.local.model}
            onBlur={e => { const v = e.target.value.trim(); if (!v) { invalid('The model name', 'A model name is needed; the tier is not ready without one.'); return } if (v !== settings.tiers.local.model) void save({ tiers: { local: { model: v } } }, 'The model name') }} />
        </label>
        <label className={f.field}>
          <span className={f.label}>Key for the local model (optional)</span>
          <input className={f.input} type="password" autoComplete="off" value={keyText} onChange={e => setKeyText(e.target.value)}
            placeholder={keys?.localKeyStored ? 'A key is stored. Paste a new one to replace it.' : 'Paste the key if the server needs one'} />
        </label>
        <p className={f.hint}>Status: <b>{keys?.localKeyStored ? 'a key is stored in the vault' : 'no key stored'}</b>. HyperProx never shows a stored key again.</p>
        <div className={f.row}>
          <button type="button" className={s.primary} disabled={!keyText.trim() || locked} onClick={() => void saveKey()}>Store key</button>
          {keys?.localKeyStored && <button type="button" className={f.secondary} disabled={locked} onClick={() => void saveKey(true)}>Remove key</button>}
        </div>
      </Panel>

      <Panel title="Each tier" sub="Turn a tier off to skip it. The cloud tiers use the Anthropic key from AI, Settings.">
        {TIERS.map(t => (
          <div key={t} className={f.tierRow}>
            <label className={f.check}>
              <input type="checkbox" checked={settings.tiers[t].enabled} onChange={e => void save({ tiers: { [t]: { enabled: e.target.checked } } }, `${tierWord(t)}`)} />
              <span>{tierWord(t)}</span>
            </label>
            <Near k={tierWord(t)} />
            {t !== 'local' && (
              <>
              <Near k={`The ${tierWord(t)} model`} />
              <input className={f.input} aria-label={`${tierWord(t)} model`} defaultValue={settings.tiers[t].model}
                onBlur={e => { const v = e.target.value.trim(); if (!v) { invalid(`The ${tierWord(t)} model`, 'A model name is needed.'); return } if (v !== settings.tiers[t].model) void save({ tiers: { [t]: { model: v } } }, `The ${tierWord(t)} model`) }} />
              </>
            )}
          </div>
        ))}
        {keys && !keys.anthropicKeyStored && <p className={f.notice}>No Anthropic key is stored yet, so Haiku, Sonnet and Opus are not ready. Add one under <a href="/ai?tab=settings" style={{ color: 'var(--accent)' }}>AI, Settings</a>.</p>}
      </Panel>

      <Panel title="Safety" sub="What happens before anything is sent to the cloud.">
        <label className={f.check}>
          <input type="checkbox" checked={settings.opusNeedsApproval} onChange={e => void save({ opusNeedsApproval: e.target.checked }, 'The Opus setting')} />
          <span>Ask me before using Opus, every time</span>
        </label>
        <label className={f.check}>
          <input type="checkbox" checked={settings.redactBeforeCloud} onChange={e => void save({ redactBeforeCloud: e.target.checked }, 'The privacy setting')} />
          <span>Hide addresses and host names before anything goes to the cloud</span>
        </label>
        <label className={f.field}>
          <span className={f.label}>Keep these topics on the local model (one per line)</span>
          <textarea className={f.input} rows={3} value={topics} onChange={e => setTopics(e.target.value)}
            onBlur={() => { const next = parseTopics(topics); if (JSON.stringify(next) !== JSON.stringify(settings.localOnlyTopics)) void save({ localOnlyTopics: next }, 'The topic list') }}
            placeholder="payroll" />
        </label>
        <p className={f.hint}>A question that mentions any of these words is never sent to the cloud.</p>
      </Panel>
    </Page>
  )
}
