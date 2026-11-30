'use client'

// One guest: live stats and every existing action (power with HA awareness, HA state, migrate, delete),
// the config editor, network, GPU and devices, snapshots, console, history with revert, and the VPN slot.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useFocusTrap } from '@/lib/focus-trap'
import { useRouter } from 'next/navigation'
import { apiJson } from '@/lib/api'
import { isUpid, taskWords, upidNode, waitForTask, type TaskStatus } from '@/lib/pve-task'
import { formatBytes, formatUptime } from '@/lib/utils'
import { ReconfirmModal } from '@/components/vault/ReconfirmModal'
import { GhostButton, Modal, Notice, PrimaryButton, BusyNote, INPUT, LABEL } from '@/components/vault/ui'
import { hasBindMount } from '@/lib/guest-mounts'
import { ConfigEditor, NetworkEditor, Section } from './ConfigEditor'
import { GpuPanel } from './GpuPanel'
import { PreviewDialog } from './PreviewDialog'
import { GUEST_TABS } from './tabs'
import { MiniBar, StatusDot, TypeBadge, VpnBadge, GpuBadge } from './GuestList'
import { gpath, type GuestRow, type GuestView, type HistoryItem } from './types'
import { HaPanel } from '@/components/ha'
import { CreateWizard } from '@/components/templates/CreateWizard'

export function GuestDrawer({ row, nodes, canOperate, canAdmin, onClose, onRefresh, onDelete, remote = false }: {
  row: GuestRow; nodes: Array<{ node: string; status: string }>; canOperate: boolean; canAdmin: boolean
  onClose: () => void; onRefresh: () => void
  /** Delete goes through the page's one delete dialog (typed name, cleaning up what HyperProx kept, the proxy host and DNS name). */
  onDelete?: (row: GuestRow) => void
  /**
   * The guest is on a remote cluster (Command center). The console opens the Terminal, which knows home guests
   * only, and HA and VPN are home features: those tabs are left out rather than pointing at a home guest with
   * the same ID.
   */
  remote?: boolean
}) {
  const REMOTE_HIDDEN = new Set(['console', 'ha', 'vpn'])
  const tabs = GUEST_TABS.filter(t => (!t.when || t.when(row, { canOperate, canAdmin })) && !(remote && REMOTE_HIDDEN.has(t.id)))
  const [tab, setTab] = useState(tabs[0].id)
  const [view, setView] = useState<GuestView | null>(null)
  const [viewErr, setViewErr] = useState<string | null>(null)
  const g = { node: row.node, type: row.type, vmid: row.vmid }

  const loadView = useCallback(async () => {
    const r = await apiJson<{ data: GuestView }>(gpath(g))
    if (r.ok) { setView(r.body!.data); setViewErr(null) }
    else {
      setViewErr(r.error ?? 'Could not read the config')
      // The guest may have moved (a migration): re-read the list, which gives this drawer the node it is on now.
      if (r.status >= 500 || r.status === 404) onRefresh()
    }
  }, [row.node, row.type, row.vmid])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadView() }, [loadView])
  // A modal drawer: Escape closes it, Tab stays inside it, focus goes back where it was (lib/focus-trap.ts).
  const box = useRef<HTMLDivElement>(null)
  useFocusTrap(box, onClose)
  const saved = () => { void loadView(); onRefresh() }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ background: 'var(--scrim)' }} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={row.name} tabIndex={-1} className="h-full w-full sm:max-w-3xl flex flex-col border-l" style={{ background: 'var(--surface-raised)', borderColor: 'var(--border-soft)' }}>
        <div className="px-4 sm:px-5 pt-4 pb-2 border-b" style={{ borderColor: 'var(--border-dim)' }}>
          <div className="flex items-center gap-2">
            <StatusDot status={row.status} />
            <h2 className="font-display font-semibold truncate" style={{ fontSize: 24, color: 'var(--text-bright)' }}>{row.name}</h2>
            <button onClick={onClose} aria-label="Close" className="ml-auto" style={{ color: 'var(--text-dimmer)', fontSize: 20 }}>✕</button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <TypeBadge type={row.type} />
            <span className="font-mono text-xs" style={{ color: 'var(--text-dimmer)' }}>#{row.vmid} · {row.node}{row.ip ? ` · ${row.ip}` : ''}</span>
            {row.ha.managed && <span className="font-mono text-[10px] rounded px-1.5" style={{ color: 'var(--violet)', border: '1px solid color-mix(in srgb, var(--violet) 35%, transparent)' }}>HA {row.ha.state}</span>}
            <GpuBadge row={row} />
            <VpnBadge vpn={row.vpn} />
            {view?.pending.keys.length ? <span className="font-mono text-[10px] rounded px-1.5" style={{ color: 'var(--warn-2)', border: '1px solid color-mix(in srgb, var(--warn) 35%, transparent)' }}>pending restart</span> : null}
          </div>
          <div className="flex gap-1 mt-3 overflow-x-auto -mx-1 px-1" role="tablist">
            {tabs.map(t => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className="px-3 py-2 text-sm whitespace-nowrap"
                style={{ borderBottom: `2px solid ${tab === t.id ? 'var(--accent)' : 'transparent'}`, color: tab === t.id ? 'var(--accent)' : 'var(--text-dim)' }}>{t.label}</button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4">
          {viewErr && tab !== 'overview' && <Notice kind="error">{viewErr}</Notice>}
          {tab === 'overview' && <OverviewTab row={row} view={view} nodes={nodes} canOperate={canOperate} canAdmin={canAdmin} onRefresh={saved} onClose={onClose} onDelete={onDelete} />}
          {tab === 'config' && (view ? <ConfigEditor key={view.digest} view={view} canEdit={canAdmin} onSaved={saved} /> : <BusyNote>Reading the config…</BusyNote>)}
          {tab === 'network' && (view ? <NetworkEditor view={view} canEdit={canAdmin} onSaved={saved} /> : <BusyNote>Reading the config…</BusyNote>)}
          {tab === 'devices' && (view ? <GpuPanel view={view} nodes={nodes.map(n => n.node)} canEdit={canAdmin} onSaved={saved} /> : <BusyNote>Reading the config…</BusyNote>)}
          {tab === 'ha' && <HaPanel type={row.type} vmid={row.vmid} onChanged={saved} />}
          {tab === 'snapshots' && <SnapshotsTab row={row} config={view?.config ?? null} canAdmin={canAdmin} onRefresh={onRefresh} />}
          {tab === 'console' && <ConsoleTab row={row} />}
          {tab === 'history' && view && <HistoryTab view={view} canAdmin={canAdmin} onSaved={saved} />}
          {tab === 'vpn' && <VpnTab row={row} />}
        </div>
      </div>
    </div>
  )
}

