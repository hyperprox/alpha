'use client'

// The Updates policy editor: a drawer with Guests, Nodes, Health warnings and Schedule. Every change is one confirmed,
// audited call to PUT /api/updates/policy/editor, which writes the policy file (comments kept, backup beside it).
// Removing a hold or the kernel pin on a protected node asks for the node's name to be typed first.

import { useCallback, useEffect, useState } from 'react'
import type { UpdatesGuest, UpdatesNode, UpdatesPolicyEditor, UpdatesPolicyOp } from '@hyperprox/types'
import { apiJson } from '@/lib/api'
import { styles } from '@/components/visual/kit'
import { Badge, Btn, ConfirmDialog, Notice, fmtTime } from './ui'

type Tab = 'guests' | 'nodes' | 'warnings' | 'schedule'
const TABS: { id: Tab; label: string }[] = [
  { id: 'guests', label: 'Guests' }, { id: 'nodes', label: 'Nodes' }, { id: 'warnings', label: 'Health warnings' }, { id: 'schedule', label: 'Schedule' },
]
const input = `${styles.input ?? ''} rounded border px-2 py-1 text-sm`

export function PolicyEditor({ guests, nodes, focusVmid, onClose, onChanged }: {
  guests: UpdatesGuest[]; nodes: UpdatesNode[]; focusVmid?: number | null; onClose: () => void; onChanged?: () => void
}) {
  const [view, setView] = useState<UpdatesPolicyEditor | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<Tab>(focusVmid ? 'guests' : 'guests')
  const [typed, setTyped] = useState<{ op: UpdatesPolicyOp; why: string; word: string } | null>(null)
  const [typedText, setTypedText] = useState('')

  const load = useCallback(async () => {
    const r = await apiJson<UpdatesPolicyEditor>('/api/updates/policy/editor')
    if (r.ok && r.body) { setView(r.body); setErr(null) } else setErr(r.error ?? 'The policy could not be read.')
  }, [])
  useEffect(() => { void load() }, [load])

  const save = async (op: UpdatesPolicyOp, typedWord?: string) => {
    if (!view) return
    setBusy(true); setMsg(null)
    const r = await apiJson<UpdatesPolicyEditor>('/api/updates/policy/editor', 'PUT', { op, etag: view.etag, ...(typedWord ? { typed: typedWord } : {}) })
    setBusy(false)
    if (r.ok && r.body) { setView(r.body); setErr(null); setTyped(null); setTypedText(''); setMsg('Saved. It applies to the next run; a backup of the old file was kept.'); onChanged?.(); return }
    if (r.code === 'typed_required') {
      const m = /Type (\S+) to confirm\.?$/.exec(r.error ?? '')
      setTyped({ op, why: (r.error ?? '').replace(/ Type \S+ to confirm\.?$/, ''), word: m?.[1] ?? '' }); setTypedText('')
      return
    }
    if (r.code === 'policy_changed') { await load(); setErr(r.error ?? 'The policy file changed. It has been reloaded: try again.'); return }
    setErr(r.error ?? 'That did not work.')
  }

  const policyOf = (vmid: number) => view?.guests.find(g => g.vmid === vmid)
  const ids = [...new Set([...guests.map(g => g.vmid), ...(view?.guests.map(g => g.vmid) ?? [])])].sort((a, b) => a - b)
  const nodeNames = [...new Set([...(view?.nodes.map(n => n.node) ?? []), ...nodes.map(n => n.node)])].sort()

  return (
    <div className="fixed inset-0 z-40 flex justify-end" style={{ background: 'var(--scrim)' }} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <aside role="dialog" aria-modal="true" aria-label="Updates policy" id="updates-policy"
             className="flex h-full w-full max-w-2xl flex-col overflow-hidden border-l" style={{ background: 'var(--surface-raised)', borderColor: 'var(--border-soft)' }}>
        <header className="flex items-center justify-between gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border-soft)' }}>
          <h2 className="font-display text-xl font-semibold" style={{ color: 'var(--text-bright)' }}>Updates policy</h2>
          <Btn small onClick={onClose} aria-label="Close the policy editor">Close</Btn>
        </header>
        <nav className="flex gap-1 border-b px-3 py-2" role="tablist" style={{ borderColor: 'var(--border-soft)' }}>
          {TABS.map(t => <Btn key={t.id} small kind={tab === t.id ? 'primary' : 'ghost'} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</Btn>)}
        </nav>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm" style={{ color: 'var(--text-soft)' }}>
          {err && <Notice tone="crit">{err}</Notice>}
          {msg && <Notice tone="info">{msg}</Notice>}
          {!view && !err && <p>Reading the policy…</p>}
          {view && tab === 'guests' && (
            <ul className="space-y-2" aria-label="Guests">
              {ids.map(vmid => {
                const inv = guests.find(g => g.vmid === vmid)
                const p = policyOf(vmid) ?? { vmid, excluded: false, updateWhileStopped: false, neverStart: false }
                return <GuestPolicyRow key={`${vmid}:${p.note ?? ''}:${p.excluded}`} vmid={vmid} name={inv?.name} type={inv?.type} running={inv?.running} p={p} focus={focusVmid === vmid} busy={busy} onSave={op => void save(op)} />
              })}
            </ul>
          )}
          {view && tab === 'nodes' && (
            <ul className="space-y-3" aria-label="Nodes">
              {nodeNames.map(n => <NodePolicyRow key={n} node={n} p={view.nodes.find(x => x.node === n)} busy={busy} onSave={(op, t) => void save(op, t)} />)}
            </ul>
          )}
          {view && tab === 'warnings' && <WarningsTab accepted={view.acceptedWarnings} busy={busy} onSave={codes => void save({ kind: 'warnings', accepted: codes })} />}
          {view && tab === 'schedule' && <ScheduleTab s={view.schedule} busy={busy} onSave={op => void save(op)} />}
        </div>
        <footer className="border-t px-4 py-2 font-mono text-xs" style={{ borderColor: 'var(--border-soft)', color: 'var(--text-muted)' }}>
          {view?.edited ? <>Last edited by {view.edited.by}, {fmtTime(view.edited.at)}: {view.edited.summary}</> : 'No edits made here yet.'}
          {view && <div style={{ opacity: 0.8 }}>{view.path}</div>}
        </footer>
      </aside>
      {typed && (
        <ConfirmDialog title="Type to confirm" onClose={() => setTyped(null)}>
          <p className="text-sm" style={{ color: 'var(--text-soft)' }}>{typed.why}</p>
          <label className="block text-sm">Type <b className="font-mono">{typed.word}</b> to go ahead
            <input className={`${input} mt-1 block w-full font-mono`} value={typedText} onChange={e => setTypedText(e.target.value)} aria-label={`Type ${typed.word} to confirm`} autoComplete="off" />
          </label>
          <div className="flex gap-2">
            <Btn kind="danger" disabled={busy || typedText !== typed.word} onClick={() => void save(typed.op, typedText)}>Make the change</Btn>
            <Btn onClick={() => setTyped(null)}>Cancel</Btn>
          </div>
        </ConfirmDialog>
      )}
    </div>
  )
}

