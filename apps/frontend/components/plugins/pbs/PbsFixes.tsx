'use client'

// =============================================================================
//  HyperProx — Proxmox Backup Server: the fix buttons for what the page shows
//
//  Each button asks first (the shared confirmation, naming what happens), goes through the routes that already carry
//  the role check and the audit trail, and follows the work to its end. Nothing here deletes anything.
//    Back up now        a guest whose newest backup is stale, or that has none: the cluster's own backup call
//    Add to backup job  a guest no job backs up: names the job, then reads it back
//    Open task log      a failed job or task: the same task on the server's own page
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { IN_PAGE, askConfirm } from '@/lib/confirm-bus'
import { apiJson } from '@/lib/api'
import { backupTarget, type Coverage } from './fixes-logic'
import { styles } from '@/components/visual/kit'
import { GhostButton, INPUT, LABEL, Notice } from '@/components/vault/ui'

const API = '/api/plugins/pbs'

export { backupTarget, taskLogUrl } from './fixes-logic'
export type { Coverage } from './fixes-logic'

export interface CoverageState { data: { ok: boolean; clusters?: Coverage[]; error?: string } | null; busy: boolean; at: Date | null; check: () => Promise<void> }

/** The cross-check, read when the server opens (it is read-only) and again on request. */
export function useCoverage(serverId: string): CoverageState {
  const [data, setData] = useState<CoverageState['data']>(null)
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState<Date | null>(null)
  const check = useCallback(async () => {
    setBusy(true)
    const r = await apiJson<{ data: { ok: boolean; clusters?: Coverage[]; error?: string } }>(`${API}/instances/${serverId}/coverage`)
    setBusy(false); setAt(new Date())
    setData(prev => r.ok ? r.body!.data : prev?.ok ? prev : { ok: false, error: r.error ?? 'The cross-check could not be made.' })
  }, [serverId])
  useEffect(() => { void check() }, [check])
  return { data, busy, at, check }
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/** "Back up now": confirmed, started through the cluster, followed until Proxmox says it finished. */
export function BackupNowButton({ cov, type, vmid, store, ns, label, onDone }: { cov: Coverage[] | undefined; type: string; vmid: number | string; store?: string; ns?: string; label?: string; onDone?: () => void }) {
  const t = backupTarget(cov, type, vmid, store, ns)
  const [state, setState] = useState<{ text: string; ok?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  if (!t) return null
  const kind = type === 'ct' || type === 'lxc' ? 'lxc' : 'qemu'
  const name = `${kind === 'lxc' ? 'CT' : 'VM'} ${vmid}`
  const run = async () => {
    if (!(await askConfirm({ summary: `Back up ${name} now? A full backup goes to ${t.storage} (the backup server) in the background, and ${name} keeps running.` }))) return
    setBusy(true); setState({ text: 'Starting…' })
    const r = await apiJson<{ data: { upid: string; node: string } }>(`/api/clusters/${t.cluster.clusterId}/guests/${encodeURIComponent(t.node)}/${kind}/${vmid}/backup`, 'POST', { storage: t.storage }, IN_PAGE)
    if (!r.ok) { setBusy(false); setState({ text: r.error ?? 'The backup did not start.', ok: false }); return }
    const { upid, node } = r.body!.data
    const started = Date.now()
    while (alive.current) {
      await wait(4000)
      const s = await apiJson<{ data: { running: boolean; ok: boolean; exitstatus?: string } }>(`/api/clusters/${t.cluster.clusterId}/tasks/${encodeURIComponent(node)}/${encodeURIComponent(upid)}`)
      if (s.ok && !s.body!.data.running) {
        setBusy(false)
        setState(s.body!.data.ok ? { text: `Backed up ${name}.`, ok: true } : { text: `The backup of ${name} ended with: ${s.body!.data.exitstatus ?? 'an error'}`, ok: false })
        if (s.body!.data.ok) onDone?.()
        return
      }
      setState({ text: `Backing up ${name}… ${Math.max(1, Math.round((Date.now() - started) / 60000))} min` })
    }
  }
  return (
    <span className={styles.feedActions} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <button type="button" className={styles.btn} disabled={busy} onClick={() => void run()}>{busy ? 'Backing up…' : label ?? 'Back up now'}</button>
      {state && <small role="status" style={{ color: state.ok === false ? 'var(--crit-soft)' : state.ok ? 'var(--good)' : 'var(--text-muted)' }}>{state.text}</small>}
    </span>
  )
}

/** "Add to backup job": one button per job that lists guests by number, each naming the job. */
export function AddToJobButtons({ c, type, vmid, onDone }: { c: Coverage; type: 'vm' | 'ct'; vmid: number; onDone?: () => void }) {
  const [state, setState] = useState<{ text: string; ok: boolean } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const jobs = c.jobs ?? []
  if (!jobs.length) return <small style={{ color: 'var(--text-muted)' }}>No backup job on {c.cluster} lists guests by number; add one in Proxmox.</small>
  const run = async (j: { id: string; storage: string; comment: string }) => {
    const name = `${type === 'ct' ? 'CT' : 'VM'} ${vmid}`
    if (!(await askConfirm({ summary: `Add ${name} to the backup job ${j.id}${j.comment ? ` (${j.comment})` : ''} on ${c.cluster}? It is backed up to ${j.storage} each time that job runs. The job's other guests and its schedule stay as they are.` }))) return
    setBusy(j.id)
    const r = await apiJson<{ data: { words: string } }>(`/api/clusters/${c.clusterId}/backup-jobs/${encodeURIComponent(j.id)}/add`, 'POST', { vmid }, IN_PAGE)
    setBusy(null)
    setState(r.ok ? { text: r.body!.data.words, ok: true } : { text: r.error ?? 'It did not work.', ok: false })
    if (r.ok) onDone?.()
  }
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      {jobs.map(j => <button key={j.id} type="button" className={styles.btn} disabled={busy !== null} onClick={() => void run(j)}>{busy === j.id ? 'Adding…' : jobs.length === 1 ? `Add to backup job ${j.id}` : `Add to ${j.id}`}</button>)}
      {state && <small role="status" style={{ color: state.ok ? 'var(--good)' : 'var(--crit-soft)' }}>{state.text}</small>}
    </span>
  )
}

/**
 * Settings: let "Verify now" work. It needs the token to hold the DatastoreReader role on each datastore, which only an
 * admin login on the backup server can grant. The sign-in is the same one-time sign-in used to add the server (the
 * password is used once and never stored); the server's pinned certificate is checked first, as always.
 */
export function AllowVerify({ server, onSaved }: { server: { id: string; name: string; url?: string; staleHours: number; verify?: string[] | null }; onSaved: () => void }) {
  const [f, setF] = useState({ username: 'root', realm: 'pam', password: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const on = !!server.verify?.length
  const go = async () => {
    if (!(await askConfirm({ summary: `Allow "Verify now" on ${server.name}? HyperProx signs in once as ${f.username}@${f.realm}, replaces its own read-only token with a new one, and gives that token the DatastoreReader role on each datastore (verify and read, never prune, forget or delete). The password is not kept.` }))) return
    setBusy(true); setErr(null)
    const r = await apiJson(`${API}/instances/signin`, 'POST', { name: server.name, url: server.url, staleHours: server.staleHours, username: f.username, realm: f.realm, password: f.password, allowVerify: true }, IN_PAGE)
    setBusy(false); setF(x => ({ ...x, password: '' }))
    if (!r.ok) { setErr(r.error ?? 'That did not work.'); return }
    onSaved()
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3" style={{ borderColor: 'var(--border-strong)' }}>
      <span className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Verify now: {on ? `allowed on ${server.verify!.join(', ')}` : server.verify ? 'not allowed' : 'not known'}</span>
      <small style={{ color: 'var(--text-muted)' }}>
        {on ? 'The token can start a verify on those datastores. Sign in again below to change which.'
          : 'The token HyperProx uses can look but not start a verify. One admin sign-in on the backup server allows it; nothing else changes.'}
      </small>
      <div className="grid gap-2 sm:grid-cols-3">
        <label><span style={LABEL}>PBS admin user</span><input style={INPUT} autoCapitalize="none" autoComplete="off" value={f.username} onChange={e => setF(x => ({ ...x, username: e.target.value }))} /></label>
        <label><span style={LABEL}>Realm</span><select style={INPUT} value={f.realm} onChange={e => setF(x => ({ ...x, realm: e.target.value }))}><option value="pam">pam</option><option value="pbs">pbs</option></select></label>
        <label><span style={LABEL}>Password (used once)</span><input style={INPUT} type="password" autoComplete="off" value={f.password} onChange={e => setF(x => ({ ...x, password: e.target.value }))} /></label>
      </div>
      {err && <Notice kind="error">{err}</Notice>}
      <div><GhostButton type="button" disabled={busy || !f.password || !f.username || !server.url} onClick={() => void go()}>{busy ? 'Allowing…' : on ? 'Sign in again' : 'Allow Verify now'}</GhostButton></div>
    </div>
  )
}
