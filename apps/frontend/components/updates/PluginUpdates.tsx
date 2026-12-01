'use client'

// =============================================================================
//  HyperProx — the Updates card inside a plug-in
//
//  Every program of a plug-in that HyperProx can update, or at least show the version of: the installed version, the newest,
//  "Up to date" or "Update available", when it was checked, and the changelog. A program HyperProx can update has the
//  same "Update to <version>" button as everywhere (AppUpdateDialog: confirm, snapshot, job, roll back). A program it only
//  shows (Home Assistant, NAS and router firmware) says plainly that it is not updated from here, why, and where to do
//  it. "Update all" runs the waiting updates of this plug-in one at a time and stops at the first failure.
//
//  Admin only, like the Updates page: anyone else gets nothing here.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdatesAllPlan, UpdatesCard, UpdatesCardProgram, UpdatesJob } from '@hyperprox/types'
import { apiJson } from '@/lib/api'
import { apiRead } from '@/lib/updates-read'
import { IN_PAGE } from '@/lib/confirm-bus'
import { cardQuery, readingWords, checkedWords, needsWords, programState, startAllBody, startRefusal, stateWords, viewOfAllJob, waitingCount, type ReadingProgress } from '@/lib/app-update'
import { Badge, Btn, ConfirmDialog, Notice } from '@/components/updates/ui'
import { StepList } from '@/components/updates/JobPanel'
import { AppUpdateButton } from '@/components/updates/AppUpdateDialog'
import { ChangelogList } from '@/components/updates/ChangelogList'
import { PlanLoading } from '@/components/updates/PlanLoading'
import { updateLabel } from '@/lib/app-update'
import { Page, Panel } from '@/components/visual/kit'

function useCard(plugin: string) {
  const [card, setCard] = useState<UpdatesCard | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState<ReadingProgress | null>(null)
  const load = useCallback(async (refresh = false) => {
    setChecking(refresh); setError(null); setReading(null)
    const r = await apiRead<{ card: UpdatesCard | null }>(cardQuery(plugin, { refresh }), 'GET', undefined, { onReading: b => setReading(b?.progress ?? null) })
    setChecking(false)
    if (r.ok) setCard(r.body?.card ?? null)
    else if (r.status !== 403 && r.status !== 404) setError(startRefusal(r))
  }, [plugin])
  useEffect(() => { void load(false) }, [load])
  return { card, checking, error, load, reading }
}

const stateTone = (p: UpdatesCardProgram) => { const s = programState(p); return s === 'current' || s === 'show-current' ? 'good' as const : s === 'unknown' ? 'muted' as const : 'warn' as const }

function Program({ p, onChanged }: { p: UpdatesCardProgram; onChanged: () => void }) {
  const st = programState(p)
  return (
    <li className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--border)' }} data-state={st}>
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm" style={{ color: 'var(--text-bright)' }}>{p.name}</b>
        {p.where && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>in {p.where}</span>}
        <Badge tone={stateTone(p)}>{stateWords(p)}</Badge>
        <span className="ml-auto font-mono text-xs" style={{ color: 'var(--text-soft)' }}>
          Installed {p.installed ?? '?'} · Latest {p.latest ?? 'not known'}
        </span>
      </div>
      {st === 'update' && !p.excluded && p.ref && (
        <AppUpdateButton app={{ vmid: p.ref.vmid, provider: p.ref.provider, appKey: p.ref.key }} label={updateLabel(p.name, p.latest)} kind="primary" onChanged={onChanged} />
      )}
      {p.excluded && p.ref && (
        <div className="space-y-2">
          <Btn kind="primary" disabled aria-label={`${updateLabel(p.name, p.latest)} (excluded by your update policy)`}>{updateLabel(p.name, p.latest)}</Btn>
          <Notice tone="warn">Excluded by your update policy. <a className="underline" href={`/updates?policy=${p.ref.vmid}`}>Include in Policy</a> to update it from here.</Notice>
        </div>
      )}
      {st === 'blocked' && !p.excluded && <Notice tone="warn">{p.blocked}</Notice>}
      {p.kind === 'show' && (
        <div className="space-y-1 text-sm" style={{ color: 'var(--text-soft)' }}>
          <p><b>Not updated from HyperProx.</b> {p.why}</p>
          <p>{p.updateWhere}</p>
          {p.unknown && <p>{p.unknown}</p>}
          {p.updateUrl && <a className="text-xs underline" href={p.updateUrl} target="_blank" rel="noopener noreferrer">{p.updateLabel ?? 'Open the updater'}</a>}
        </div>
      )}
      {(p.updateAvailable || p.notes.length > 0) && (
        <details>
          <summary className="cursor-pointer text-xs" style={{ color: 'var(--text-muted)' }}>What changed{p.notes.some(n => n.breaking) ? ' (breaking changes)' : ''}</summary>
          <div className="mt-2"><ChangelogList notes={p.notes} notesUrl={p.notesUrl} name={p.name} /></div>
        </details>
      )}
      {!p.updateAvailable && p.notes.length === 0 && p.notesUrl && <a className="text-xs underline" href={p.notesUrl} target="_blank" rel="noopener noreferrer">Release notes</a>}
    </li>
  )
}

