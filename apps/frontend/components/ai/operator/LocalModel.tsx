'use client'

// =============================================================================
//  HyperProx — the local model's controls
//
//  One line that says whether the local model is running, with the button that fits: Start (confirmed, admin), a progress
//  line while it loads, Unload when it is ready, or a link to the plug-in when the server cannot be reached from here.
//  When loading would squeeze what shares the GPU, the API refuses with the numbers and this asks: load on the CPU
//  instead (slower, the GPU is left alone), load anyway, or leave it. Used by the AI side panel and the settings page.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { localChip, startRefusal, type LocalStatus, type StartRefusal } from '@/lib/operator-view'
import s from './local-model.module.css'

export function useLocalModel() {
  const [local, setLocal] = useState<LocalStatus | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async (fresh = false) => {
    const r = await apiJson<{ local: LocalStatus }>(`/api/ai/operator/local${fresh ? '?fresh=1' : ''}`)
    if (r.ok) { setLocal(r.body!.local); setErr('') } else if (r.status !== 403) setErr(r.error ?? '')
  }, [])
  const moving = local?.state === 'starting' || local?.state === 'loading'
  useEffect(() => {
    void load()
    const id = setInterval(() => void load(moving), moving ? 3_000 : 60_000)
    return () => clearInterval(id)
  }, [load, moving])
  return { local, err, reload: load }
}

export function LocalModelView({ local, err, busy, refusal, onStart, onStop, onCancel }: {
  local: LocalStatus | null; err?: string; busy?: boolean; refusal?: StartRefusal | null
  onStart?: (mode: 'auto' | 'cpu' | 'anyway') => void; onStop?: () => void; onCancel?: () => void
}) {
  const c = localChip(local)
  if (!local) return err ? <p className={`${s.box} ${s.err}`} role="alert">{err}</p> : null
  const pct = local.loading?.expectedS ? Math.min(95, Math.round((local.loading.elapsedS / local.loading.expectedS) * 100)) : null
  return (
    <div className={s.box} role="status" aria-live="polite" title={local.detail}>
      <div className={`${s.line} ${local.state === 'ready' ? s.ready : ''}`}>
        <span>{c.text}</span>
        {c.action === 'start' && <button type="button" className={s.btn} disabled={busy} onClick={() => onStart?.('auto')}>Start</button>}
        {c.action === 'stop' && <button type="button" className={s.plain} disabled={busy} onClick={() => onStop?.()}>Unload</button>}
        {c.action === 'plugin' && <a className={s.plain} href={local.pluginHref}>Open plug-in</a>}
        {c.action === 'setup' && <a className={s.btn} href={local.setup?.href ?? local.pluginHref}>Set up a local model</a>}
      </div>
      {c.busy && pct !== null && <span className={s.bar} aria-hidden><i style={{ width: `${pct}%` }} /></span>}
      {c.action === 'plugin' && local.why && <span className={s.warn}>{local.why}</span>}
      {c.action === 'setup' && local.setup && <span>Recommended: {local.setup.model} (about {local.setup.sizeGb} GB). {local.setup.note}</span>}
      {refusal && (
        <div className={s.ask} role="alert">
          <span>{refusal.message}</span>
          <div className={s.row}>
            {refusal.options.includes('cpu') && <button type="button" className={s.btn} onClick={() => onStart?.('cpu')}>Load on CPU instead</button>}
            {refusal.options.includes('anyway') && <button type="button" className={s.plain} onClick={() => onStart?.('anyway')}>Load anyway</button>}
            <button type="button" className={s.plain} onClick={() => onCancel?.()}>Leave it</button>
          </div>
        </div>
      )}
      {err && !refusal && <span className={s.err} role="alert">{err}</span>}
    </div>
  )
}

export function LocalModelControl() {
  const { local, err, reload } = useLocalModel()
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<StartRefusal | null>(null)
  const [actErr, setActErr] = useState('')
  const start = async (mode: 'auto' | 'cpu' | 'anyway') => {
    setBusy(true); setActErr(''); setRefusal(null)
    const r = await apiJson<any>('/api/ai/operator/local/start', 'POST', { mode })
    setBusy(false)
    if (!r.ok) {
      const ask = startRefusal(r.code, r.error, r.body)
      if (ask) setRefusal(ask); else if (r.code !== 'confirm_cancelled') setActErr(r.error ?? 'That did not start.')
    }
    await reload(true)
  }
  const stop = async () => {
    setBusy(true); setActErr(''); setRefusal(null)
    const r = await apiJson<any>('/api/ai/operator/local/stop', 'POST', {})
    setBusy(false)
    if (!r.ok && r.code !== 'confirm_cancelled') setActErr(r.error ?? 'That did not stop.')
    await reload(true)
  }
  return <LocalModelView local={local} err={actErr || err} busy={busy} refusal={refusal} onStart={m => void start(m)} onStop={() => void stop()} onCancel={() => setRefusal(null)} />
}
