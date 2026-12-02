'use client'

// =============================================================================
//  HyperProx — "Update <app> to <version>": the button and the dialog behind it
//
//  One component for every place an app can be updated (a plug-in's problem card, a guest's app row on the Updates
//  page, the Catalogue's detail drawer). It reads the plan for that one app (GET /api/updates/apps/plan), shows what
//  will happen and whether a snapshot is taken first, and on Confirm starts the Updates page's own job (POST
//  /api/updates/jobs), so the gates are the Updates page's: admin only, confirmed in the page, audited, one job at a
//  time. It then follows the job live (/ws/updates and a poll) and, when the update fails, offers the roll back to the
//  snapshot the job took (POST /api/updates/jobs/:id/rollback, confirmed). Nothing is rolled back unasked.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdatesAppPlan, UpdatesJob } from '@hyperprox/types'
import { apiJson, type ApiResult } from '@/lib/api'
import { apiRead } from '@/lib/updates-read'
import { IN_PAGE } from '@/lib/confirm-bus'
import { wsBase } from '@/lib/ws'
import { IDLE_GIVE_UP_MS, IDLE_POLL_MS, QUEUE_GIVE_UP_MS, QUEUE_POLL_MS, idleWords, isBusy, isIdleOnly, isQueued, queuedWords, rollbackBody, rollbackLabel, planQuery, startBody, startRefusal, updateLabel, isRestored, viewOfJob, type AppUpdateStage, type ReadingProgress } from '@/lib/app-update'
import { ChangelogList } from './ChangelogList'
import { PlanLoading } from './PlanLoading'
import { Badge, Btn, ConfirmDialog, Notice } from './ui'
import { StepList } from './JobPanel'

export interface AppRef { vmid: number; provider: string; /** Needed only when a guest has more than one install of the app. */ appKey?: string }

const LOG_CAP = 400
const ACTIVE = ['planned', 'running', 'paused', 'awaiting-confirm']