// ── overview: live stats and actions ─────────────────────────────────────────

function OverviewTab({ row, view, nodes, canOperate, canAdmin, onRefresh, onClose, onDelete }: {
  onDelete?: (row: GuestRow) => void
  row: GuestRow; view: GuestView | null; nodes: Array<{ node: string; status: string }>; canOperate: boolean; canAdmin: boolean; onRefresh: () => void; onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [reconfirm, setReconfirm] = useState<null | (() => void)>(null)
  const [target, setTarget] = useState('')
  const [restart, setRestart] = useState(false)
  const [clone, setClone] = useState(false)
  const running = row.status === 'running'
  const [ask, setAsk] = useState<Ask | null>(null)
  const sid = `${row.type === 'qemu' ? 'vm' : 'ct'}:${row.vmid}`

  const call = async (label: string, path: string, method: string, body?: unknown, after?: () => void) => {
    setBusy(true); setMsg(null)
    const r = await apiJson<{ data?: unknown }>(path, method, body)
    if (r.status === 403 && r.code === 'reconfirm_required') { setBusy(false); setReconfirm(() => () => void call(label, path, method, body, after)); return }
    if (!r.ok) { setBusy(false); setMsg({ kind: 'error', text: r.error ?? `${label} failed` }); return }
    // An action answers with its Proxmox task: "done" only once that task has stopped, then the list is read
    // again (a migration used to say done at 3 s of 10, with the old node still shown).
    const upid = r.body?.data
    if (isUpid(upid)) {
      setMsg({ kind: 'info', text: taskWords(label, null) })
      const o = await waitForTask(() => readTask(upid))
      setMsg({ kind: o.ok ? 'info' : 'error', text: taskWords(label, o) })
    } else setMsg({ kind: 'info', text: `${label}: done` })
    setBusy(false)
    onRefresh(); after?.()
  }
  const power = (a: string) => call(a, `/api/infra/vms/${row.node}/${row.vmid}/${row.type}/${a}`, 'POST')
  const ha = (state: string) => call(`HA ${state}`, `/api/infra/ha/${encodeURIComponent(sid)}`, 'PUT', { state })
  const cpuPct = running ? Math.round(row.cpu * 100) : 0

  return (
    <div className="space-y-6">
      {reconfirm && <ReconfirmModal onClose={() => setReconfirm(null)} onDone={() => { const f = reconfirm; setReconfirm(null); f() }} />}
      {ask && <AskModal ask={ask} onClose={() => setAsk(null)} />}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          ['CPU', `${cpuPct}% of ${row.maxcpu} core${row.maxcpu === 1 ? '' : 's'}`, cpuPct],
          ['Memory', `${formatBytes(row.mem)} / ${formatBytes(row.maxmem)}`, row.maxmem ? Math.round(row.mem / row.maxmem * 100) : 0],
          ['Disk', row.maxdisk ? `${row.disk ? formatBytes(row.disk) + ' / ' : ''}${formatBytes(row.maxdisk)}` : '—', row.maxdisk && row.disk ? Math.round(row.disk / row.maxdisk * 100) : 0],
          ['Uptime', row.uptime ? formatUptime(row.uptime) : '—', null],
        ].map(([l, v, p]) => (
          <div key={l as string} className="rounded-md border p-3" style={{ borderColor: 'var(--border-dim)', background: 'var(--ground-deep)' }}>
            <div className="font-mono uppercase" style={{ fontSize: 10, letterSpacing: '0.14em', color: 'var(--text-dimmer)' }}>{l}</div>
            <div className="text-sm mt-1" style={{ color: 'var(--text-bright)' }}>{v}</div>
            {p !== null && <div className="mt-2"><MiniBar pct={p as number} muted={l === 'Memory' && row.type === 'qemu'} /></div>}
          </div>
        ))}
      </div>
      {row.type === 'qemu' && <p className="text-[11px]" style={{ color: 'var(--text-dimmer)' }}>A VM’s memory figure counts the guest’s page cache, so it sits near the ceiling on a healthy machine.</p>}

      {view && view.pending.keys.length > 0 && (
        <Notice kind="warn">Applies on next restart: <span className="font-mono">{view.pending.keys.join(', ')}</span>{canAdmin && running && <> · <button className="underline" onClick={() => setRestart(true)}>Restart now</button></>}</Notice>
      )}
      {restart && view && <PreviewDialog guest={view.guest} change={{ kind: 'restart' }} title={`Restart ${row.name}`} onClose={() => setRestart(false)} onApplied={onRefresh} />}

      {canOperate && !row.template && (
        <Section title="Power" note={row.ha.managed ? 'HA-managed: start and stop go through HA state, never a direct stop and start (HA would fight it).' : undefined}>
          <div className="flex flex-wrap gap-2">
            {row.ha.managed ? (<>
              {canAdmin && row.ha.state !== 'started' && <PrimaryButton style={{ height: 36 }} disabled={busy} onClick={() => ha('started')}>Start (HA)</PrimaryButton>}
              {canAdmin && row.ha.state === 'started' && <GhostButton style={{ height: 36 }} disabled={busy} onClick={() => ha('stopped')}>Stop (HA)</GhostButton>}
              {canAdmin && running && <GhostButton style={{ height: 36 }} disabled={busy} onClick={() => setRestart(true)}>Restart (HA)</GhostButton>}
              {canAdmin && row.ha.state !== 'disabled' && <GhostButton style={{ height: 36 }} disabled={busy} onClick={() => ha('disabled')}>Disable HA</GhostButton>}
              {!canAdmin && <p className="text-sm" style={{ color: 'var(--text-dimmer)' }}>Changing an HA guest’s state needs the admin role.</p>}
            </>) : running ? (<>
              <GhostButton style={{ height: 36 }} disabled={busy} onClick={() => power('shutdown')}>Shut down</GhostButton>
              <GhostButton style={{ height: 36 }} disabled={busy} onClick={() => power('reboot')}>Reboot</GhostButton>
              <GhostButton style={{ height: 36, color: 'var(--crit-soft)' }} disabled={busy} onClick={() => power('stop')}>Stop (hard)</GhostButton>
            </>) : <PrimaryButton style={{ height: 36 }} disabled={busy} onClick={() => power('start')}>Start</PrimaryButton>}
          </div>
        </Section>
      )}

      {canAdmin && !row.template && (
        <Section title="Migrate">
          <div className="flex gap-2 flex-wrap">
            <select style={{ ...INPUT, width: 'auto', minWidth: 180 }} value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">Target node…</option>
              {nodes.filter(n => n.node !== row.node && n.status === 'online').map(n => <option key={n.node} value={n.node}>{n.node}</option>)}
            </select>
            <GhostButton style={{ height: 42 }} disabled={!target || busy} onClick={() => {
              const go = () => call('Migration', `/api/infra/vms/${row.node}/${row.vmid}/${row.type}/migrate`, 'POST', { target })
              // A running container is stopped, moved and started again: say so before it happens.
              if (running && row.type === 'lxc') setAsk({ title: `Migrate ${row.name} to ${target}?`, text: `${row.name} is running. A container migrates with a restart: it stops here and starts again on ${target}, so whatever it serves is down for that time.`, go: () => void go(), label: 'Migrate' })
              else void go()
            }}>Migrate to {target || '…'}</GhostButton>
          </div>
          <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>{row.type === 'qemu' ? 'Live migration: the VM keeps running.' : (running ? 'This container is running: it will be restarted on the target node. A plain bind mount blocks migration.' : 'A container migrates with a restart. A plain bind mount blocks it.')}</p>
        </Section>
      )}

      {canAdmin && row.type === 'qemu' && (
        <Section title="Template" note={row.template ? 'A template is never started. Clone it to make a new VM.' : 'Turn this VM into a template to clone new VMs from it.'}>
          {row.template
            ? <PrimaryButton style={{ height: 36 }} disabled={busy} onClick={() => setClone(true)}>Clone…</PrimaryButton>
            : <GhostButton style={{ height: 36 }} disabled={busy || running || row.ha.managed} onClick={() => setAsk({ title: `Convert ${row.name} to a template?`, text: 'This is one way. A template can be cloned but never started again, and this VM stops being a normal machine. Disks, settings and cloud-init stay as they are.', label: 'Convert to template', go: () => void call('Convert to template', '/api/templates/vm/convert', 'POST', { vmid: row.vmid }) })}>Convert to template…</GhostButton>}
          {!row.template && running && <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>Shut it down first.</p>}
          {!row.template && !running && row.ha.managed && <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>Remove it from HA first.</p>}
        </Section>
      )}
      {clone && <CreateWizard kind="vm" source={String(row.vmid)} sourceName={row.name} onClose={() => { setClone(false); onRefresh() }} />}

      {canAdmin && (
        <Section title="Danger zone">
          <GhostButton style={{ height: 36, color: 'var(--crit-soft)' }} disabled={busy || running || row.ha.managed || !onDelete} onClick={() => onDelete?.(row)}>Delete {row.type === 'lxc' ? 'container' : 'VM'}…</GhostButton>
          {running && <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>Stop it before deleting.</p>}
          {!running && row.ha.managed && <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>Remove it from HA before deleting.</p>}
        </Section>
      )}
    </div>
  )
}