function GuestPolicyRow({ vmid, name, type, running, p, focus, busy, onSave }: {
  vmid: number; name?: string; type?: 'lxc' | 'qemu'; running?: boolean
  p: UpdatesPolicyEditor['guests'][number]; focus: boolean; busy: boolean; onSave: (op: UpdatesPolicyOp) => void
}) {
  const [note, setNote] = useState(p.note ?? '')
  return (
    <li className="rounded-md border p-2" style={{ borderColor: focus ? 'var(--accent)' : 'var(--border-dim)' }} id={`policy-guest-${vmid}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span><b style={{ color: 'var(--text-bright)' }}>{name ?? `guest ${vmid}`}</b> <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>{type === 'qemu' ? 'vm' : 'ct'} {vmid}{running === false ? ' · stopped' : ''}</span></span>
        <label className="flex items-center gap-2">
          <span className="text-xs">{p.excluded ? 'Excluded' : 'Included'}</span>
          <input type="checkbox" role="switch" aria-label={`Include ${name ?? vmid} in updates`} checked={!p.excluded} disabled={busy} onChange={e => onSave({ kind: 'guest', vmid, include: e.target.checked })} />
        </label>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <label className="flex items-center gap-1" title="A run starts it, updates it, then shuts it down again">
          <input type="checkbox" checked={p.updateWhileStopped} disabled={busy || p.neverStart} onChange={e => onSave({ kind: 'guest', vmid, updateWhileStopped: e.target.checked })} />
          Update while stopped: start it, update, then shut it down again
        </label>
        <label className="flex items-center gap-1" title="Updates never starts this guest, whatever else is set">
          <input type="checkbox" checked={p.neverStart} disabled={busy} onChange={e => onSave({ kind: 'guest', vmid, neverStart: e.target.checked })} />
          Never start
        </label>
      </div>
      <div className="mt-1 flex gap-2">
        <input className={`${input} min-w-0 flex-1`} value={note} maxLength={300} placeholder="Reason note (optional)" aria-label={`Note for ${name ?? vmid}`} onChange={e => setNote(e.target.value)} />
        <Btn small disabled={busy || note === (p.note ?? '')} onClick={() => onSave({ kind: 'guest', vmid, note: note.trim() || null })}>Save note</Btn>
      </div>
    </li>
  )
}

function NodePolicyRow({ node, p, busy, onSave }: {
  node: string; p?: UpdatesPolicyEditor['nodes'][number]; busy: boolean; onSave: (op: UpdatesPolicyOp, typed?: string) => void
}) {
  const [hold, setHold] = useState('')
  const [pin, setPin] = useState('')
  const holds = p?.requireHolds ?? []
  return (
    <li className="rounded-md border p-2" style={{ borderColor: 'var(--border-dim)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <b style={{ color: 'var(--text-bright)' }}>{node}</b>
        {p?.protected && <Badge tone="warn" title="Its holds and kernel pin are protected: removing them asks you to type the node's name">protected</Badge>}
        <label className="ml-auto flex items-center gap-2 text-xs">Packages
          <select className={input} value={p?.upgrade ?? 'upgrade'} disabled={busy} aria-label={`Upgrade mode for ${node}`} onChange={e => onSave({ kind: 'node', node, upgrade: e.target.value as 'upgrade' | 'dist-upgrade' })}>
            <option value="upgrade">upgrade only</option>
            <option value="dist-upgrade">full (dist-upgrade)</option>
          </select>
        </label>
      </div>
      <div className="mt-2 text-xs">Kernel pin: {p?.requirePin ? <><span className="font-mono">{p.requirePin}</span>{' '}
        <Btn small disabled={busy} onClick={() => onSave({ kind: 'node', node, requirePin: null })}>Remove</Btn></> : <>none required{' '}
        <input className={`${input} w-40 font-mono`} value={pin} placeholder="6.8.12-1-pve" aria-label={`Required kernel pin for ${node}`} onChange={e => setPin(e.target.value)} />{' '}
        <Btn small disabled={busy || !pin.trim()} onClick={() => { onSave({ kind: 'node', node, requirePin: pin.trim() }); setPin('') }}>Require</Btn></>}
      </div>
      <div className="mt-2 text-xs">Package holds required:
        <ul className="mt-1 flex flex-wrap gap-1">
          {holds.length === 0 && <li style={{ color: 'var(--text-muted)' }}>none</li>}
          {holds.map(h => (
            <li key={h} className="flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono" style={{ borderColor: 'var(--border-dim)' }}>{h}
              <button type="button" aria-label={`Remove the hold on ${h}`} disabled={busy} onClick={() => onSave({ kind: 'node', node, removeHold: h })}>×</button>
            </li>
          ))}
        </ul>
        <div className="mt-1 flex gap-2">
          <input className={`${input} w-56 font-mono`} value={hold} placeholder="proxmox-kernel-6.8" aria-label={`Add a required hold on ${node}`} onChange={e => setHold(e.target.value)} />
          <Btn small disabled={busy || !hold.trim()} onClick={() => { onSave({ kind: 'node', node, addHold: hold.trim() }); setHold('') }}>Add hold</Btn>
        </div>
      </div>
      <label className="mt-2 flex items-center gap-2 text-xs">
        <input type="checkbox" checked={Boolean(p?.protected)} disabled={busy || holds.length > 0 || Boolean(p?.requirePin)} onChange={e => onSave({ kind: 'node', node, protected: e.target.checked })} />
        Mark protected (a node with holds or a pin always is)
      </label>
    </li>
  )
}

function WarningsTab({ accepted, busy, onSave }: { accepted: string[]; busy: boolean; onSave: (codes: string[]) => void }) {
  const [code, setCode] = useState('')
  const valid = /^[A-Z0-9_]+$/.test(code) && code !== 'OSDMAP_FLAGS'
  return (
    <div className="space-y-2">
      <p className="text-xs">A run does not stop for these Ceph health warnings. OSDMAP_FLAGS can never be accepted.</p>
      <ul className="space-y-1" aria-label="Accepted health warnings">
        {accepted.length === 0 && <li style={{ color: 'var(--text-muted)' }}>None accepted.</li>}
        {accepted.map(c => (
          <li key={c} className="flex items-center justify-between rounded border px-2 py-1 font-mono text-xs" style={{ borderColor: 'var(--border-dim)' }}>{c}
            <Btn small disabled={busy} onClick={() => onSave(accepted.filter(x => x !== c))} aria-label={`Stop accepting ${c}`}>Remove</Btn>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input className={`${input} font-mono`} value={code} placeholder="POOL_NO_REDUNDANCY" aria-label="Ceph health code to accept" onChange={e => setCode(e.target.value.toUpperCase())} />
        <Btn small disabled={busy || !valid || accepted.includes(code)} onClick={() => { onSave([...accepted, code]); setCode('') }}>Accept</Btn>
      </div>
    </div>
  )
}

function ScheduleTab({ s, busy, onSave }: { s: UpdatesPolicyEditor['schedule']; busy: boolean; onSave: (op: UpdatesPolicyOp) => void }) {
  const [enabled, setEnabled] = useState(s.enabled)
  const [cron, setCron] = useState(s.cron)
  const [hours, setHours] = useState(String(s.windowHours))
  return (
    <form className="space-y-2" aria-label="Schedule" onSubmit={e => { e.preventDefault(); onSave({ kind: 'schedule', enabled, cron: cron.trim(), windowHours: Number(hours) }) }}>
      <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Scheduled runs on</label>
      <label className="block">When (cron)<input className={`${input} mt-1 block w-full font-mono`} value={cron} onChange={e => setCron(e.target.value)} /></label>
      <label className="block">Window (hours)<input className={`${input} mt-1 block w-24`} type="number" min={1} max={48} value={hours} onChange={e => setHours(e.target.value)} /></label>
      <Btn kind="primary" type="submit" disabled={busy || !(Number(hours) > 0)}>Save schedule</Btn>
    </form>
  )
}