export function AppUpdateDialog({ app, onClose, onChanged }: { app: AppRef; onClose: () => void; onChanged?: () => void }) {
  const [stage, setStage] = useState<AppUpdateStage>('loading')
  const [plan, setPlan] = useState<UpdatesAppPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fixes, setFixes] = useState<string[]>([])
  const [job, setJob] = useState<UpdatesJob | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [rollbackAsk, setRollbackAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  // A roll back in progress: the failed step still reads "failed" until the restore finishes.
  const [rolling, setRolling] = useState(false)
  // "Update when idle": the window polls the plan once a minute and starts the update when nobody is using the app.
  const [waitingSince, setWaitingSince] = useState<number | null>(null)
  const [waitedMs, setWaitedMs] = useState(0)
  const [reading, setReading] = useState<ReadingProgress | null>(null)
  // Started while the daily check was reading: queued here, asked again every few seconds until it is accepted.
  const [queuedSince, setQueuedSince] = useState<number | null>(null)
  const [rolledBack, setRolledBack] = useState<string | null>(null)
  const ended = useRef(false)
  const jobId = useRef<string | null>(null)

  const readPlan = useCallback(async (fix: string[]) => {
    setStage('loading'); setError(null); setReading(null)
    // The server reads the app in the background and answers 202 with how far it is; this asks again until it has the plan.
    const r = await apiRead<UpdatesAppPlan>(planQuery({ vmid: app.vmid, provider: app.provider, key: app.appKey, fix }), 'GET', undefined, { onReading: b => setReading(b?.progress ?? null) })
    if (!r.ok || !r.body) { setError(r.status === 404 ? 'HyperProx cannot find that app in its guest any more. Check the Updates page, then try again.' : startRefusal(r)); setStage('error'); return }
    setPlan(r.body); setStage('review')
  }, [app.vmid, app.provider, app.appKey])
  useEffect(() => { void readPlan([]) }, [readPlan])

  const loadJob = useCallback(async (id: string) => {
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(id)}`)
    if (r.ok && r.body?.job) setJob(r.body.job)
  }, [])

  // Live: the job's steps and output come over the admin-only socket; a slow poll is the backstop.
  useEffect(() => {
    if (stage !== 'running') return
    let ws: WebSocket | null = null
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const connect = () => {
      ws = new WebSocket(`${wsBase()}/updates`)
      ws.onmessage = e => {
        try {
          const m = JSON.parse(e.data)
          const p = m?.type === 'updates' ? m.payload : null
          if (!p || p.jobId !== jobId.current && p.job?.id !== jobId.current) return
          if (p.kind === 'log') setLogs(l => [...l, String(p.line)].slice(-LOG_CAP))
          else if (jobId.current) void loadJob(jobId.current)
        } catch { /* not ours */ }
      }
      ws.onclose = () => { if (!stopped) timer = setTimeout(connect, 3000) }
      ws.onerror = () => ws?.close()
    }
    connect()
    const poll = setInterval(() => { if (jobId.current) void loadJob(jobId.current) }, 3000)
    return () => { stopped = true; clearTimeout(timer); clearInterval(poll); ws?.close() }
  }, [stage, loadJob])

  const view = viewOfJob(job, app.vmid, plan?.app.name ?? 'the app')
  // A finished job moves the dialog on; a job waiting for a go-ahead is confirmed by the button below.
  useEffect(() => {
    if (stage !== 'running') return
    if (rolling) {
      if (view.stage === 'failed' && view.rolledBack) setRolling(false)
      else if (job?.status === 'paused' && /^Rolling .* failed/.test(job.pauseReason ?? '')) setRolling(false)
      return
    }
    if (view.stage === 'done') { setStage('done'); onChanged?.() }
    else if (view.stage === 'failed') { setStage('failed'); onChanged?.() }
  }, [stage, rolling, view, job, onChanged])

  // After a roll back the job is left paused ("Press Resume"); there is nothing more for it to do, so it is ended.
  useEffect(() => {
    if (stage === 'failed' && view.stage === 'failed' && view.rolledBack && job?.status === 'paused' && !ended.current) { ended.current = true; void jobAction('cancel') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, view, job])

  const start = async (p: UpdatesAppPlan | null = plan) => {
    if (!p) return
    setWaitingSince(null)
    setBusy(true); setError(null)
    const r: ApiResult<{ job: UpdatesJob }> = await apiJson('/api/updates/jobs', 'POST', startBody(p), IN_PAGE)
    setBusy(false)
    if (isQueued(r)) { setQueuedSince(since => since ?? Date.now()); return }
    setQueuedSince(null)
    if (!r.ok || !r.body?.job) { setError(startRefusal(r)); return }
    jobId.current = r.body.job.id
    setJob(r.body.job); setLogs([]); setStage('running')
  }

  // Queued behind the daily check: ask again every few seconds. It runs by itself the moment the check lets go.
  useEffect(() => {
    if (queuedSince === null || !plan) return
    const t = setInterval(() => {
      if (Date.now() - queuedSince > QUEUE_GIVE_UP_MS) { setQueuedSince(null); setError('The daily check is still running after 15 minutes. Nothing was changed; press the button again when it has finished.'); return }
      void start(plan)
    }, QUEUE_POLL_MS)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedSince, plan])

  // "Roll back to <old version>": the old compose file and the old image, the service recreated and checked. Asks first.
  const [rollbackNow, setRollbackNow] = useState(false)
  const restoreOld = async () => {
    if (!plan) return
    setRollbackNow(false); setBusy(true); setError(null)
    const r = await apiJson<{ message: string }>('/api/updates/apps/rollback', 'POST', rollbackBody(plan.guest.vmid, plan.app.provider, plan.app.key), IN_PAGE)
    setBusy(false)
    if (!r.ok) { setError(startRefusal(r)); return }
    setRolledBack(r.body?.message ?? 'Rolled back.'); onChanged?.()
  }

  // While waiting: read the plan again every minute; start the moment nothing says someone is using the app.
  useEffect(() => {
    if (waitingSince === null) return
    const t = setInterval(async () => {
      const waited = Date.now() - waitingSince
      setWaitedMs(waited)
      if (waited > IDLE_GIVE_UP_MS) { setWaitingSince(null); setError('Gave up waiting after 6 hours. Nothing was changed.'); return }
      const r = await apiRead<UpdatesAppPlan>(planQuery({ vmid: app.vmid, provider: app.provider, key: app.appKey }))
      if (!r.ok || !r.body) return
      setPlan(r.body)
      if (!isBusy(r.body) && r.body.canStart) void start(r.body)
    }, IDLE_POLL_MS)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingSince])

  const jobAction = async (verb: 'confirm' | 'cancel') => {
    if (!jobId.current) return
    setBusy(true)
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(jobId.current)}/${verb}`, 'POST', undefined, verb === 'confirm' ? IN_PAGE : undefined)
    setBusy(false)
    if (!r.ok) setError(startRefusal(r))
    else if (r.body?.job) setJob(r.body.job)
  }

  // The update put everything back as it was: end that job and read the plan again, so the next press is a fresh run.
  const retry = async () => {
    await jobAction('cancel')
    jobId.current = null; ended.current = false; setJob(null); setLogs([])
    await readPlan(fixes)
  }

  const rollBack = async () => {
    if (!jobId.current) return
    setRollbackAsk(false); setBusy(true); setError(null)
    const r = await apiJson<{ job: UpdatesJob }>(`/api/updates/jobs/${encodeURIComponent(jobId.current)}/rollback`, 'POST', { target: String(app.vmid) }, IN_PAGE)
    setBusy(false)
    if (!r.ok || !r.body?.job) { setError(startRefusal(r)); return }
    setJob(r.body.job); setRolling(true); setStage('running')
  }

  const name = plan?.app.name ?? 'the app'
  const title = plan ? updateLabel(plan.app.name, plan.app.latest) : 'Update this app'
  const blockingUnfixed = plan?.issues.filter(i => i.blocking && !(i.fix && fixes.includes(i.fix.id))) ?? []
  const toggleFix = (id: string, on: boolean) => { const next = on ? [...new Set([...fixes, id])] : fixes.filter(f => f !== id); setFixes(next); void readPlan(next) }

  // The roll back asks again, on its own: it puts the whole guest back and drops what changed since.
  if (rollbackAsk && plan) {
    return (
      <ConfirmDialog title={`Roll ${plan.guest.vmid} back?`} onClose={() => setRollbackAsk(false)}>
        <p className="text-sm" style={{ color: 'var(--text)' }}>
          Roll {plan.guest.name} ({plan.guest.vmid}) back to the snapshot taken just before this update? Everything in the guest changed since then is lost, including anything pulled or saved after the update started.
        </p>
        <div className="flex flex-wrap gap-2">
          <Btn kind="danger" onClick={() => void rollBack()}>Roll back {plan.guest.vmid}</Btn>
          <Btn onClick={() => setRollbackAsk(false)}>Not now</Btn>
        </div>
      </ConfirmDialog>
    )
  }

  if (rollbackNow && plan) {
    return (
      <ConfirmDialog title={`Roll back ${plan.app.name}?`} onClose={() => setRollbackNow(false)}>
        <p className="text-sm" style={{ color: 'var(--text)' }}>
          Put {plan.app.name} in {plan.guest.name} ({plan.guest.vmid}) back on {plan.previous?.version ?? 'the version it had'}, the one it ran before HyperProx&apos;s last update? Its service is recreated from the old image and the old settings file, then checked. Nothing else in the guest changes.
        </p>
        <div className="flex flex-wrap gap-2">
          <Btn kind="danger" disabled={busy} onClick={() => void restoreOld()}>{rollbackLabel(plan.app.name, plan.previous?.version)}</Btn>
          <Btn onClick={() => setRollbackNow(false)}>Not now</Btn>
        </div>
      </ConfirmDialog>
    )
  }

  const closing = stage === 'running' ? 'Close (it keeps running)' : stage === 'review' || stage === 'loading' ? 'Cancel' : 'Close'
  return (
    <ConfirmDialog title={title} onClose={onClose}>
      {stage === 'loading' && <PlanLoading progress={reading} />}
      {stage === 'error' && <Notice tone="crit">{error}</Notice>}

      {plan && stage === 'review' && (
        <div className="space-y-3 text-sm" style={{ color: 'var(--text-soft)' }}>
          <p>
            <b style={{ color: 'var(--text-bright)' }}>{name}</b> in {plan.guest.name} <span className="font-mono text-xs">({plan.guest.type === 'lxc' ? 'ct' : 'vm'} {plan.guest.vmid})</span>:{' '}
            <span className="font-mono">{plan.app.installed}</span> to <span className="font-mono">{plan.app.latest ?? '?'}</span>
            {plan.app.isSecurity && <> <Badge tone="crit">security update</Badge></>}
          </p>
          <Notice tone={plan.snapshot.taken ? 'info' : 'warn'}>{plan.snapshot.words}</Notice>
          {plan.blocked && <Notice tone="crit">{plan.blocked}</Notice>}
          <ol className="list-decimal space-y-1 pl-5" aria-label="What will happen">{plan.steps.map((s, i) => <li key={i}>{s.words}</li>)}</ol>
          {plan.issues.map((i, n) => (
            <div key={n} className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-start gap-2"><Badge tone={i.blocking ? 'warn' : 'muted'}>{i.blocking ? 'blocks the update' : 'note'}</Badge><span style={{ color: 'var(--text)' }}>{i.message}</span></div>
              {i.fix && (
                <div className="space-y-2">
                  <p>{i.fix.description}. In <span className="font-mono">{i.fix.file}</span>:</p>
                  <pre className="overflow-auto rounded-md px-3 py-2 font-mono text-xs" style={{ background: 'var(--surface)', color: 'var(--text)' }}>{i.fix.change}</pre>
                  <label className="inline-flex items-center gap-2"><input type="checkbox" checked={fixes.includes(i.fix.id)} onChange={e => toggleFix(i.fix!.id, e.target.checked)} className="h-4 w-4" style={{ accentColor: 'var(--accent)' }} /> Make exactly this change first</label>
                </div>
              )}
            </div>
          ))}
          <ChangelogList notes={plan.notes} notesUrl={plan.notesUrl} name={plan.app.name} />
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}><span style={{ color: 'var(--text-soft)' }}>If it goes wrong:</span> {plan.rollbackWords ?? plan.rollback}</p>
          {plan.rollbackWords && <details className="text-xs" style={{ color: 'var(--text-muted)' }}><summary style={{ cursor: 'pointer' }}>Technical details</summary><p className="mt-1">{plan.rollback}</p></details>}
          {queuedSince !== null && <Notice tone="info">{queuedWords}</Notice>}
          {rolledBack && <Notice tone="info">{rolledBack}</Notice>}
          {waitingSince !== null && <Notice tone="info">{idleWords(waitedMs)}</Notice>}
          <p style={{ color: 'var(--text)' }}>{plan.confirm}</p>
          {error && <Notice tone="crit">{error}</Notice>}
        </div>
      )}

      {(stage === 'running' || stage === 'done' || stage === 'failed') && (
        <div className="space-y-3 text-sm">
          {stage === 'running' && <Notice tone="info">{rolling ? `Rolling ${plan?.guest.vmid ?? ''} back to the snapshot…` : view.text}</Notice>}
          {stage === 'done' && <Notice tone="info">{view.text}</Notice>}
          {stage === 'failed' && <Notice tone="crit">{view.text}</Notice>}
          {job && <StepList steps={job.steps.filter(s => s.target === String(app.vmid))} />}
          {logs.length > 0 && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md px-3 py-2 font-mono text-xs" style={{ background: 'var(--ground-inset)', color: 'var(--text)' }} aria-label="Live output">{logs.join('\n')}</pre>}
          {stage === 'running' && view.stage === 'awaiting' && <Btn kind="primary" disabled={busy} onClick={() => void jobAction('confirm')}>Go ahead</Btn>}
          {error && <Notice tone="crit">{error}</Notice>}
          {stage === 'failed' && view.stage === 'failed' && !view.rolledBack && (
            <div className="space-y-2">
              {isRestored(view.text)
                ? null
                : view.canRollback
                ? <p style={{ color: 'var(--text-soft)' }}>Nothing was rolled back. The snapshot taken before the update is kept; you can put the guest back to it.</p>
                : <>
                  <p style={{ color: 'var(--text-soft)' }}>{plan?.previous ? `The earlier version (${plan.previous.version}) is still kept.` : 'No snapshot can be restored automatically.'}</p>
                  {plan?.rollback && <details className="text-xs" style={{ color: 'var(--text-muted)' }}><summary style={{ cursor: 'pointer' }}>Technical details</summary><p className="mt-1">{plan.rollback}</p></details>}
                </>}
              <div className="flex flex-wrap gap-2">
                {isRestored(view.text) && <Btn kind="primary" disabled={busy} onClick={() => void retry()}>Retry</Btn>}
                {plan?.previous && !isRestored(view.text) && <Btn kind="danger" disabled={busy} onClick={() => setRollbackNow(true)}>{rollbackLabel(plan.app.name, plan.previous.version)}</Btn>}
                {view.canRollback && <Btn kind="danger" disabled={busy} onClick={() => setRollbackAsk(true)}>Roll back to the snapshot</Btn>}
                {job && ACTIVE.includes(job.status) && <Btn disabled={busy} onClick={() => void jobAction('cancel')}>Leave it as it is (end the job)</Btn>}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {stage === 'review' && plan?.previous && queuedSince === null && !rolledBack && <Btn kind="danger" disabled={busy} onClick={() => setRollbackNow(true)}>{rollbackLabel(plan.app.name, plan.previous.version)}</Btn>}
        {stage === 'review' && plan && waitingSince === null && queuedSince === null && !isIdleOnly(plan) && <Btn kind="primary" disabled={busy || !plan.canStart || blockingUnfixed.length > 0} onClick={() => void start()}>{isBusy(plan) ? `${updateLabel(plan.app.name, plan.app.latest)} anyway` : updateLabel(plan.app.name, plan.app.latest)}</Btn>}
        {stage === 'review' && plan && waitingSince === null && isBusy(plan) && <Btn disabled={busy || !plan.canStart || blockingUnfixed.length > 0} onClick={() => { setWaitedMs(0); setWaitingSince(Date.now()) }}>Update when idle</Btn>}
        {stage === 'error' && <Btn kind="primary" onClick={() => void readPlan(fixes)}>Try again</Btn>}
        {stage === 'review' && waitingSince !== null && <Btn onClick={() => setWaitingSince(null)}>Stop waiting</Btn>}
        {stage === 'review' && queuedSince !== null && <Btn onClick={() => setQueuedSince(null)}>Stop waiting</Btn>}
        <Btn onClick={onClose}>{closing}</Btn>
      </div>
    </ConfirmDialog>
  )
}

/** A button that opens the dialog. `onChanged`: called when a job finishes, so the page behind can read again. */
export function AppUpdateButton({ app, label, small, kind = 'ghost', onChanged, ariaLabel, disabled }: {
  app: AppRef; label: string; small?: boolean; disabled?: boolean; kind?: 'primary' | 'ghost' | 'danger'; onChanged?: () => void; ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Btn small={small} kind={kind} disabled={disabled} onClick={() => setOpen(true)} aria-label={ariaLabel ?? label}>{label}</Btn>
      {open && <AppUpdateDialog app={app} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  )
}