/** A confirmation in the app's own dialog (never the browser's confirm()). */
interface Ask { title: string; text: string; label: string; go: () => void | Promise<void> }
function AskModal({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  return (
    <Modal title={ask.title} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: 'var(--text-soft)' }}>{ask.text}</p>
        <div className="flex gap-2 justify-end">
          <GhostButton type="button" onClick={onClose}>Cancel</GhostButton>
          <PrimaryButton type="button" onClick={() => { onClose(); void ask.go() }}>{ask.label}</PrimaryButton>
        </div>
      </div>
    </Modal>
  )
}

/** One Proxmox task's state, through the API (routes/infrastructure.ts GET /tasks/:node/:upid). */
async function readTask(upid: string): Promise<TaskStatus | null> {
  const node = upidNode(upid)
  if (!node) return null
  const r = await apiJson<{ data: TaskStatus }>(`/api/infra/tasks/${encodeURIComponent(node)}/${encodeURIComponent(upid)}`)
  return r.ok ? r.body!.data : null
}

// ── snapshots ────────────────────────────────────────────────────────────────

function SnapshotsTab({ row, config, canAdmin, onRefresh }: { row: GuestRow; config: Record<string, any> | null; canAdmin: boolean; onRefresh: () => void }) {
  const [snaps, setSnaps] = useState<any[] | null>(null)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const base = `/api/infra/vms/${row.node}/${row.vmid}/${row.type}/snapshots`
  const load = useCallback(async () => { const r = await apiJson<{ data: any[] }>(base); setSnaps(r.ok ? (r.body!.data ?? []).filter((s: any) => s.name !== 'current') : []); if (!r.ok) setMsg(r.error ?? null) }, [base])
  useEffect(() => { void load() }, [load])
  const [busy, setBusy] = useState(false)
  /** Set after a rollback stopped a guest that was running: offers to start it again. */
  const [restartAfter, setRestartAfter] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const act = async (label: string, path: string, method: string, body?: unknown): Promise<boolean> => {
    setBusy(true); setRestartAfter(false)
    const r = await apiJson<{ data?: unknown }>(path, method, body)
    if (!r.ok) { setBusy(false); setMsg(r.error ?? `${label} failed`); return false }
    // Wait for the snapshot task itself, then read the list: refreshing on a timer showed a deleted one still there.
    let ok = true
    const upid = r.body?.data
    if (isUpid(upid)) {
      setMsg(taskWords(label, null))
      const o = await waitForTask(() => readTask(upid))
      ok = o.ok
      setMsg(taskWords(label, o))
    } else setMsg(`${label}: done`)
    setBusy(false)
    await load(); onRefresh()
    return ok
  }
  const rollback = async (snap: string) => {
    const running = row.status === 'running'
    // A rollback stops a running guest (a container always; a VM unless the snapshot holds its memory).
    const warn = running ? ` ${row.name} is running: the rollback stops it, and it stays stopped. You can start it again afterwards.` : ''
    setAsk({ title: `Roll ${row.name} back to ${snap}?`, text: `Everything since that snapshot is lost.${warn}`, label: 'Roll back', go: async () => {
      const ok = await act('Rollback', `${base}/${encodeURIComponent(snap)}/rollback`, 'POST')
      if (ok && running) setRestartAfter(true)
    } })
  }
  const startAgain = async () => {
    setRestartAfter(false)
    await act('Start', `/api/infra/vms/${row.node}/${row.vmid}/${row.type}/start`, 'POST')
  }
  return (
    <div className="space-y-3">
      {ask && <AskModal ask={ask} onClose={() => setAsk(null)} />}
      {msg && <Notice kind="info">{msg}</Notice>}
      {restartAfter && canAdmin && <Notice kind="warn">{row.name} was running before the rollback and is stopped now. <PrimaryButton style={{ height: 30 }} disabled={busy} onClick={() => void startAgain()}>Start it again</PrimaryButton></Notice>}
      {canAdmin && <div className="flex gap-2"><input style={INPUT} value={name} placeholder="snapshot name" onChange={e => setName(e.target.value)} /><PrimaryButton disabled={busy || !name.trim()} onClick={() => { void act('Snapshot', base, 'POST', { name }); setName('') }}>Create</PrimaryButton></div>}
      {snaps === null ? <BusyNote>Reading snapshots…</BusyNote> : snaps.length === 0 ? <p className="text-sm" style={{ color: 'var(--text-dimmer)' }}>No snapshots.{hasBindMount(config) ? ' This guest has a bind mount, so Proxmox cannot snapshot it.' : ''}</p> : snaps.map(s => (
        <div key={s.name} className="flex items-center gap-2 flex-wrap rounded-md border p-3" style={{ borderColor: 'var(--border-dim)', background: 'var(--ground-deep)' }}>
          <div className="min-w-0 flex-1"><div className="font-mono text-sm" style={{ color: 'var(--text-bright)' }}>{s.name}</div>
            <div className="text-xs" style={{ color: 'var(--text-dimmer)' }}>{s.snaptime ? new Date(s.snaptime * 1000).toLocaleString() : ''}{s.description ? ` · ${s.description}` : ''}</div></div>
          {canAdmin && <><GhostButton style={{ height: 32 }} disabled={busy} onClick={() => void rollback(s.name)}>Rollback</GhostButton>
            <GhostButton style={{ height: 32, color: 'var(--crit-soft)' }} disabled={busy} onClick={() => setAsk({ title: `Delete the snapshot ${s.name}?`, text: `You will not be able to roll ${row.name} back to it.`, label: 'Delete', go: () => void act('Delete', `${base}/${encodeURIComponent(s.name)}`, 'DELETE') })}>Delete</GhostButton></>}
        </div>
      ))}
    </div>
  )
}