/** The card. Renders nothing when the plug-in has nothing to update or show, or when the viewer is not an admin. */
export function PluginUpdates({ plugin }: { plugin: string }) {
  const { card, checking, error, load, reading } = useCard(plugin)
  const [all, setAll] = useState(false)
  if (!card || !card.programs.length) return error ? <Page className="!pb-0"><Notice tone="warn">{error}</Notice></Page> : null
  const n = waitingCount(card)
  return (
    <Page className="!pb-0"><Panel title="Updates" sub={checking ? readingWords(reading).toUpperCase() : `${checkedWords(card.checkedAt).toUpperCase()}${n ? ` · ${needsWords(n).toUpperCase()}` : ''}`} actions={
      <div className="flex flex-wrap gap-2">
        {card.updateAll && <Btn kind="primary" small disabled={checking} onClick={() => setAll(true)}>Update all ({card.updatable})</Btn>}
        <Btn small disabled={checking} onClick={() => void load(true)}>{checking ? 'Checking…' : 'Check now'}</Btn>
      </div>
    }>
      {error && <Notice tone="warn">{error}</Notice>}
      <ul className="m-0 grid list-none gap-2 p-0" aria-label="Programs and their updates">
        {card.programs.map(p => <Program key={`${p.kind}:${p.name}:${p.ref?.key ?? ''}`} p={p} onChanged={() => void load(true)} />)}
      </ul>
      {all && <UpdateAllDialog plugin={plugin} onClose={() => setAll(false)} onChanged={() => void load(true)} />}
    </Panel></Page>
  )
}

/** One line for "What needs you": "N updates available", with the button inline. Nothing when nothing is waiting. */
export function PluginUpdatesLine({ plugin }: { plugin: string }) {
  const { card, load } = useCard(plugin)
  const [all, setAll] = useState(false)
  const n = waitingCount(card)
  if (!card || !n) return null
  const one = card.programs.filter(p => p.updateAvailable && p.kind === 'update' && !p.blocked)
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="status" style={{ marginTop: 8 }}>
      <Badge tone="warn">{needsWords(n)}</Badge>
      <span style={{ color: 'var(--text-soft)' }}>{card.programs.filter(p => p.updateAvailable).map(p => p.name).join(', ')}</span>
      {one.length === 1 && one[0].ref && <AppUpdateButton app={{ vmid: one[0].ref.vmid, provider: one[0].ref.provider, appKey: one[0].ref.key }} label={updateLabel(one[0].name, one[0].latest)} kind="primary" small onChanged={() => void load(true)} />}
      {card.updateAll && <Btn kind="primary" small onClick={() => setAll(true)}>Update all ({card.updatable})</Btn>}
      {all && <UpdateAllDialog plugin={plugin} onClose={() => setAll(false)} onChanged={() => void load(true)} />}
    </div>
  )
}

