'use client'

// =============================================================================
//  HyperProx — Backups on the Guests views: a status chip, and "Add to backups / Remove from backups"
//
//  The same API and the same safety rules as the Proxmox Backup Server plug-in (lib/pbs/guest-backups): the page asks for a
//  preview of each guest first (the backup server's own guest, stopped guests, bind mounts), shows what it found,
//  confirms once, then changes the jobs one guest at a time through the cluster's API and reads each back. Admin only.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson, atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { BusyNote, GhostButton, Modal, Notice, PrimaryButton } from '@/components/vault/ui'

const API = '/api/plugins/pbs'

export interface BackupInfo {
  server: string; backedUp: boolean; why: string | null; jobs: string[]; template: boolean; isPbsServer?: boolean
  last: { time: number; verify: string; count: number; size: number | null } | null
  lastTask: { ok: boolean; at: number | null; status: string } | null
}
export type BackupMap = Record<string, BackupInfo>

/** Every guest's backup status, keyed `<clusterId>:<vmid>`. Null while unread or when no backup server is connected (viewers see none). */
export function useBackupStatus(enabled = true): { map: BackupMap | null; reload: () => Promise<void> } {
  const { role } = useSession()
  const allowed = enabled && atLeast(role, 'operator')
  const [map, setMap] = useState<BackupMap | null>(null)
  const reload = useCallback(async () => {
    if (!allowed) return
    const r = await apiJson<{ data: { servers: unknown[]; guests: BackupMap } }>(`${API}/backup-status`)
    if (r.ok && r.body!.data.servers.length) setMap(r.body!.data.guests)
  }, [allowed])
  useEffect(() => { void reload(); if (!allowed) return; const t = setInterval(() => { if (!document.hidden) void reload() }, 90_000); return () => clearInterval(t) }, [reload, allowed])
  return { map, reload }
}

