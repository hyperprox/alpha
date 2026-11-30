'use client'

// =============================================================================
//  HyperProx — Proxmox Backup Server: backups from the cluster side
//
//  Coverage (every guest, which jobs back it up, the newest backup, why not), the jobs and a form to make one, a
//  per-guest timeline with three ways to restore (a new guest, over the original, single files), a restore test with an
//  optional schedule, clearing and pruning (retention, orphaned backups). Every change is admin and confirmed; the page
//  states each safety rule where it applies (lib/pbs/guest-backups/plan.ts).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson } from '@/lib/api'
import { BusyNote, GhostButton, INPUT, LABEL, Modal, Notice, PrimaryButton } from '@/components/vault/ui'
import { Panel, styles as vs } from '@/components/visual/kit'
import { Sheet } from '@/components/plugins/home-assistant/HomeVisual'
import { BackupChip, BackupJobDialog, type GuestRef } from './BackupChip'
import type { ManagePreview } from './PbsManage'

const API = '/api/plugins/pbs'

interface JobRow { id: string; enabled: boolean; schedule: string; storage: string; mode: string; compress: string; comment: string; vmid: string; all: boolean; pool: string | null; exclude: string; byNumber: boolean; nextRun: number | null; keep: string | null; targetsThisServer: boolean; guests: number }
interface GuestRow { type: 'vm' | 'ct'; vmid: number; name: string; node: string; running: boolean; template: boolean; ha: boolean; bindMounts: boolean; isPbsServer: boolean; jobs: Array<{ id: string; how: string; storage: string }>; skipped: Array<{ id: string; why: string }>; backedUp: boolean; why: string | null; last: { time: number; verify: string; count: number; size: number | null } | null; lastTask: { ok: boolean; at: number | null; status: string } | null }
interface ClusterView { clusterId: string; cluster: string; storages: Array<{ storage: string; datastore: string; ns: string }>; backupStorages: Array<{ storage: string; type: string; pbs: boolean; mine: boolean }>; jobs: JobRow[]; guests: GuestRow[]; dead: Array<{ jobId: string; vmid: number }>; problems: Array<{ code: string; words: string; fix?: string }>; nodes: Array<{ node: string; online: boolean }> }
interface Orphan { store: string; ns: string; type: 'vm' | 'ct'; id: string; count: number; size: number | null; newest: number | null }
interface View { clusters: ClusterView[]; orphans: Orphan[]; orphanNote: string | null }
interface Run { id: string; title: string; state: 'running' | 'done' | 'failed'; steps: Array<{ name: string; state: string; detail?: string }>; log: string[]; result?: Record<string, any>; error?: string; startedAt: string; action: string }
interface Snap { time: number; size: number | null; verify: string; protected: boolean; comment: string | null }

