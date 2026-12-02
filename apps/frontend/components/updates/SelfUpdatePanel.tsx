'use client'

// =============================================================================
//  HyperProx — Updates: the HyperProx application (the card at the top of the page)
//
//  The version this install runs, whether a newer one is out on its channel,
//  and the update: a preview of every step, your confirmation, then the
//  steps and log as the updater runs them. The updater restarts HyperProx, so
//  the progress comes from its state file: when the API is back, the next
//  poll carries on from where the updater is.
//
//  What's new is the plain-English CHANGELOG.md entries of the offered version
//  (the API reads them from that version, lib/self-update/changelog.ts). Commit
//  messages are never shown here; with no notes the page says so and gives the
//  number of changes.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson, type ApiResult } from '@/lib/api'
import { Badge, Btn, ConfirmDialog, Notice, Panel, fmtTime } from './ui'

type Channel = 'stable' | 'beta' | 'alpha'
const CHANNEL_NAME: Record<Channel, string> = { stable: 'Stable', beta: 'Beta', alpha: 'Developer: track main' }
type NoteKind = 'before' | 'new' | 'improved' | 'fixed' | 'other'
interface NoteEntry { id: string; date: string; version: string | null; title: string; sections: Array<{ kind: NoteKind; heading: string; items: string[] }> }
interface Notes { entries: NoteEntry[]; read: boolean; fromDay: string | null }
interface WhatsNew { job: string; label: string; finishedAt: string | null; entries: NoteEntry[] }
interface Available {
  channel: Channel; sha: string; ref: string; label: string; version: string | null; date: string | null
  url: string | null; totalCommits: number
  /** Newest first, plain subjects (the server keeps up to 50). */
  commits?: Array<{ sha: string; text: string }>
  /** Absent on a check saved by an older HyperProx. */
  changelog?: Notes
  flags: { breaking: string[]; migrations: string[]; keyholder: boolean; unknownBase: boolean; filesUnknown: boolean }
  signature: { annotated: boolean; signed: boolean | null; verifiedByHost: boolean | null } | null
}
interface Check { checkedAt: string; source: string | null; available: Available | null; note: string; error: string | null }
interface Settings { channel: Channel; checkEveryHours: number; notify: boolean; requireSigned: boolean; includePrereleases: boolean; autoInstall: boolean; window: { days: number[]; start: string; end: string } }
interface Step { id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; detail?: string }
interface Job {
  id: string; kind?: 'update' | 'rollback'; status: 'running' | 'succeeded' | 'failed' | 'rolled-back' | 'rollback-failed' | 'interrupted'; by: string
  from: { sha: string; version: string }; target: { sha: string; label: string }; steps: Step[]; log: string[]
  startedAt: string; finishedAt?: string; summary?: string; backupFile?: string; migrationsApplied: boolean; dbRestored: boolean
}
interface Status {
  installed: { version: string; sha: string; describe: string; branch: string | null; git: boolean }
  running: { version: string; commit: string }
  settings: Settings; locks: { requireSigned?: string }; autoInstallBlocked: string | null; check: Check | null; job: Job | null
  whatsNew?: WhatsNew | null
  upstream: { repoUrl: string; mirrorUrl: string | null; trustedKeys: boolean }
}
interface Refusal { code: string; text: string; detail?: string[] }
interface Preview { target: Available | null; refusals: Refusal[]; warnings: string[]; steps: string[]; disk: { freeMiB: number | null; needMiB: number } }
interface KeptRelease { id: string; sha: string | null; version: string | null; describe: string | null; builtAt: string; whole: boolean; live: boolean; previous: boolean }
interface RollbackPreview {
  current: KeptRelease | null; target: (KeptRelease & { label: string }) | null; releases: KeptRelease[]
  refusals: Refusal[]; warnings: string[]; steps: string[]
}

/** "v0.9.0-beta" from a kept build: its tag when it has one, else its version. */
const releaseName = (r: KeptRelease | null) => !r ? 'unknown' : r.describe && /^v\d/.test(r.describe) ? r.describe : r.version ? `v${r.version}` : r.id