const ACTIVE = ['planned', 'running', 'paused', 'awaiting-confirm']

export function UpdateAllDialog({ plugin, onClose, onChanged }: { plugin: string; onClose: () => void; onChanged?: () => void }) {
  const [plan, setPlan] = useState<UpdatesAllPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stage, setStage] = useState<'loading' | 'review' | 'running' | 'done' | 'failed'>('loading')
  const [job, setJob] = useState<UpdatesJob | null>(null)
  const [busy, setBusy] = useState(false)
  const [rollbackAsk, setRollbackAsk] = useState<string | null>(null)
  const jobId = useRef<string | null>(null)

  const [reading, setReading] = useState<ReadingProgress | null>(null)
  // The server reads this plug-in's apps in the background and answers 202 with how far it is; this asks again until the
  // plan is ready. `only` asks again for just those apps (provider:key), keeping what the others read as.
  const readPlan = useCallback(async (only?: string[]) => {
    setStage('loading'); setError(null); setReading(null)
    const r = await apiRead<{ all?: UpdatesAllPlan }>(cardQuery(plugin, { plan: true, refresh: true, only }), 'GET', undefined, { onReading: b => setReading(b?.progress ?? null) })
    if (!r.ok || !r.body?.all) { setError(startRefusal(r)); setStage('failed'); return }
    setPlan(r.body.all); setStage('review')
  }, [plugin])
  useEffect(() => { void readPlan() }, [readPlan])

  const loadJob = useCallback(async () => {
    if (!jobId.current) return
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(jobId.current)}`)
    if (r.ok && r.body?.job) setJob(r.body.job)
  }, [])
  useEffect(() => {
    if (stage !== 'running') return
    const t = setInterval(() => void loadJob(), 3000)
    return () => clearInterval(t)
  }, [stage, loadJob])

  const names = plan?.programs.map(p => p.name) ?? []
  const view = viewOfAllJob(job, names)
  useEffect(() => {
    if (stage !== 'running') return
    if (view.stage === 'done') { setStage('done'); onChanged?.() }
    else if (view.stage === 'failed') { setStage('failed'); onChanged?.() }
  }, [stage, view.stage, onChanged])

  const start = async () => {
    if (!plan) return
    setBusy(true); setError(null)
    const r = await apiJson<{ job: UpdatesJob }>('/api/updates/jobs', 'POST', startAllBody(plan), IN_PAGE)
    setBusy(false)
    if (!r.ok || !r.body?.job) { setError(startRefusal(r)); return }
    jobId.current = r.body.job.id; setJob(r.body.job); setStage('running')
  }
  const confirmGo = async () => {
    if (!jobId.current) return
    setBusy(true)
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(jobId.current)}/confirm`, 'POST', undefined, IN_PAGE)
    setBusy(false)
    if (!r.ok) setError(startRefusal(r)); else if (r.body?.job) setJob(r.body.job)
  }
  const end = async () => {
    if (!jobId.current) return
    setBusy(true)
    await apiJson(`/api/updates/jobs/${encodeURIComponent(jobId.current)}/cancel`, 'POST')
    setBusy(false); onClose()
  }
  const rollBack = async (vmid: string) => {
    if (!jobId.current) return
    setRollbackAsk(null); setBusy(true); setError(null)
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(jobId.current)}/rollback`, 'POST', { target: vmid }, IN_PAGE)
    setBusy(false)
    if (!r.ok || !r.body?.job) { setError(startRefusal(r)); return }
    setJob(r.body.job); setStage('running')
  }

  const failedVmid = view.failedVmid
  const canRollback = !!failedVmid && !!job && job.status === 'paused' && job.steps.some(s => s.target === failedVmid && s.action === 'snapshot' && s.status === 'ok' && !/no snapshot|none/i.test(s.detail ?? ''))

  if (rollbackAsk) {
    return (
      <ConfirmDialog title={`Roll ${rollbackAsk} back?`} onClose={() => setRollbackAsk(null)}>
        <p className="text-sm" style={{ color: 'var(--text)' }}>Roll {rollbackAsk} back to the snapshot taken just before this run? Everything in the guest changed since then is lost.</p>
        <div className="flex flex-wrap gap-2"><Btn kind="danger" onClick={() => void rollBack(rollbackAsk)}>Roll back {rollbackAsk}</Btn><Btn onClick={() => setRollbackAsk(null)}>Not now</Btn></div>
      </ConfirmDialog>
    )
  }

  return (
    <ConfirmDialog title="Update all in this plug-in" onClose={onClose}>
      {stage === 'loading' && <PlanLoading progress={reading} />}
      {error && <Notice tone="crit">{error}</Notice>}
      {plan && stage === 'review' && (
        <div className="space-y-3 text-sm" style={{ color: 'var(--text-soft)' }}>
          {plan.blocked && <Notice tone="crit">{plan.blocked}</Notice>}
          <ol className="list-decimal space-y-2 pl-5" aria-label="Updates, in order">
            {plan.programs.map(p => (
              <li key={`${p.name}:${p.guest}`}>
                <b style={{ color: 'var(--text-bright)' }}>{p.name}</b> in {p.guest}: <span className="font-mono">{p.installed}</span> to <span className="font-mono">{p.latest}</span>
                <details className="mt-1"><summary className="cursor-pointer text-xs" style={{ color: 'var(--text-muted)' }}>What changed{p.notes.some(n => n.breaking) ? ' (breaking changes)' : ''}</summary>
                  <div className="mt-2"><ChangelogList notes={p.notes} notesUrl={p.notesUrl} name={p.name} /></div></details>
              </li>
            ))}
          </ol>
          {(plan.problems ?? []).map(pr => (
            <Notice key={pr.retry} tone="warn">
              <span>{pr.name} in {pr.guest} could not be read: {pr.why}. </span>
              <Btn small onClick={() => void readPlan([pr.retry])}>Retry {pr.name}</Btn>
            </Notice>
          ))}
          {plan.skipped.length > 0 && <Notice tone="warn">Not included: {plan.skipped.map(s => `${s.name} (${s.why})`).join('; ')}</Notice>}
          <p style={{ color: 'var(--text)' }}>{plan.confirm}</p>
        </div>
      )}
      {(stage === 'running' || stage === 'done' || stage === 'failed') && job && (
        <div className="space-y-3 text-sm">
          <Notice tone={stage === 'failed' ? 'crit' : 'info'}>{view.text}</Notice>
          <StepList steps={job.steps} />
          {stage === 'running' && view.stage === 'awaiting' && <Btn kind="primary" disabled={busy} onClick={() => void confirmGo()}>Go ahead</Btn>}
          {stage === 'failed' && (
            <div className="flex flex-wrap gap-2">
              {canRollback && failedVmid && <Btn kind="danger" disabled={busy} onClick={() => setRollbackAsk(failedVmid)}>Roll back {failedVmid} to its snapshot</Btn>}
              {ACTIVE.includes(job.status) && <Btn disabled={busy} onClick={() => void end()}>Leave it as it is (end the job)</Btn>}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {stage === 'review' && plan && <Btn kind="primary" disabled={busy || !plan.canStart} onClick={() => void start()}>Update all ({plan.programs.length})</Btn>}
        {stage === 'failed' && !job && <Btn kind="primary" onClick={() => void readPlan()}>Try again</Btn>}
        <Btn onClick={onClose}>{stage === 'running' ? 'Close (it keeps running)' : stage === 'review' || stage === 'loading' ? 'Cancel' : 'Close'}</Btn>
      </div>
    </ConfirmDialog>
  )
}