const gib = (b: number | null) => (b === null ? '—' : b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(2)} TiB` : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GiB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MiB`)
const at = (t: number) => new Date(t * 1000).toLocaleString()
const ago = (t: number) => { const h = (Date.now() / 1000 - t) / 3600; return h < 1 ? 'under 1 h' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d` }
const kindWord = (t: string) => (t === 'ct' || t === 'lxc' ? 'CT' : 'VM')
const SEL = { height: 36, background: 'var(--ground-deep)', border: '1px solid var(--border-strong)', color: 'var(--text-bright)' } as const

// ── a tracked job with live output ───────────────────────────────────────────

export function RunView({ serverId, run, onEnd }: { serverId: string; run: Run; onEnd?: (r: Run) => void }) {
  const [r, setR] = useState<Run>(run)
  const ended = useRef(false)
  useEffect(() => {
    let live = true
    const tick = async () => {
      const x = await apiJson<{ data: Run }>(`${API}/instances/${serverId}/backups/jobs-run/${run.id}`)
      if (!live || !x.ok) return
      setR(x.body!.data)
      if (x.body!.data.state !== 'running' && !ended.current) { ended.current = true; onEnd?.(x.body!.data) }
    }
    const t = setInterval(() => { if (!ended.current) void tick() }, 2000)
    void tick()
    return () => { live = false; clearInterval(t) }
  }, [serverId, run.id, onEnd])
  const tone = r.state === 'failed' ? 'var(--crit-soft)' : r.state === 'done' ? 'var(--good)' : 'var(--text)'
  return (
    <div className="flex flex-col gap-2" role="status">
      <b style={{ color: tone }}>{r.title}: {r.state === 'running' ? 'running…' : r.state === 'done' ? 'finished' : 'failed'}</b>
      <ol className="text-sm">{r.steps.map(s => <li key={s.name} style={{ color: s.state === 'failed' ? 'var(--crit-soft)' : s.state === 'done' ? 'var(--good)' : s.state === 'running' ? 'var(--text-bright)' : 'var(--text-dimmer)' }}>{s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'running' ? '…' : '·'} {s.name}{s.detail ? ` · ${s.detail}` : ''}</li>)}</ol>
      {r.error && <Notice kind="error">{r.error}</Notice>}
      {r.state === 'done' && r.result?.checks && <Notice kind="info">Booted: {(r.result.checks as string[]).join('; ')}. The throwaway was removed.</Notice>}
      <pre className="max-h-48 overflow-auto rounded-md border p-2 font-mono text-[11px]" style={{ borderColor: 'var(--border-dim)', color: 'var(--text-muted)', background: 'var(--ground-deep)' }} aria-label="Output">{r.log.slice(-60).join('\n') || 'Waiting for output…'}</pre>
    </div>
  )
}

// ── restore ──────────────────────────────────────────────────────────────────

interface Options { nodes: string[]; node: string | null; suggestion: { vmid: number; ip: string | null; note: string } | null; storages: Array<{ storage: string; content: string }>; pbsStorages: string[] }

function useOptions(serverId: string, clusterId: string, node?: string) {
  const [o, setO] = useState<Options | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { void apiJson<{ data: Options }>(`${API}/instances/${serverId}/backups/restore/options?${new URLSearchParams({ clusterId, ...(node ? { node } : {}) })}`).then(r => (r.ok ? setO(r.body!.data) : setErr(r.error ?? 'Could not read the options.'))) }, [serverId, clusterId, node])
  return { o, err }
}

function Fields({ serverId, clusterId, g, children, submit }: { serverId: string; clusterId: string; g: GuestRow; children?: (s: { node: string; storage: string }) => React.ReactNode; submit: (f: { node: string; storage: string; newId: number; ip: string }) => React.ReactNode }) {
  const [node, setNode] = useState<string | undefined>(undefined)
  const { o, err } = useOptions(serverId, clusterId, node)
  const [storage, setStorage] = useState('')
  const [newId, setNewId] = useState('')
  const [ip, setIp] = useState('')
  useEffect(() => { if (o) { setNewId(String(o.suggestion?.vmid ?? '')); setIp(g.type === 'ct' ? (o.suggestion?.ip ?? '') : ''); if (!storage) setStorage(o.storages.find(s => s.content.split(',').includes(g.type === 'ct' ? 'rootdir' : 'images'))?.storage ?? '') } }, [o])   // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <Notice kind="error">{err}</Notice>
  if (!o) return <BusyNote>Reading the nodes and storages…</BusyNote>
  const usable = o.storages.filter(s => s.content.split(',').includes(g.type === 'ct' ? 'rootdir' : 'images'))
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <label><span style={LABEL}>Node</span><select style={SEL} className="w-full rounded-md px-2" value={o.node ?? ''} onChange={e => setNode(e.target.value)}>{o.nodes.map(n => <option key={n}>{n}</option>)}</select></label>
        <label><span style={LABEL}>Storage for the disks</span><select style={SEL} className="w-full rounded-md px-2" value={storage} onChange={e => setStorage(e.target.value)}>{usable.map(s => <option key={s.storage}>{s.storage}</option>)}</select></label>
        <label><span style={LABEL}>New number</span><input style={INPUT} inputMode="numeric" value={newId} onChange={e => setNewId(e.target.value)} /></label>
        {g.type === 'ct' && <label><span style={LABEL}>New address (blank: unchanged)</span><input style={INPUT} value={ip} onChange={e => setIp(e.target.value)} placeholder="192.0.2.10/24" /></label>}
      </div>
      {o.suggestion && <small style={{ color: 'var(--text-dimmer)' }}>{o.suggestion.note}</small>}
      {children?.({ node: o.node ?? '', storage })}
      {submit({ node: o.node ?? '', storage, newId: Number(newId), ip })}
    </div>
  )
}

type Mode = null | 'new' | 'over' | 'files' | 'test'

function FileBrowser({ serverId, clusterId, base, onRestoreNew }: { serverId: string; clusterId: string; base: Record<string, unknown>; onRestoreNew: () => void }) {
  const [path, setPath] = useState('/')
  const [rows, setRows] = useState<Array<{ name: string; path: string; type: string; size: number | null }> | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    setRows(null); setErr(null)
    void apiJson<{ data: any[] }>(`${API}/instances/${serverId}/backups/files?${new URLSearchParams({ clusterId, ...(Object.fromEntries(Object.entries(base).map(([k, v]) => [k, String(v)]))), path })}`).then(r => (r.ok ? setRows(r.body!.data) : setErr(r.error ?? 'Could not list it.')))
  }, [serverId, clusterId, path, base])
  const download = async (p: string, tar: boolean) => {
    const r = await apiJson<{ data: { link: string; filename: string } }>(`${API}/instances/${serverId}/backups/files/download`, 'POST', { clusterId, ...base, path: p, tar })
    if (!r.ok) { setErr(r.error ?? 'The download did not start.'); return }
    // Fetched here (not a page navigation), so a failure shows on this page with the way out instead of replacing it.
    try {
      const res = await fetch(r.body!.data.link, { credentials: 'same-origin' })
      if (!res.ok) { const j = await res.json().catch(() => null); setErr(j?.error ?? "Proxmox's file-restore helper timed out; restore the whole guest as new instead."); return }
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a'); a.href = url; a.download = r.body!.data.filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch { setErr("Proxmox's file-restore helper timed out; restore the whole guest as new instead.") }
  }
  const up = path.replace(/\/[^/]*$/, '') || '/'
  return (
    <div className="flex flex-col gap-2">
      <p className="font-mono text-[12px]" style={{ color: 'var(--text-soft)' }}>{path}</p>
      <small style={{ color: 'var(--text-dimmer)' }}>Beta: browsing works; a download depends on Proxmox's file-restore helper and may time out. Download a file, or a folder as a tar. To put it back into a guest, upload the download there.</small>
      {err && <><Notice kind="error">{err}</Notice><div><button type="button" className={vs.btn} onClick={onRestoreNew}>Restore the whole guest as new instead</button></div></>}
      {!rows && !err && <BusyNote>Opening the backup (a virtual machine takes a minute)…</BusyNote>}
      {rows && (
        <ul className="max-h-64 overflow-y-auto text-sm">
          {path !== '/' && <li><button type="button" className="underline" onClick={() => setPath(up)}>↑ up</button></li>}
          {rows.map(r => (
            <li key={r.path} className="flex items-center gap-2 py-0.5">
              {r.type === 'dir' ? <button type="button" className="font-mono text-[12px] underline" onClick={() => setPath(r.path)}>{r.name}/</button> : <span className="font-mono text-[12px]">{r.name}</span>}
              <small style={{ color: 'var(--text-dimmer)' }}>{r.size !== null && r.type !== 'dir' ? gib(r.size) : ''}</small>
              <button type="button" className={vs.btn} onClick={() => void download(r.path, r.type === 'dir')}>{r.type === 'dir' ? 'Download tar' : 'Download'}</button>
            </li>
          ))}
          {!rows.length && <li style={{ color: 'var(--text-muted)' }}>Empty.</li>}
        </ul>
      )}
    </div>
  )
}

export function RestoreSheet({ serverId, cluster, g, store, ns, onClose }: { serverId: string; cluster: ClusterView; g: GuestRow; store: string; ns: string; onClose: () => void }) {
  const [snaps, setSnaps] = useState<Snap[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pick, setPick] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>(null)
  const [run, setRun] = useState<Run | null>(null)
  const [busy, setBusy] = useState(false)
  const [disc, setDisc] = useState(true)
  const [start, setStart] = useState(false)
  const [clash, setClash] = useState(false)
  const [typed, setTyped] = useState('')
  const [safety, setSafety] = useState<'backup' | 'snapshot' | 'none'>('backup')
  const [ackNone, setAckNone] = useState(false)
  const [startAfter, setStartAfter] = useState(true)
  const storage = cluster.storages.find(s => s.datastore === store && s.ns === ns)?.storage ?? cluster.storages[0]?.storage ?? ''
  useEffect(() => { void apiJson<{ data: Snap[] }>(`${API}/instances/${serverId}/snapshots?${new URLSearchParams({ store, ns, type: g.type, id: String(g.vmid) })}`).then(r => (r.ok ? setSnaps(r.body!.data) : setErr(r.error ?? 'Could not read the backups.'))) }, [serverId, store, ns, g.type, g.vmid])
  const snap = snaps?.find(s => s.time === pick) ?? null
  const base = { storage, type: g.type, id: g.vmid, time: pick }
  const go = async (path: string, body: Record<string, unknown>) => {
    setBusy(true); setErr(null)
    const r = await apiJson<{ data: Run }>(`${API}/instances/${serverId}/backups/${path}`, 'POST', { clusterId: cluster.clusterId, ...base, ...body }, IN_PAGE)
    setBusy(false)
    if (r.ok) setRun(r.body!.data); else setErr(r.error ?? 'It did not start.')
  }
  const label = `${kindWord(g.type)} ${g.vmid} ${g.name}`
  const unprotect = async (s: Snap) => {
    const r = await apiJson(`${API}/instances/${serverId}/manage/protect`, 'POST', { store, ns, type: g.type, id: String(g.vmid), time: s.time, protect: !s.protected })
    if (!r.ok) setErr(r.error ?? 'It did not change.'); else setSnaps(x => x && x.map(y => (y.time === s.time ? { ...y, protected: !s.protected } : y)))
  }
  return (
    <Sheet title={`Restore ${label}`} sub={`${store}${ns ? ` / ${ns}` : ''} · ${snaps?.length ?? '…'} backups`} onClose={onClose}>
      {run ? <RunView serverId={serverId} run={run} /> : (
        <div className="flex flex-col gap-3">
          {err && <Notice kind="error">{err}</Notice>}
          {!snaps && !err && <BusyNote>Reading the backups…</BusyNote>}
          {snaps && (
            <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto" aria-label="Backups, newest first">
              {snaps.map(s => (
                <li key={s.time}><label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text)' }}>
                  <input type="radio" name="snap" checked={pick === s.time} onChange={() => setPick(s.time)} />
                  <span className="font-mono text-[12px]">{at(s.time)} · {gib(s.size)} · verify {s.verify === 'none' ? 'not run' : s.verify}{s.protected ? ' · protected' : ''}</span>
                  {s.comment && <small style={{ color: 'var(--text-dimmer)' }}>{s.comment}</small>}
                </label></li>
              ))}
              {!snaps.length && <li style={{ color: 'var(--text-muted)' }}>No backups of this guest here.</li>}
            </ul>
          )}
          {snap && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={vs.btn} onClick={() => setMode('new')}>Restore as a new guest</button>
              <button type="button" className={vs.btn} onClick={() => setMode('over')}>Restore over the original…</button>
              <button type="button" className={vs.btn} onClick={() => setMode('files')}>Browse files (beta)</button>
              <button type="button" className={vs.btn} onClick={() => setMode('test')}>Test this backup</button>
              <button type="button" className={vs.btn} onClick={() => void unprotect(snap)}>{snap.protected ? 'Unprotect…' : 'Protect'}</button>
            </div>
          )}
          {snap && mode === 'new' && (
            <Fields serverId={serverId} clusterId={cluster.clusterId} g={g}
              children={() => (
                <>
                  <label className="flex items-start gap-2 text-sm" style={{ color: 'var(--text)' }}><input type="checkbox" checked={disc} onChange={e => setDisc(e.target.checked)} /><span>Keep its network disconnected (recommended): every network card has its link down, so the copy cannot clash with {g.name}. Reconnect it by hand when ready.</span></label>
                  <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text)' }}><input type="checkbox" checked={start} onChange={e => setStart(e.target.checked)} />Start it when the restore is done</label>
                  {!disc && <label className="flex items-start gap-2 rounded-md border p-2 text-sm" style={{ borderColor: 'var(--warn-2)', color: 'var(--text)' }}><input type="checkbox" checked={clash} onChange={e => setClash(e.target.checked)} /><span>I understand a connected copy may clash with the original (same hostname, and a VM keeps its address inside the guest).</span></label>}
                </>
              )}
              submit={f => <div><PrimaryButton type="button" disabled={busy || !f.storage || !f.newId || (!disc && !clash)} onClick={() => void go('restore/new', { node: f.node, targetStorage: f.storage, newId: f.newId, ip: f.ip, disconnected: disc, start, ackClash: clash })}>{busy ? 'Starting…' : 'Restore as a new guest'}</PrimaryButton></div>} />
          )}
          {snap && mode === 'over' && (
            <div className="flex flex-col gap-2 rounded-md border p-3" style={{ borderColor: 'var(--crit)' }}>
              <b style={{ color: 'var(--crit)' }}>This replaces {g.name} with its state at {at(snap.time)}.</b>
              <small style={{ color: 'var(--text-soft)' }}>Everything written to it since is gone from the guest. It is stopped first{g.ha ? ' (it is HA-managed, so HyperProx tells HA to stop it and puts HA back after)' : ''}, restored, and brought back as it was. {g.isPbsServer ? 'It is the backup server itself, so this is refused.' : ''}</small>
              <div className="flex flex-col gap-1 text-sm" style={{ color: 'var(--text)' }}>
                <span>Keep the current state first:</span>
                <label className="flex gap-2"><input type="radio" checked={safety === 'backup'} onChange={() => setSafety('backup')} />Back it up first (a new backup on this server; the real way back)</label>
                <label className="flex gap-2"><input type="radio" checked={safety === 'snapshot'} onChange={() => setSafety('snapshot')} disabled={g.bindMounts} />Take a Proxmox snapshot first{g.bindMounts ? ' (not possible: it has a bind mount)' : ' (a restore over the guest may remove it)'}</label>
                <label className="flex gap-2"><input type="radio" checked={safety === 'none'} onChange={() => setSafety('none')} />Keep nothing</label>
                {safety === 'none' && <label className="flex gap-2" style={{ color: 'var(--crit-soft)' }}><input type="checkbox" checked={ackNone} onChange={e => setAckNone(e.target.checked)} />I understand nothing of the current state is kept.</label>}
                <label className="flex gap-2"><input type="checkbox" checked={startAfter} onChange={e => setStartAfter(e.target.checked)} />Start it again afterwards</label>
              </div>
              <label><span style={LABEL}>Type its name ({g.name}) to confirm</span><input style={INPUT} autoCapitalize="none" value={typed} onChange={e => setTyped(e.target.value)} /></label>
              <div><PrimaryButton type="button" style={{ background: 'var(--crit)' }} disabled={busy || typed !== g.name || g.isPbsServer || (safety === 'none' && !ackNone)} onClick={() => void go('restore/over', { node: g.node, confirmName: typed, safety, ackNoSafety: ackNone, startAfter })}>{busy ? 'Starting…' : `Restore over ${g.name}`}</PrimaryButton></div>
            </div>
          )}
          {snap && mode === 'files' && <FileBrowser serverId={serverId} clusterId={cluster.clusterId} base={{ ...base, node: g.node }} onRestoreNew={() => setMode('new')} />}
          {snap && mode === 'test' && (
            <Fields serverId={serverId} clusterId={cluster.clusterId} g={g}
              children={() => <small style={{ color: 'var(--text-soft)' }}>Restores this backup to a throwaway guest with its network disconnected, checks that it boots, then removes the throwaway. {g.name} is not touched.</small>}
              submit={f => <div><PrimaryButton type="button" disabled={busy || !f.storage} onClick={() => void go('test', { node: f.node, targetStorage: f.storage })}>{busy ? 'Starting…' : 'Test this backup'}</PrimaryButton></div>} />
          )}
        </div>
      )}
    </Sheet>
  )
}

// ── create a job ─────────────────────────────────────────────────────────────

function CreateJob({ serverId, c, onClose, onDone }: { serverId: string; c: ClusterView; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ schedule: '02:00', storage: c.backupStorages.find(s => s.mine)?.storage ?? c.backupStorages[0]?.storage ?? '', mode: 'snapshot', compress: 'zstd', comment: '', notificationMode: 'auto', mailto: '' })
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [pick, setPick] = useState<number[]>([])
  const [pre, setPre] = useState<{ errors: string[]; verdicts: Array<{ vmid: number; allowed: boolean; refusal: { words: string } | null; warnings: Array<{ code: string; words: string }> }> } | null>(null)
  const [ack, setAck] = useState(false)
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const body = () => ({ clusterId: c.clusterId, job: { ...f, vmids: pick, keep: Object.fromEntries(Object.entries(keep).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])) } })
  useEffect(() => {
    setAck(false)
    if (!pick.length || !f.storage) { setPre(null); return }
    let live = true
    void apiJson<{ data: any }>(`${API}/instances/${serverId}/backups/jobs/preview-create`, 'POST', body()).then(r => { if (live) setPre(r.ok ? r.body!.data : { errors: [r.error ?? 'Could not check it.'], verdicts: [] }) })
    return () => { live = false }
  }, [pick, f.storage, f.mode, f.schedule, f.compress])   // eslint-disable-line react-hooks/exhaustive-deps
  const warnings = (pre?.verdicts ?? []).flatMap(v => v.warnings)
  const create = async () => {
    setBusy(true)
    const r = await apiJson<{ data: { ok: boolean; words: string } }>(`${API}/instances/${serverId}/backups/jobs/create`, 'POST', { ...body(), acks: warnings.map(w => w.code) }, IN_PAGE)
    setBusy(false)
    setRes(r.ok ? { ok: r.body!.data.ok, text: r.body!.data.words } : { ok: false, text: r.error ?? 'It did not work.' })
    if (r.ok) onDone()
  }
  const sel = (k: keyof typeof f, opts: string[]) => <select style={SEL} className="w-full rounded-md px-2" value={f[k]} onChange={e => setF(x => ({ ...x, [k]: e.target.value }))}>{opts.map(o => <option key={o}>{o}</option>)}</select>
  const target = c.backupStorages.find(s => s.storage === f.storage)
  return (
    <Modal title={`New backup job on ${c.cluster}`} onClose={onClose} footer={<><GhostButton type="button" onClick={onClose}>{res ? 'Close' : 'Cancel'}</GhostButton>{!res && <PrimaryButton type="button" disabled={busy || !pick.length || !!pre?.errors.length || (warnings.length > 0 && !ack)} onClick={() => void create()}>{busy ? 'Creating…' : 'Create job'}</PrimaryButton>}</>}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label><span style={LABEL}>Schedule</span><input style={INPUT} value={f.schedule} onChange={e => setF(x => ({ ...x, schedule: e.target.value }))} placeholder="02:00 or sun 01:00" /></label>
          <label><span style={LABEL}>Back up to</span>{sel('storage', c.backupStorages.map(s => s.storage))}</label>
          <label><span style={LABEL}>Mode</span>{sel('mode', ['snapshot', 'suspend', 'stop'])}</label>
          <label><span style={LABEL}>Compression</span>{sel('compress', ['zstd', 'lzo', 'gzip', '0'])}</label>
          <label><span style={LABEL}>Notifications</span>{sel('notificationMode', ['auto', 'notification-system', 'legacy-sendmail', 'none'])}</label>
          {f.notificationMode === 'legacy-sendmail' && <label><span style={LABEL}>Mail to</span><input style={INPUT} value={f.mailto} onChange={e => setF(x => ({ ...x, mailto: e.target.value }))} /></label>}
          <label className="sm:col-span-2"><span style={LABEL}>Note</span><input style={INPUT} value={f.comment} onChange={e => setF(x => ({ ...x, comment: e.target.value }))} /></label>
        </div>
        <small style={{ color: 'var(--text-soft)' }}>{f.mode === 'snapshot' ? 'Snapshot mode backs up a running guest without stopping it.' : f.mode === 'suspend' ? 'Suspend mode freezes the guest briefly. A container with a bind mount needs this or stop.' : 'Stop mode shuts the guest down for the backup.'}</small>
        <fieldset className="rounded-md border p-2" style={{ borderColor: 'var(--border-dim)' }}>
          <legend className="px-1 text-sm" style={{ color: 'var(--text-dim)' }}>Retention{target?.pbs ? ' (a backup server also prunes with its own prune job: see Clearing and pruning below)' : ''}</legend>
          <div className="grid gap-2 sm:grid-cols-5">{['keep-last', 'keep-daily', 'keep-weekly', 'keep-monthly', 'keep-yearly'].map(k => <label key={k}><span style={LABEL}>{k.slice(5)}</span><input style={INPUT} inputMode="numeric" value={keep[k] ?? ''} onChange={e => setKeep(x => ({ ...x, [k]: e.target.value }))} /></label>)}</div>
        </fieldset>
        <fieldset className="rounded-md border p-2" style={{ borderColor: 'var(--border-dim)' }}>
          <legend className="px-1 text-sm" style={{ color: 'var(--text-dim)' }}>Guests</legend>
          <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">{c.guests.filter(g => !g.template).map(g => {
            const v = pre?.verdicts.find(x => x.vmid === g.vmid)
            return <label key={g.vmid} className="flex items-center gap-2 text-sm" style={{ color: v && !v.allowed ? 'var(--crit-soft)' : 'var(--text)' }}><input type="checkbox" checked={pick.includes(g.vmid)} onChange={e => setPick(x => (e.target.checked ? [...x, g.vmid] : x.filter(y => y !== g.vmid)))} />{kindWord(g.type)} {g.vmid} {g.name}{g.isPbsServer ? ' (backup server)' : ''}</label>
          })}</div>
        </fieldset>
        {pre?.errors.map(e => <Notice key={e} kind="error">{e}</Notice>)}
        {[...new Map(warnings.map(w => [w.words, w])).values()].map(w => <Notice key={w.words} kind="warn">{w.words}</Notice>)}
        {warnings.length > 0 && <label className="flex items-start gap-2 text-sm" style={{ color: 'var(--text)' }}><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>I have read the warnings and still want this job.</span></label>}
        {res && <Notice kind={res.ok ? 'info' : 'error'}>{res.text}</Notice>}
      </div>
    </Modal>
  )
}

// ── clearing and pruning ─────────────────────────────────────────────────────

const KEEPS = ['keep-last', 'keep-hourly', 'keep-daily', 'keep-weekly', 'keep-monthly', 'keep-yearly'] as const

function Retention({ serverId, store, onNote }: { serverId: string; store: string; onNote: (n: { text: string; ok: boolean }) => void }) {
  const [jobs, setJobs] = useState<Array<{ id: string; ns: string; schedule: string; keep: Record<string, number> }> | null>(null)
  const [sel, setSel] = useState('')
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => { void apiJson<{ data: any[] }>(`${API}/instances/${serverId}/manage/retention?store=${encodeURIComponent(store)}`).then(r => { if (r.ok) { setJobs(r.body!.data); const j = r.body!.data[0]; if (j) { setSel(j.id); setKeep(Object.fromEntries(Object.entries(j.keep).map(([k, v]) => [k, String(v)]))) } } else setJobs([]) }) }, [serverId, store])
  const save = async () => {
    setBusy(true)
    const r = await apiJson<{ data: { message: string } }>(`${API}/instances/${serverId}/manage/retention`, 'POST', { store, job: sel || undefined, keep: Object.fromEntries(Object.entries(keep).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])) })
    setBusy(false)
    onNote(r.ok ? { text: r.body!.data.message, ok: true } : { text: r.error ?? 'It did not change.', ok: false })
  }
  if (!jobs) return <BusyNote>Reading the prune jobs…</BusyNote>
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3" style={{ borderColor: 'var(--border-dim)' }}>
      <b className="text-sm" style={{ color: 'var(--text-bright)' }}>Retention on {store}</b>
      <small style={{ color: 'var(--text-dimmer)' }}>{jobs.length ? 'The prune job decides how many backups each guest keeps. Changing it applies at its next run; Prune now previews it first.' : 'This datastore has no prune job, so nothing is ever pruned. Saving makes one (daily).'}</small>
      {jobs.length > 1 && <select style={SEL} className="rounded-md px-2" value={sel} onChange={e => { const j = jobs.find(x => x.id === e.target.value); setSel(e.target.value); setKeep(Object.fromEntries(Object.entries(j?.keep ?? {}).map(([k, v]) => [k, String(v)]))) }}>{jobs.map(j => <option key={j.id} value={j.id}>{j.id}{j.ns ? ` (${j.ns})` : ''}</option>)}</select>}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">{KEEPS.map(k => <label key={k}><span style={LABEL}>{k.slice(5)}</span><input style={INPUT} inputMode="numeric" value={keep[k] ?? ''} onChange={e => setKeep(x => ({ ...x, [k]: e.target.value }))} /></label>)}</div>
      <div><GhostButton type="button" disabled={busy || !Object.values(keep).some(v => Number(v) > 0)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save retention'}</GhostButton></div>
    </div>
  )
}

function OrphanRow({ serverId, o, onPreview }: { serverId: string; o: Orphan; onPreview: (p: ManagePreview) => void }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const go = async () => {
    const r = await apiJson<{ data: ManagePreview }>(`${API}/instances/${serverId}/manage/preview`, 'POST', { action: 'delete-group', store: o.store, ns: o.ns, group: { type: o.type, id: o.id }, confirmId: typed }, IN_PAGE)
    if (r.ok) { setOpen(false); onPreview(r.body!.data) } else setErr(r.error ?? 'No preview.')
  }
  return (
    <li className="flex flex-wrap items-center gap-2 py-1 text-sm" style={{ color: 'var(--text)' }}>
      <span className="font-mono text-[12px]">{o.type}/{o.id}</span><span>{o.count} backups · newest {o.newest ? `${ago(o.newest)} ago` : '—'} · up to {gib(o.size !== null ? o.size * o.count : null)}</span><small style={{ color: 'var(--text-dimmer)' }}>{o.store}{o.ns ? `/${o.ns}` : ''}</small>
      <button type="button" className={vs.btn} onClick={() => setOpen(true)}>Delete…</button>
      {open && <Modal title={`Delete all backups of ${o.type}/${o.id}`} onClose={() => setOpen(false)} footer={<><GhostButton type="button" onClick={() => setOpen(false)}>Cancel</GhostButton><PrimaryButton type="button" style={{ background: 'var(--crit)' }} disabled={typed !== o.id} onClick={() => void go()}>Show what goes</PrimaryButton></>}>
        <div className="flex flex-col gap-2"><p className="text-sm" style={{ color: 'var(--text-soft)' }}>No guest {o.id} exists in the clusters HyperProx manages. This lists every backup of it (up to {gib(o.size !== null ? o.size * o.count : null)}, less after deduplication) and asks once more before deleting. Protected backups stay.</p>
          <label><span style={LABEL}>Type its ID ({o.id}) to continue</span><input style={INPUT} value={typed} onChange={e => setTyped(e.target.value)} /></label>{err && <Notice kind="error">{err}</Notice>}</div></Modal>}
    </li>
  )
}

function TestSchedule({ serverId, c }: { serverId: string; c: ClusterView }) {
  const [s, setS] = useState<{ enabled: boolean; clusterId: string; node: string; storage: string; everyDays: number; hour: number; lastRunAt: string | null } | null>(null)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const { o } = useOptions(serverId, c.clusterId)
  useEffect(() => { void apiJson<{ data: any }>(`${API}/instances/${serverId}/backups/test/schedule`).then(r => r.ok && setS(r.body!.data)) }, [serverId])
  if (!s) return null
  const save = async (next: typeof s) => {
    const r = await apiJson<{ data: typeof s }>(`${API}/instances/${serverId}/backups/test/schedule`, 'PUT', { ...next, clusterId: next.clusterId || c.clusterId, node: next.node || o?.node || '', storage: next.storage || o?.storages.find(x => x.content.includes('rootdir'))?.storage || '' }, IN_PAGE)
    if (r.ok) { setS(r.body!.data); setNote({ text: next.enabled ? 'Scheduled.' : 'Off.', ok: true }) } else setNote({ text: r.error ?? 'It did not save.', ok: false })
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3" style={{ borderColor: 'var(--border-dim)' }}>
      <b className="text-sm" style={{ color: 'var(--text-bright)' }}>Automatic restore tests {s.enabled ? 'on' : 'off'}</b>
      <small style={{ color: 'var(--text-dimmer)' }}>Each run restores one guest's newest backup to a throwaway with its network disconnected, checks it boots, and removes it. The guest tested longest ago goes next.</small>
      <div className="flex flex-wrap items-end gap-2">
        <label><span style={LABEL}>Every (days)</span><input style={{ ...INPUT, width: 90 }} inputMode="numeric" value={s.everyDays} onChange={e => setS({ ...s, everyDays: Number(e.target.value) })} /></label>
        <label><span style={LABEL}>At hour</span><input style={{ ...INPUT, width: 90 }} inputMode="numeric" value={s.hour} onChange={e => setS({ ...s, hour: Number(e.target.value) })} /></label>
        <label><span style={LABEL}>Node</span><select style={SEL} className="rounded-md px-2" value={s.node || o?.node || ''} onChange={e => setS({ ...s, node: e.target.value })}>{(o?.nodes ?? []).map(n => <option key={n}>{n}</option>)}</select></label>
        <label><span style={LABEL}>Storage</span><select style={SEL} className="rounded-md px-2" value={s.storage || ''} onChange={e => setS({ ...s, storage: e.target.value })}><option value="">Choose…</option>{(o?.storages ?? []).filter(x => x.content.includes('rootdir') || x.content.includes('images')).map(x => <option key={x.storage}>{x.storage}</option>)}</select></label>
        <GhostButton type="button" onClick={() => void save({ ...s, enabled: !s.enabled })}>{s.enabled ? 'Turn off' : 'Turn on'}</GhostButton>
        {s.enabled && <GhostButton type="button" onClick={() => void save(s)}>Save changes</GhostButton>}
      </div>
      {s.lastRunAt && <small style={{ color: 'var(--text-dimmer)' }}>Last run {new Date(s.lastRunAt).toLocaleString()}</small>}
      {note && <small style={{ color: note.ok ? 'var(--good)' : 'var(--crit-soft)' }}>{note.text}</small>}
    </div>
  )
}

// ── the panel ────────────────────────────────────────────────────────────────

export function BackupsPanel({ serverId, groups, manageStores, onPreview, onChanged }: {
  serverId: string; groups: Array<{ store: string; ns: string; type: string; id: string }>; manageStores: string[]; onPreview: (p: ManagePreview) => void; onChanged: () => void
}) {
  const [data, setData] = useState<View | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [only, setOnly] = useState(false)
  const [dlg, setDlg] = useState<{ clusterId: string; guests: GuestRef[]; mode: 'add' | 'remove' } | null>(null)
  const [restore, setRestore] = useState<{ c: ClusterView; g: GuestRow } | null>(null)
  const [create, setCreate] = useState<ClusterView | null>(null)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [recent, setRecent] = useState<{ lastTests: Record<string, { at: string; ok: boolean; words: string }> } | null>(null)
  const load = useCallback(async () => {
    const r = await apiJson<{ data: View }>(`${API}/instances/${serverId}/backups`)
    if (r.ok) { setData(r.body!.data); setErr(null) } else setErr(r.error ?? 'Could not read the cluster.')
    const j = await apiJson<{ data: any }>(`${API}/instances/${serverId}/backups/jobs-run`)
    if (j.ok) setRecent(j.body!.data)
  }, [serverId])
  useEffect(() => { void load() }, [load])

  const fixDead = async (clusterId: string) => {
    const r = await apiJson<{ data: { ok: boolean; words: string } }>(`${API}/instances/${serverId}/backups/jobs/fix-dead`, 'POST', { clusterId })
    setNote(r.ok ? { text: r.body!.data.words, ok: r.body!.data.ok } : { text: r.error ?? 'It did not work.', ok: false })
    void load()
  }

  return (
    <>
      <Panel title="Backups of your guests" sub="which jobs back each one up, restore, and restore tests">
        {!data && !err && <BusyNote>Reading the cluster…</BusyNote>}
        {err && <Notice kind="error">{err}</Notice>}
        {data && !data.clusters.length && <p className="text-sm" style={{ color: 'var(--text-muted)' }}>No cluster HyperProx manages has this server as a storage, so there is nothing to show here.</p>}
        {note && <p className="mb-2 text-sm" role="status" style={{ color: note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{note.text}</p>}
        {data?.clusters.map(c => {
          const shown = c.guests.filter(g => !g.template && (!only || !g.backedUp))
          const lastTests = recent?.lastTests ?? {}
          return (
            <div key={c.clusterId} className="mb-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <b style={{ color: 'var(--text-bright)' }}>{c.cluster}</b><small style={{ color: 'var(--text-dimmer)' }}>→ {c.storages.map(s => `${s.storage} (${s.datastore}${s.ns ? `/${s.ns}` : ''})`).join(', ')}</small>
                <label className="ml-auto flex items-center gap-1 text-sm" style={{ color: 'var(--text-dim)' }}><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> only not backed up</label>
                <button type="button" className={vs.btn} onClick={() => setCreate(c)}>New backup job…</button>
              </div>
              {c.problems.filter(p => p.code !== 'not_backed_up').map(p => (
                <div key={p.code + p.words} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm" style={{ borderColor: 'var(--crit)', color: 'var(--text)' }}>
                  <span className="flex-1">{p.words}</span>{p.fix === 'dead_ids' && <button type="button" className={vs.btn} onClick={() => void fixDead(c.clusterId)}>Remove dead IDs from the jobs</button>}
                </div>
              ))}
              {selected.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm" style={{ color: 'var(--text)' }}><b>{selected.length} selected</b><button type="button" className={vs.btn} onClick={() => setDlg({ clusterId: c.clusterId, mode: 'add', guests: c.guests.filter(g => selected.includes(g.vmid)).map(g => ({ type: g.type === 'ct' ? 'lxc' : 'qemu', vmid: g.vmid, name: g.name })) })}>Add to a job…</button><button type="button" className={vs.btn} onClick={() => setSelected([])}>Clear</button></div>}
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead><tr style={{ color: 'var(--text-dim)' }}><th className="w-6" /><th className="text-left font-mono text-[11px] uppercase">Guest</th><th className="text-left font-mono text-[11px] uppercase">Backup</th><th className="text-left font-mono text-[11px] uppercase">Jobs</th><th className="text-left font-mono text-[11px] uppercase">Newest</th><th /></tr></thead>
                <tbody>{shown.map(g => {
                  const t = lastTests[`${g.type}/${g.vmid}`]
                  const info = { server: serverId, backedUp: g.backedUp, why: g.why, jobs: g.jobs.map(j => j.id), template: false, last: g.last, lastTask: g.lastTask }
                  return (
                    <tr key={g.vmid} className="border-t align-top" style={{ borderColor: 'var(--border-dim)' }}>
                      <td><input type="checkbox" aria-label={`Select ${g.name}`} checked={selected.includes(g.vmid)} onChange={e => setSelected(x => (e.target.checked ? [...x, g.vmid] : x.filter(y => y !== g.vmid)))} /></td>
                      <td className="py-1.5 pr-2"><b style={{ color: 'var(--text-bright)' }}>{g.name}</b> <span className="font-mono text-[11px]" style={{ color: 'var(--text-dimmer)' }}>{kindWord(g.type)} {g.vmid}{g.running ? '' : ' · stopped'}{g.isPbsServer ? ' · backup server' : ''}</span></td>
                      <td className="pr-2"><BackupChip info={info} />{!g.backedUp && g.why && <div className="text-[12px]" style={{ color: 'var(--crit-soft)' }}>{g.why}</div>}{t && <div className="text-[11px]" style={{ color: t.ok ? 'var(--good)' : 'var(--crit-soft)' }}>restore test {t.ok ? 'passed' : 'failed'} {ago(Date.parse(t.at) / 1000)} ago</div>}</td>
                      <td className="pr-2 font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>{g.jobs.map(j => j.id).join(', ') || '—'}</td>
                      <td className="pr-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>{g.last ? `${ago(g.last.time)} ago · ${g.last.count} kept · ${gib(g.last.size)}${g.last.verify === 'failed' ? ' · verify failed' : ''}` : '—'}</td>
                      <td className="whitespace-nowrap py-1">
                        <button type="button" className={vs.btn} onClick={() => setDlg({ clusterId: c.clusterId, mode: 'add', guests: [{ type: g.type === 'ct' ? 'lxc' : 'qemu', vmid: g.vmid, name: g.name }] })}>Add to job…</button>{' '}
                        {g.jobs.length > 0 && <><button type="button" className={vs.btn} onClick={() => setDlg({ clusterId: c.clusterId, mode: 'remove', guests: [{ type: g.type === 'ct' ? 'lxc' : 'qemu', vmid: g.vmid, name: g.name }] })}>Remove…</button>{' '}</>}
                        {g.last && <button type="button" className={vs.btn} onClick={() => setRestore({ c, g })}>Restore…</button>}
                      </td>
                    </tr>
                  )
                })}</tbody>
              </table></div>
              <details><summary className="cursor-pointer text-sm" style={{ color: 'var(--text-dim)' }}>{c.jobs.length} backup jobs</summary>
                <ul className="mt-1 text-sm" style={{ color: 'var(--text)' }}>{c.jobs.map(j => <li key={j.id} className="py-0.5"><span className="font-mono text-[12px]">{j.id}</span> · {j.schedule} · {j.mode} · to {j.storage}{j.targetsThisServer ? ' (this server)' : ''} · {j.all ? 'all guests' : j.pool ? `pool ${j.pool}` : `${j.guests} guest${j.guests === 1 ? '' : 's'}`}{j.enabled ? '' : ' · OFF'}{j.keep ? ` · keep ${j.keep}` : ''}{j.comment ? ` · ${j.comment}` : ''}</li>)}</ul></details>
              <TestSchedule serverId={serverId} c={c} />
            </div>
          )
        })}
      </Panel>

      <Panel title="Clearing and pruning" sub="orphaned backups, retention, and space">
        <p className="mb-2 text-sm" style={{ color: 'var(--text-soft)' }}>Deleting a backup frees its space only after garbage collection (<b>Clean up now</b> on a datastore card, or the server&apos;s own schedule). Protected backups are never deleted; unprotect one first, from its guest&apos;s Restore list.</p>
        {!manageStores.length && <Notice kind="info">Backup management is off. Turn it on under Settings to delete, prune and edit retention from here.</Notice>}
        {data && data.orphans.length > 0 ? (
          <div className="mb-3"><b className="text-sm" style={{ color: 'var(--warn-2)' }}>Orphaned backups: no such guest in the cluster</b>
            <ul>{data.orphans.map(o => <OrphanRow key={`${o.store}/${o.ns}/${o.type}/${o.id}`} serverId={serverId} o={o} onPreview={onPreview} />)}</ul>
            <small style={{ color: 'var(--text-dimmer)' }}>{data.orphanNote}</small></div>
        ) : data && <p className="mb-2 text-sm" style={{ color: 'var(--good)' }}>No orphaned backups.</p>}
        {manageStores.map(s => <Retention key={s} serverId={serverId} store={s} onNote={n => { setNote(n); if (n.ok) onChanged() }} />)}
      </Panel>

      {dlg && data && <BackupJobDialog clusterId={dlg.clusterId} server={serverId} guests={dlg.guests} mode={dlg.mode} onClose={() => setDlg(null)} onDone={() => { setSelected([]); void load(); onChanged() }} />}
      {restore && (() => {
        const grp = groups.find(x => x.type === restore.g.type && x.id === String(restore.g.vmid) && restore.c.storages.some(s => s.datastore === x.store && s.ns === x.ns))
        return <RestoreSheet serverId={serverId} cluster={restore.c} g={restore.g} store={grp?.store ?? restore.c.storages[0].datastore} ns={grp?.ns ?? restore.c.storages[0].ns} onClose={() => { setRestore(null); void load() }} />
      })()}
      {create && <CreateJob serverId={serverId} c={create} onClose={() => setCreate(null)} onDone={() => void load()} />}
    </>
  )
}