/** Only an https page is linked; anything else upstream sends stays plain text. */
const safeHref = (u: string | null) => { try { return u && new URL(u).protocol === 'https:' ? u : null } catch { return null } }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const STEP_MARK: Record<Step['status'], string> = { pending: '○', running: '◐', done: '✓', failed: '✗', skipped: '–' }
const STEP_TONE: Record<Step['status'], string> = { pending: 'var(--text-muted)', running: 'var(--accent)', done: 'var(--good)', failed: 'var(--crit)', skipped: 'var(--text-dimmer)' }
const JOB_TONE: Record<Job['status'], 'accent' | 'good' | 'warn' | 'crit'> = { running: 'accent', succeeded: 'good', failed: 'crit', 'rolled-back': 'warn', 'rollback-failed': 'crit', interrupted: 'crit' }
const ROLLBACK_WORD: Record<Job['status'], string> = { running: 'Rolling back', succeeded: 'Rolled back', failed: 'Not rolled back', 'rolled-back': 'Rollback undone', 'rollback-failed': 'Rollback failed', interrupted: 'Interrupted' }
const JOB_WORD: Record<Job['status'], string> = { running: 'Updating', succeeded: 'Updated', failed: 'Not updated', 'rolled-back': 'Rolled back', 'rollback-failed': 'Rollback failed', interrupted: 'Interrupted' }