const ageWords = (t: number) => { const h = (Date.now() / 1000 - t) / 3600; return h < 1 ? 'under 1 h ago' : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} d ago` }

/** Backed up (with the newest backup's age), or not backed up (with why). */
export function BackupChip({ info }: { info: BackupInfo | undefined }) {
  if (!info || info.template) return null
  const failed = info.lastTask && !info.lastTask.ok
  const stale = info.last ? (Date.now() / 1000 - info.last.time) / 3600 > 26 : false
  const ok = info.backedUp && !failed && !stale
  const text = info.backedUp ? (info.last ? `backed up · ${ageWords(info.last.time)}` : 'in a job · no backup here yet') : 'not backed up'
  const title = info.backedUp ? `Jobs: ${info.jobs.join(', ')}${failed ? `. Last run: ${info.lastTask!.status}` : ''}${info.last?.verify === 'failed' ? '. Its newest backup failed verification.' : ''}` : (info.why ?? 'No job backs it up.')
  const color = ok ? 'var(--good)' : info.backedUp ? 'var(--warn-2)' : 'var(--crit-soft)'
  return <span title={title} className="inline-flex items-center rounded-full border px-2 font-mono text-[10px] whitespace-nowrap" style={{ color, borderColor: color, height: 20 }}>{text}</span>
}

interface View { clusters: Array<{ clusterId: string; cluster: string; jobs: Array<{ id: string; enabled: boolean; schedule: string; storage: string; mode: string; comment: string; byNumber: boolean; vmid: string; targetsThisServer: boolean }>; guests: Array<{ vmid: number; name: string; jobs: Array<{ id: string }> }> }> }
interface Verdict { verdict: { allowed: boolean; refusal?: { code: string; words: string }; warnings: Array<{ code: string; words: string }> }; already: boolean }
export interface GuestRef { type: 'lxc' | 'qemu'; vmid: number; name: string }

type Result = { vmid: number; ok: boolean; text: string }

/** Add the guests to a chosen job, or take one guest out of a job. One confirmation covers the batch; each guest is its own request. */
export function BackupJobDialog({ clusterId, server, guests, mode, onClose, onDone }: { clusterId: string; server: string; guests: GuestRef[]; mode: 'add' | 'remove'; onClose: () => void; onDone: () => void }) {
  const [view, setView] = useState<View | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [job, setJob] = useState('')
  const [verdicts, setVerdicts] = useState<Record<number, Verdict | { error: string }>>({})
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Result[] | null>(null)

  useEffect(() => { void apiJson<{ data: View }>(`${API}/instances/${server}/backups`).then(r => (r.ok ? setView(r.body!.data) : setErr(r.error ?? 'Could not read the backup jobs.'))) }, [server])
  const cluster = view?.clusters.find(c => c.clusterId === clusterId)
  const pick = (cluster?.jobs ?? []).filter(j => j.byNumber)
  const inJobs = mode === 'remove' ? pick.filter(j => guests.some(g => j.vmid.split(',').map(Number).includes(g.vmid))) : pick
  useEffect(() => { if (!job && inJobs.length === 1) setJob(inJobs[0].id) }, [inJobs, job])

  useEffect(() => {
    setVerdicts({}); setAck(false)
    if (mode !== 'add' || !job) return
    let live = true
    void (async () => {
      for (const g of guests) {
        const r = await apiJson<{ data: Verdict }>(`${API}/instances/${server}/backups/jobs/preview-add`, 'POST', { clusterId, job, vmid: g.vmid })
        if (!live) return
        setVerdicts(v => ({ ...v, [g.vmid]: r.ok ? r.body!.data : { error: r.error ?? 'Could not check it.' } }))
      }
    })()
    return () => { live = false }
  }, [job, mode, guests, server, clusterId])

  const rows = guests.map(g => ({ g, v: verdicts[g.vmid] }))
  const loading = mode === 'add' && !!job && rows.some(r => !r.v)
  const refused = (v: Verdict | { error: string } | undefined) => !!v && ('error' in v || !v.verdict.allowed)
  const warned = rows.filter(r => r.v && !('error' in r.v) && r.v.verdict.allowed && !r.v.already && r.v.verdict.warnings.length)
  const todo = mode === 'add' ? rows.filter(r => r.v && !refused(r.v) && !(r.v as Verdict).already) : rows
  const j = pick.find(x => x.id === job)

  const run = async () => {
    setBusy(true)
    const out: Result[] = []
    for (const { g, v } of todo) {
      const acks = v && !('error' in v) ? v.verdict.warnings.map(w => w.code) : []
      const r = await apiJson<{ data: { ok: boolean; words: string } }>(`${API}/instances/${server}/backups/jobs/${mode === 'add' ? 'add' : 'remove'}`, 'POST', { clusterId, job, vmid: g.vmid, acks, deleteIfEmpty: false }, IN_PAGE)
      out.push({ vmid: g.vmid, ok: r.ok && !!r.body?.data.ok, text: r.ok ? r.body!.data.words : (r.error ?? 'It did not work.') })
    }
    setBusy(false); setResults(out); onDone()
  }

  const names = guests.map(g => `${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid}`).join(', ')
  return (
    <Modal title={mode === 'add' ? (guests.length > 1 ? `Add ${guests.length} guests to a backup job` : `Add ${guests[0].name} to a backup job`) : `Remove ${guests[0].name} from a backup job`} onClose={onClose} footer={<>
      <GhostButton type="button" onClick={onClose}>{results ? 'Close' : 'Cancel'}</GhostButton>
      {!results && <PrimaryButton type="button" disabled={busy || loading || !job || !todo.length || (warned.length > 0 && !ack)} onClick={() => void run()}>{busy ? 'Working…' : mode === 'add' ? `Add ${todo.length}` : 'Remove'}</PrimaryButton>}
    </>}>
      <div className="flex flex-col gap-3">
        {!view && !err && <BusyNote>Reading the jobs…</BusyNote>}
        {err && <Notice kind="error">{err}</Notice>}
        {view && !results && (
          <>
            <p className="text-sm" style={{ color: 'var(--text-soft)' }}>{mode === 'add' ? 'The job changes through the cluster\'s own API (never by editing its file) and is read back. Its schedule and other guests stay as they are.' : 'Its existing backups stay until they are pruned.'} Guests: {names}.</p>
            {inJobs.length === 0 ? <Notice kind="warn">{mode === 'add' ? 'No backup job lists guests by number, so none can be added to. Create a job on the Backups page of the backup server.' : 'No job that lists guests by number includes it. A job that backs up all guests is changed in Proxmox (its exclude list).'}</Notice> : (
              <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--text)' }}>
                <span>Job</span>
                <select value={job} onChange={e => setJob(e.target.value)} className="rounded-md border px-2" style={{ height: 36, background: 'var(--ground-deep)', borderColor: 'var(--border-strong)', color: 'var(--text-bright)' }}>
                  <option value="">Choose…</option>
                  {inJobs.map(x => <option key={x.id} value={x.id}>{x.id} · {x.schedule} · {x.mode} · to {x.storage}{x.comment ? ` · ${x.comment}` : ''}{x.enabled ? '' : ' (off)'}</option>)}
                </select>
              </label>
            )}
            {mode === 'add' && j && rows.map(({ g, v }) => (
              <div key={g.vmid} className="text-sm">
                <b style={{ color: 'var(--text-bright)' }}>{g.name}</b> <span className="font-mono text-[11px]" style={{ color: 'var(--text-dimmer)' }}>#{g.vmid}</span>
                {!v && <span style={{ color: 'var(--text-muted)' }}> checking…</span>}
                {v && 'error' in v && <div style={{ color: 'var(--crit-soft)' }}>{v.error}</div>}
                {v && !('error' in v) && v.already && <div style={{ color: 'var(--good)' }}>Already in {j.id}.</div>}
                {v && !('error' in v) && !v.already && !v.verdict.allowed && <div style={{ color: 'var(--crit-soft)' }}>Refused: {v.verdict.refusal?.words}</div>}
                {v && !('error' in v) && !v.already && v.verdict.allowed && v.verdict.warnings.map(w => <div key={w.code} style={{ color: 'var(--warn-2)' }}>Warning: {w.words}</div>)}
                {v && !('error' in v) && !v.already && v.verdict.allowed && !v.verdict.warnings.length && <div style={{ color: 'var(--good)' }}>Safe to add.</div>}
              </div>
            ))}
            {warned.length > 0 && <label className="flex items-start gap-2 rounded-md border p-3 text-sm" style={{ borderColor: 'var(--warn-2)', color: 'var(--text)' }}><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>I have read the warning{warned.length > 1 ? 's' : ''} above and still want to add {warned.length > 1 ? 'these guests' : 'this guest'}.</span></label>}
          </>
        )}
        {results && results.map(r => <Notice key={r.vmid} kind={r.ok ? 'info' : 'error'}>{r.vmid}: {r.text}</Notice>)}
      </div>
    </Modal>
  )
}
