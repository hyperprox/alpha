'use client'

// =============================================================================
//  HyperProx — Arr Stack, failing indexers on the Needs tab
//
//  One card per failing indexer: why it fails in a sentence (read from Prowlarr's own log by routes/arr-indexers.ts),
//  and the buttons that fit: Test again, Use FlareSolverr (when the cause is a Cloudflare check), Pause, Turn off,
//  Remove, and Find a replacement (public indexers Prowlarr knows, each added only if Prowlarr's own test passes).
//  Every button asks first, the server asks again (IN_PAGE) and audits, and the card says what the read-back found.
//  Only admins see the buttons. If the reading cannot be had, the old pointer to Advanced is shown instead.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { IN_PAGE } from '@/lib/confirm-bus'
import { ConfirmBox } from './Requests'
import c from './arrux.module.css'
import q from './queue.module.css'

export interface FailingIndexer {
  id: number; name: string; state: 'failing' | 'paused'; since: string | null; retryAt: string | null
  cause: { kind: string; plain: string }; detail: string | null; canFlare: boolean; usesFlare: boolean; resumeAt: string | null
}
export interface IndexerStatus { configured: boolean; failing: FailingIndexer[]; flaresolverr: boolean; checkedAt: string }
export interface IndexerActResult { done: boolean; summary: string; notes: string[]; status: IndexerStatus }
export interface Replacement { definition: string; name: string; description: string; language: string }
export type IndexerAct = { action: 'test' | 'flaresolverr' | 'pause' | 'disable' | 'enable' | 'remove'; id: number; name: string; days?: number }
  | { action: 'add'; definition: string; name: string }

export const PAUSE_CHOICES = [1, 3, 7, 14, 30]

/** The question the confirm box asks (the server asks the same, from lib/confirm-text.ts). */
export function indexerConfirm(a: IndexerAct): string {
  switch (a.action) {
    case 'test': return `Test ${a.name} now? Prowlarr searches it once; it can take up to a minute.`
    case 'flaresolverr': return `Send ${a.name} through FlareSolverr? It adds the FlareSolverr tag to this one indexer and tests it. No other indexer changes.`
    case 'pause': return `Switch ${a.name} off for ${a.days} days? It switches itself back on afterwards.`
    case 'disable': return `Switch ${a.name} off and leave it off? It stays in Prowlarr and you can switch it on again.`
    case 'enable': return `Switch ${a.name} on again?`
    case 'remove': return `Remove ${a.name} from Prowlarr? Its settings are deleted. You can add it again from the list of indexers.`
    case 'add': return `Add ${a.name} to Prowlarr? Prowlarr tests it first and does not add it if the test fails.`
  }
}
export const INDEXER_YES: Record<IndexerAct['action'], string> = { test: 'Test', flaresolverr: 'Use FlareSolverr', pause: 'Pause', disable: 'Turn off', enable: 'Turn on', remove: 'Remove', add: 'Add' }

/** "retry in 2 h" / "paused until 5 Dec": the time words on a card. Pure. */
export function whenWords(iso: string | null, now: number, lead: string): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return ''
  const mins = Math.round((t - now) / 60_000)
  if (mins <= 0) return ''
  if (mins < 90) return `${lead} in ${mins} min`
  if (mins < 48 * 60) return `${lead} in ${Math.round(mins / 60)} h`
  return `${lead} in ${Math.round(mins / 1440)} days`
}

export function IndexerCard({ ix, canAct, busy, now, onAct, onFind }: {
  ix: FailingIndexer; canAct: boolean; busy: boolean; now: number; onAct: (a: IndexerAct) => void; onFind: () => void
}) {
  const [days, setDays] = useState(7)
  const paused = ix.state === 'paused'
  const wait = paused ? whenWords(ix.resumeAt, now, 'comes back') : whenWords(ix.retryAt, now, 'Prowlarr retries')
  return (
    <li className={c.need} data-sev="warn" data-indexer={ix.id}>
      <div className={c.needHead}><b className={c.needTitle}>{ix.name}</b></div>
      <p className={c.needWhat}>{paused ? 'Switched off for now.' : ix.cause.plain}{wait ? ` ${wait}.` : ''}</p>
      {ix.detail && !paused && <details className={q.details}><summary>What Prowlarr logged</summary><p>{ix.detail}</p></details>}
      {canAct ? (
        <div className={c.needAct}>
          {paused
            ? <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'enable', id: ix.id, name: ix.name })}>Turn on now</button>
            : <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'test', id: ix.id, name: ix.name })}>Test again</button>}
          {ix.canFlare && <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'flaresolverr', id: ix.id, name: ix.name })}>Use FlareSolverr</button>}
          {!paused && (
            <>
              <label className={q.actNote}>Pause for{' '}
                <select value={days} onChange={e => setDays(Number(e.target.value))} disabled={busy} aria-label={`Days to pause ${ix.name}`}>
                  {PAUSE_CHOICES.map(d => <option key={d} value={d}>{d} {d === 1 ? 'day' : 'days'}</option>)}
                </select>
              </label>
              <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'pause', id: ix.id, name: ix.name, days })}>Pause</button>
              <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'disable', id: ix.id, name: ix.name })}>Turn off</button>
            </>
          )}
          <button type="button" className={q.actGo} disabled={busy} onClick={onFind}>Find a replacement</button>
          <button type="button" className={q.actGo} disabled={busy} onClick={() => onAct({ action: 'remove', id: ix.id, name: ix.name })}>Remove</button>
        </div>
      ) : <p className={c.needAsk}>Ask an admin to fix this.</p>}
    </li>
  )
}