export function SelfUpdatePanel() {
  const [st, setSt] = useState<Status | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [job, setJob] = useState<Job | null>(null)
  const [away, setAway] = useState(false)          // the API is restarting under a running update
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'warn' | 'crit' | 'info'; text: string } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [editing, setEditing] = useState<Settings | null>(null)
  const [rollback, setRollback] = useState<RollbackPreview | null>(null)
  const logRef = useRef<HTMLPreElement>(null)

  const load = useCallback(async () => {
    const r = await apiJson<Status>('/api/self-update/status')
    if (r.ok && r.body) { setSt(r.body); setJob(r.body.job); setErr(null) }
    else setErr(r.status === 403 ? 'Updating HyperProx is limited to admins.' : r.error ?? 'Could not read the HyperProx version.')
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (typeof window !== 'undefined' && window.location.hash === '#hyperprox') document.getElementById('hyperprox')?.scrollIntoView() }, [st === null])

  // While a run is going: poll its state file through the API. A failed poll is the restart, not an error.
  const running = job?.status === 'running'
  useEffect(() => {
    if (!running) return
    let alive = true
    const t = setInterval(async () => {
      const r = await apiJson<{ job: Job | null }>('/api/self-update/job')
      if (!alive) return
      if (r.ok && r.body?.job) {
        setAway(false); setJob(r.body.job)
        if (r.body.job.status !== 'running') load()
      } else setAway(true)
    }, 2000)
    return () => { alive = false; clearInterval(t) }
  }, [running, load])
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }) }, [job?.log.length])

  const askedAgain = (r: ApiResult, retry: () => void) => {
    return false
  }

  const checkNow = async () => {
    setBusy(true); setNotice(null)
    const r = await apiJson<{ check: Check }>('/api/self-update/check', 'POST')
    setBusy(false)
    if (!r.ok) setNotice({ tone: 'warn', text: r.error ?? 'Could not check.' })
    load()
  }
  const openPreview = async () => {
    setBusy(true); setNotice(null)
    const r = await apiJson<Preview>('/api/self-update/preview')
    setBusy(false)
    if (r.ok && r.body) { setPreview(r.body) } else setNotice({ tone: 'crit', text: r.error ?? 'Could not build the preview.' })
  }
  const install = async () => {
    const sha = preview?.target?.sha
    if (!sha) return
    setBusy(true)
    const r = await apiJson<{ job: Job }>('/api/self-update/install', 'POST', { sha }, IN_PAGE)
    setBusy(false)
    if (askedAgain(r, install)) return
    if (r.ok && r.body?.job) { setPreview(null); setJob(r.body.job); return }
    const refusals: Refusal[] = (r.body as any)?.refusals ?? []
    setNotice({ tone: 'crit', text: refusals.length ? refusals.map(x => x.text).join(' ') : r.error ?? 'The update was not started.' })
    setPreview(null)
  }
  const openRollback = async () => {
    setBusy(true); setNotice(null)
    const r = await apiJson<RollbackPreview>('/api/self-update/rollback/preview')
    setBusy(false)
    if (r.ok && r.body) setRollback(r.body); else setNotice({ tone: 'crit', text: r.error ?? 'Could not read the kept versions.' })
  }
  const doRollback = async () => {
    const release = rollback?.target?.id
    if (!release) return
    setBusy(true)
    const r = await apiJson<{ job: Job }>('/api/self-update/rollback', 'POST', { release }, IN_PAGE)
    setBusy(false)
    if (r.ok && r.body?.job) { setRollback(null); setJob(r.body.job); return }
    const refusals: Refusal[] = (r.body as any)?.refusals ?? []
    setNotice({ tone: 'crit', text: refusals.length ? refusals.map(x => x.text).join(' ') : r.error ?? 'The rollback was not started.' })
    setRollback(null)
  }
  const saveSettings = async () => {
    if (!editing) return
    setBusy(true)
    const r = await apiJson<{ settings: Settings }>('/api/self-update/settings', 'PUT', editing)
    setBusy(false)
    if (askedAgain(r, saveSettings)) return
    if (r.ok) { setEditing(null); setNotice({ tone: 'info', text: 'Self-update settings saved.' }); load() }
    else setNotice({ tone: 'crit', text: r.error ?? 'Could not save.' })
  }

  const av = st?.check?.available ?? null
  const inst = st?.installed
  return (
    <div id="hyperprox">
      <Panel title="HyperProx" right={st && !editing && (
        <div className="flex flex-wrap gap-2">
          <Btn small onClick={() => void checkNow()} disabled={busy || running}>Check for a HyperProx update</Btn>
          <Btn small onClick={() => void openRollback()} disabled={busy || running} title="Switch back to the build kept from before the last update. Nothing is rebuilt and the database is not changed.">Roll back to previous version</Btn>
          <Btn small onClick={() => setEditing(structuredClone(st.settings))} disabled={running}>Settings</Btn>
        </div>
      )}>
        {err ? <Notice tone="warn">{err}</Notice> : !st ? <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Reading the version…</p> : (
          <div className="space-y-3">
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              This is HyperProx the application. The container it runs in is a guest like any other: its operating-system packages are updated with the guests below.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span><span style={{ color: 'var(--text-muted)' }}>Installed </span><b className="font-mono">v{inst!.version}</b></span>
              <span className="font-mono" style={{ color: 'var(--text-muted)' }} title={inst!.describe}>({inst!.sha.slice(0, 7)})</span>
              <span><span style={{ color: 'var(--text-muted)' }}>Latest </span><b className="font-mono">{av ? av.label : st.check && !st.check.error ? `v${inst!.version}` : '—'}</b>{!av && st.check && !st.check.error && <span style={{ color: 'var(--text-muted)' }}> (up to date)</span>}</span>
              <Badge tone={st.settings.channel === 'stable' ? 'good' : st.settings.channel === 'beta' ? 'accent' : 'violet'}>{CHANNEL_NAME[st.settings.channel]}{st.settings.channel === 'alpha' ? '' : ' channel'}</Badge>
              {st.settings.autoInstall && <Badge tone="accent" title={`${st.settings.window.days.map(d => DAYS[d]).join(' ')} ${st.settings.window.start}–${st.settings.window.end}`}>auto-install</Badge>}
              {st.settings.requireSigned && <Badge tone="accent">signed releases only</Badge>}
            </div>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              From <span className="font-mono">{st.upstream.repoUrl}</span>{st.upstream.mirrorUrl && <> (mirror <span className="font-mono">{st.upstream.mirrorUrl}</span>)</>}.
              {st.check ? <> Last checked {fmtTime(st.check.checkedAt)}{st.check.source ? ` at ${st.check.source}` : ''}. </> : ' Not checked yet. '}
              {!av && st.check?.note}
            </p>
            {st.check?.error && <Notice tone="warn">{st.check.error}</Notice>}
            {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

            {job && (job.status === 'running' || job.finishedAt) && <JobView job={job} away={away} logRef={logRef} />}

            {st.whatsNew && !running && <WhatsNewNow wn={st.whatsNew} />}
            {av && !running && <Offer av={av} onPreview={() => void openPreview()} busy={busy} />}
            {editing && <SettingsForm s={editing} locks={st.locks ?? {}} autoBlocked={st.autoInstallBlocked} onChange={setEditing} onSave={() => void saveSettings()} onCancel={() => setEditing(null)} busy={busy} />}
          </div>
        )}
      </Panel>

      {rollback && (
        <ConfirmDialog title={rollback.target ? `Roll HyperProx back to ${rollback.target.label}?` : 'Roll back HyperProx'} onClose={() => setRollback(null)}>
          {rollback.target && <p className="text-sm" style={{ color: 'var(--text-soft)' }}>From {releaseName(rollback.current)} to <b>{rollback.target.label}</b>, the build kept from before the last update (built {fmtTime(rollback.target.builtAt)}).</p>}
          <ol className="list-decimal space-y-1.5 pl-5 text-sm" style={{ color: 'var(--text-soft)' }}>
            {rollback.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {rollback.warnings.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
          {rollback.refusals.map(r => (
            <Notice key={r.code} tone="crit">
              {r.text}
              {r.detail && <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs">{r.detail.join('\n')}</pre>}
            </Notice>
          ))}
          <div className="flex justify-end gap-2">
            <Btn kind="primary" onClick={() => void doRollback()} disabled={busy || rollback.refusals.length > 0 || !rollback.target}>Roll back to {rollback.target?.label ?? ''}</Btn>
            <Btn onClick={() => setRollback(null)}>Cancel</Btn>
          </div>
        </ConfirmDialog>
      )}

      {preview && (
        <ConfirmDialog title={preview.target ? `Update HyperProx to ${preview.target.label}?` : 'Update HyperProx'} onClose={() => setPreview(null)}>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm" style={{ color: 'var(--text-soft)' }}>
            {preview.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {preview.target && <BeforeYouUpdate entries={preview.target.changelog?.entries ?? []} />}
          {preview.warnings.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
          {preview.refusals.map(r => (
            <Notice key={r.code} tone="crit">
              {r.text}
              {r.detail && <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs">{r.detail.join('\n')}</pre>}
            </Notice>
          ))}
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Only the HyperProx application is updated; its container's packages, this machine and the cluster are not touched. It is built on the side, switched in with one restart and checked, and put back by itself if it does not come up.</p>
          <div className="flex justify-end gap-2">
            <Btn kind="primary" onClick={() => void install()} disabled={busy || preview.refusals.length > 0 || !preview.target}>Install {preview.target?.label ?? ''}</Btn>
            <Btn onClick={() => setPreview(null)}>Cancel</Btn>
          </div>
        </ConfirmDialog>
      )}
    </div>
  )
}

function Offer({ av, onPreview, busy }: { av: Available; onPreview: () => void; busy: boolean }) {
  const entries = av.changelog?.entries ?? []
  return (
    <div className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--border-soft)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <b>{av.label}</b>
        {av.date && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{fmtTime(av.date)}</span>}
        {av.flags.breaking.length > 0 && <Badge tone="crit">read before you update</Badge>}
        {av.flags.migrations.length > 0 && <Badge tone="warn" title={av.flags.migrations.join('\n')}>{av.flags.migrations.length} database migration{av.flags.migrations.length === 1 ? '' : 's'}</Badge>}
        {av.flags.keyholder && <Badge tone="warn">locks once: sign in again</Badge>}
        {av.signature?.signed && <Badge tone="good">signed tag</Badge>}
        {safeHref(av.url) && <a href={safeHref(av.url)!} target="_blank" rel="noreferrer noopener" className="text-xs underline" style={{ color: 'var(--accent)' }}>release page</a>}
        <span className="ml-auto"><Btn kind="primary" small onClick={onPreview} disabled={busy}>Update HyperProx</Btn></span>
      </div>
      <h4 className="text-sm font-semibold">What's new in this update</h4>
      {entries.length > 0 ? <NotesView entries={entries} /> : (av.commits?.length ?? 0) > 0 ? (
        <>
          <ul className="text-sm" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
            {av.commits!.slice(0, 10).map(c => <li key={c.sha}>{c.text}</li>)}
          </ul>
          {av.totalCommits > Math.min(10, av.commits!.length) && <p className="text-xs" style={{ color: 'var(--text-muted)' }}>+{av.totalCommits - Math.min(10, av.commits!.length)} more</p>}
        </>
      ) : (
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          No notes for this update yet. It brings {av.totalCommits} change{av.totalCommits === 1 ? '' : 's'}{av.changelog && !av.changelog.read ? ' (the notes could not be read just now; Check for a HyperProx update tries again)' : ''}.
        </p>
      )}
    </div>
  )
}

const KIND_TITLE: Record<Exclude<NoteKind, 'before'>, string> = { new: 'New', improved: 'Improved', fixed: 'Fixed', other: 'Also' }

/** "Before you update" from every entry, highlighted. Nothing when there is none. */
function BeforeYouUpdate({ entries }: { entries: NoteEntry[] }) {
  const items = entries.flatMap(e => e.sections.filter(x => x.kind === 'before').flatMap(x => x.items))
  if (!items.length) return null
  return (
    <Notice tone="warn">
      <b>Before you update</b>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </Notice>
  )
}

/** The plain-English notes: "Before you update" first, then New, Improved and Fixed across the entries. */
function NotesView({ entries }: { entries: NoteEntry[] }) {
  const groups = (['new', 'improved', 'fixed', 'other'] as const)
    .map(k => ({ k, items: entries.flatMap(e => e.sections.filter(x => x.kind === k).flatMap(x => x.items)) }))
    .filter(g => g.items.length)
  return (
    <div className="space-y-2 text-sm">
      <BeforeYouUpdate entries={entries} />
      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
        {entries.map(e => `${e.title || 'Changes'} (${e.date})`).join(' · ')}
      </p>
      <div className="max-h-96 space-y-2 overflow-auto pr-1">
        {groups.map(g => (
          <div key={g.k}>
            <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--accent)' }}>{KIND_TITLE[g.k]}</div>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-5" style={{ color: 'var(--text-soft)' }}>{g.items.map((t, i) => <li key={i}>{t}</li>)}</ul>
          </div>
        ))}
      </div>
    </div>
  )
}

const DISMISS_KEY = 'hyperprox.whatsNew.dismissed'

/** After an update: what's new in the version now running, once, until dismissed (remembered per browser). */
function WhatsNewNow({ wn }: { wn: WhatsNew }) {
  const [hidden, setHidden] = useState(true)
  useEffect(() => { try { setHidden(localStorage.getItem(DISMISS_KEY) === wn.job) } catch { setHidden(false) } }, [wn.job])
  if (hidden) return null
  const dismiss = () => { try { localStorage.setItem(DISMISS_KEY, wn.job) } catch { /* shown again next time */ } setHidden(true) }
  return (
    <div className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--accent)' }} role="region" aria-label="What's new in the version you're running">
      <div className="flex flex-wrap items-center gap-2">
        <b>What's new in the version you're running</b>
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{wn.label}</span>
        <span className="ml-auto"><Btn small onClick={dismiss}>Dismiss</Btn></span>
      </div>
      <NotesView entries={wn.entries} />
    </div>
  )
}

function JobView({ job, away, logRef }: { job: Job; away: boolean; logRef: React.RefObject<HTMLPreElement | null> }) {
  return (
    <div className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--border-soft)' }} aria-live="polite">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={JOB_TONE[job.status]}>{job.kind === 'rollback' ? ROLLBACK_WORD[job.status] : JOB_WORD[job.status]}</Badge>
        <span>{job.from.version} ({job.from.sha.slice(0, 7)}) → {job.target.label} ({job.target.sha.slice(0, 7)})</span>
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>started {fmtTime(job.startedAt)} by {job.by}</span>
      </div>
      {away && job.status === 'running' && <Notice tone="info">HyperProx is restarting. The update carries on by itself; this page picks up its progress when HyperProx answers again.</Notice>}
      {job.summary && <Notice tone={job.status === 'succeeded' ? 'info' : job.status === 'rolled-back' ? 'warn' : 'crit'}>{job.summary}</Notice>}
      {job.dbRestored && <Notice tone="warn">The database was restored from {job.backupFile ?? 'the backup taken before the update'}: changes made in HyperProx while the update ran are gone.</Notice>}
      <ol className="space-y-1 text-sm">
        {job.steps.filter(s => s.id !== 'rollback' || s.status !== 'skipped' || job.status !== 'succeeded').map(s => (
          <li key={s.id} className="flex gap-2">
            <span className="font-mono" style={{ color: STEP_TONE[s.status], width: 14 }} aria-label={s.status}>{STEP_MARK[s.status]}</span>
            <span style={{ color: s.status === 'pending' || s.status === 'skipped' ? 'var(--text-muted)' : 'var(--text)' }}>
              {s.label}{s.detail && <span className="text-xs" style={{ color: 'var(--text-muted)' }}> — {s.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
      <pre ref={logRef} className="max-h-72 overflow-auto rounded p-2 font-mono text-xs" style={{ background: 'var(--surface-sunken, rgba(0,0,0,.25))', color: 'var(--text-soft)' }}>
        {job.log.slice(-200).join('\n') || 'Waiting for the updater…'}
      </pre>
      {job.status === 'succeeded' && <Btn kind="primary" small onClick={() => window.location.reload()}>{job.kind === 'rollback' ? 'Reload to use the older version' : 'Reload to use the new version'}</Btn>}
    </div>
  )
}

function SettingsForm({ s, locks, autoBlocked, onChange, onSave, onCancel, busy }: { s: Settings; locks: { requireSigned?: string }; autoBlocked: string | null; onChange: (s: Settings) => void; onSave: () => void; onCancel: () => void; busy: boolean }) {
  const set = (p: Partial<Settings>) => onChange({ ...s, ...p })
  const input = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px', color: 'var(--text)' }
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm" style={{ borderColor: 'var(--border-soft)' }}>
      <label className="flex flex-wrap items-center gap-2">Channel
        <select value={s.channel} className="w-full min-w-0" style={{ ...input, maxWidth: '100%' }} onChange={e => set({ channel: e.target.value as Channel, autoInstall: e.target.value === 'alpha' ? false : s.autoInstall })}>
          <option value="stable">Stable: full releases only</option>
          <option value="beta">Beta: releases including pre-releases</option>
          <option value="alpha">Developer: track main (every commit, unreleased)</option>
        </select>
      </label>
      {s.channel === 'alpha' && <p className="pl-1 text-xs" style={{ color: 'var(--text-muted)' }}>Developer only. Installs whatever is newest on main, which is not a release and is not signed. Never installed automatically.</p>}
      <label className="flex flex-wrap items-center gap-2">Check every
        <input type="number" min={1} max={168} value={s.checkEveryHours} style={{ ...input, width: 70 }} onChange={e => set({ checkEveryHours: Math.max(1, Math.min(168, Number(e.target.value) || 6)) })} /> hours
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.notify} onChange={e => set({ notify: e.target.checked })} /> Send a notification when an update is available</label>
      <label className="flex items-center gap-2" title={locks.requireSigned}>
        <input type="checkbox" checked={s.requireSigned} disabled={!!locks.requireSigned} onChange={e => set({ requireSigned: e.target.checked })} />
        Require signed releases (refuse a release whose tag is unsigned or does not verify){locks.requireSigned && ' — always on here'}
      </label>
      {locks.requireSigned && <p className="pl-6 text-xs" style={{ color: 'var(--text-muted)' }}>{locks.requireSigned}</p>}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={s.autoInstall} disabled={s.channel === 'alpha' || (!!autoBlocked && !s.autoInstall)} onChange={e => set({ autoInstall: e.target.checked })} />
        Install new {s.channel === 'beta' ? 'beta' : 'stable'} releases automatically, inside the maintenance window (off unless you turn it on){s.channel === 'alpha' && ' (not on the developer channel)'}
      </label>
      {autoBlocked && <p className="pl-6 text-xs" style={{ color: 'var(--text-muted)' }}>Not available: {autoBlocked}</p>}
      {s.autoInstall && (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          {DAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={s.window.days.includes(i)}
              onChange={e => set({ window: { ...s.window, days: e.target.checked ? [...s.window.days, i].sort() : s.window.days.filter(x => x !== i) } })} />{d}</label>
          ))}
          <input type="time" value={s.window.start} style={input} onChange={e => set({ window: { ...s.window, start: e.target.value } })} aria-label="Window starts" />
          to
          <input type="time" value={s.window.end} style={input} onChange={e => set({ window: { ...s.window, end: e.target.value } })} aria-label="Window ends" />
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>server time</span>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Btn kind="primary" small onClick={onSave} disabled={busy}>Save</Btn>
        <Btn small onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  )
}