function ConsoleTab({ row }: { row: GuestRow }) {
  const router = useRouter()
  return (
    <div className="space-y-3">
      <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Opens a pane on the Terminal page: it reconnects, keeps scrollback, and survives closing the tab.</p>
      <PrimaryButton onClick={() => router.push(`/terminal?open=${row.type}-${row.vmid}`)}>Open console</PrimaryButton>
    </div>
  )
}

// ── history and revert ───────────────────────────────────────────────────────

function HistoryTab({ view, canAdmin, onSaved }: { view: GuestView; canAdmin: boolean; onSaved: () => void }) {
  const [rows, setRows] = useState<HistoryItem[] | null>(null)
  const [revert, setRevert] = useState<null | { id: string; which: 'before' | 'after' }>(null)
  useEffect(() => { apiJson<{ data: HistoryItem[] }>(`${gpath(view.guest)}/history`).then(r => setRows(r.ok ? r.body!.data : [])) }, [view])
  if (rows === null) return <BusyNote>Reading history…</BusyNote>
  return (
    <div className="space-y-2">
      <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>Every change HyperProx made to this guest, with the config before and after it. Reverting is itself a previewed, digest-checked change.</p>
      {rows.length === 0 && <p className="text-sm" style={{ color: 'var(--text-dimmer)' }}>No changes made through HyperProx yet.</p>}
      {rows.map(r => (
        <div key={r.id} className="rounded-md border p-3 space-y-1" style={{ borderColor: 'var(--border-dim)', background: 'var(--ground-deep)' }}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm" style={{ color: 'var(--text-bright)' }}>{new Date(r.createdAt).toLocaleString()}</span>
            <span className="text-xs" style={{ color: 'var(--text-dimmer)' }}>{r.actor}</span>
            {r.tag && <span className="font-mono text-[10px] rounded px-1.5" style={{ color: 'var(--accent)', border: '1px solid var(--border-dim)' }}>{r.tag}</span>}
            <span className="font-mono text-[10px]" style={{ color: r.outcome === 'ok' ? 'var(--good)' : 'var(--crit-soft)' }}>{r.outcome}</span>
            {canAdmin && r.kind !== 'restart' && <div className="ml-auto flex gap-2">
              <GhostButton style={{ height: 30 }} onClick={() => setRevert({ id: r.id, which: 'before' })}>Revert this change</GhostButton>
              {r.outcome === 'ok' && <GhostButton style={{ height: 30 }} onClick={() => setRevert({ id: r.id, which: 'after' })}>Return to this version</GhostButton>}
            </div>}
          </div>
          <ul className="text-[13px]" style={{ color: 'var(--text-muted)' }}>{r.changes.map((c, i) => <li key={i}>· {c.words}</li>)}</ul>
          {r.problems.map((p, i) => <p key={i} className="text-[12px]" style={{ color: 'var(--crit-soft)' }}>{p}</p>)}
        </div>
      ))}
      {revert && <PreviewDialog guest={view.guest} change={{ kind: 'revert', historyId: revert.id, which: revert.which }} title={revert.which === 'before' ? 'Revert this change' : 'Return to this version'} onClose={() => setRevert(null)} onApplied={onSaved} />}
    </div>
  )
}

function VpnTab({ row }: { row: GuestRow }) {
  const v = row.vpn
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><VpnBadge vpn={v} always /></div>
      {v.state === 'not-available' && <p className="text-sm" style={{ color: 'var(--text-muted)' }}>No VPN service is set up in HyperProx yet. When remote access is configured, this tab shows whether {row.name} is on the VPN, its address there and when it was last seen. <a href="/vpn" style={{ color: 'var(--accent)' }}>Open VPN</a></p>}
      {v.state !== 'not-available' && (
        <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
          {[['Provider', v.provider], ['State', v.state], ['VPN address', v.address], ['VPN name', v.hostname], ['Last seen', v.lastSeen && new Date(v.lastSeen).toLocaleString()]].filter(([, x]) => x).flatMap(([k, x]) => [
            <dt key={`k${k}`} style={{ color: 'var(--text-dimmer)' }}>{k}</dt>, <dd key={`v${k}`} style={{ color: 'var(--text-bright)' }}>{x}</dd>,
          ])}
        </dl>
      )}
      {v.detail && <p className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>{v.detail}</p>}
    </div>
  )
}