/** The cards for one reading (rendered in tests). */
export function IndexerCardsView({ status, canAct, busy, now, pending, result, replacements, err, onAct, onFind, onAdd, onYes, onNo, onGoto }: {
  status: IndexerStatus | null; canAct: boolean; busy: boolean; now: number
  pending: IndexerAct | null; result: IndexerActResult | null; replacements: Replacement[] | null; err: string | null
  onAct: (a: IndexerAct) => void; onFind: () => void; onAdd: (r: Replacement) => void; onYes: () => void; onNo: () => void; onGoto?: () => void
}) {
  if (!status || !status.configured) {
    return (
      <li className={c.need} data-sev="warn">
        <div className={c.needHead}><b className={c.needTitle}>Some indexers are failing</b></div>
        <p className={c.needWhat}>{err ?? 'HyperProx could not read the reasons from Prowlarr just now.'} Advanced shows the detail.</p>
        {onGoto && <div className={c.needAct}><button type="button" className={q.actGo} onClick={onGoto}>Open Advanced</button></div>}
      </li>
    )
  }
  return (
    <>
      {status.failing.map(ix => <IndexerCard key={ix.id} ix={ix} canAct={canAct && !pending} busy={busy} now={now} onAct={onAct} onFind={onFind} />)}
      {(pending || result || err || replacements) && (
        <li className={c.need} data-sev="warn" aria-label="Indexer action">
          {err && <p className={q.err} role="alert">{err}</p>}
          {pending && <ConfirmBox text={indexerConfirm(pending)} yes={INDEXER_YES[pending.action]} busy={busy} onYes={onYes} onNo={onNo} />}
          {result && <div className={q.actResult} data-ok={result.done} role="status"><p>{result.summary}</p>{result.notes.map(n => <p key={n} className={q.actNote}>{n}</p>)}</div>}
          {replacements && !pending && (
            <div aria-label="Replacement indexers">
              <p className={c.needWhat}>Public indexers Prowlarr knows that you do not have yet. Each is tested first and only added if it works.</p>
              {replacements.length === 0 && <p className={q.actNote}>Prowlarr offers none you do not already have.</p>}
              <ul className={c.needs}>
                {replacements.map(r => (
                  <li key={r.definition} className={c.need}>
                    <div className={c.needHead}><b className={c.needTitle}>{r.name}</b></div>
                    {r.description && <p className={c.needWhat}>{r.description}</p>}
                    {canAct && <div className={c.needAct}><button type="button" className={q.actGo} disabled={busy} onClick={() => onAdd(r)}>Add {r.name}</button></div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      )}
    </>
  )
}

/** Reads the failing indexers every 30 s while the tab is visible, and runs the confirmed actions. */
export function IndexerCards({ canAct, onGoto, onChanged }: { canAct: boolean; onGoto?: () => void; onChanged?: () => void }) {
  const [status, setStatus] = useState<IndexerStatus | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pending, setPending] = useState<IndexerAct | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<IndexerActResult | null>(null)
  const [replacements, setReplacements] = useState<Replacement[] | null>(null)
  const load = useCallback(async () => {
    const r = await apiJson<{ data: IndexerStatus }>('/api/plugins/arrstack/indexers')
    if (r.ok && r.body?.data) { setStatus(r.body.data); setErr(null) } else setErr(r.error ?? 'no answer')
  }, [])
  useEffect(() => {
    void load()
    const t = setInterval(() => { if (!document.hidden) void load() }, 30_000)
    return () => clearInterval(t)
  }, [load])
  const find = async () => {
    setBusy(true)
    const r = await apiJson<{ data: { replacements: Replacement[] } }>('/api/plugins/arrstack/indexers/replacements')
    setBusy(false)
    if (!r.ok || !r.body?.data) { setErr(r.error ?? 'Prowlarr’s list could not be read.'); return }
    setErr(null); setResult(null); setReplacements(r.body.data.replacements)
  }
  const run = async () => {
    if (!pending) return
    setBusy(true)
    const r = await apiJson<{ data: IndexerActResult }>('/api/plugins/arrstack/indexers/actions', 'POST', pending, IN_PAGE)
    setBusy(false); setPending(null)
    if (!r.ok || !r.body?.data) { setErr(r.error ?? 'That did not work.'); return }
    setErr(null); setResult(r.body.data); setStatus(r.body.data.status)
    if (pending.action === 'add') setReplacements(null)
    onChanged?.()
  }
  return (
    <IndexerCardsView status={status} canAct={canAct} busy={busy} now={Date.now()} pending={pending} result={result} replacements={replacements} err={err}
      onAct={a => { setResult(null); setReplacements(null); setPending(a) }} onFind={() => void find()}
      onAdd={r => { setResult(null); setPending({ action: 'add', definition: r.definition, name: r.name }) }}
      onYes={() => void run()} onNo={() => setPending(null)} onGoto={onGoto} />
  )
}
