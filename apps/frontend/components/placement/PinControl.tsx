'use client'

// A guest's placement pin: keep it on a node, never move it, avoid some nodes, or prefer some. A pin only narrows
// where a balancing plan may put the guest; the plan says "pinned by you" for it. Admin; saved and audited.

import { useState } from 'react'
import { apiJson } from '@/lib/api'

// Plain buttons, so this renders without the page kit.
function Btn({ small, kind, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { small?: boolean; kind?: 'primary' }) {
  return <button type="button" {...p} className={`rounded px-2.5 ${small ? 'py-1 text-xs' : 'py-1.5 text-sm'}`}
    style={{ border: '1px solid var(--border-strong)', background: kind === 'primary' ? 'var(--hx-accent)' : 'transparent', color: kind === 'primary' ? 'var(--accent-ink)' : 'var(--text-soft)', opacity: p.disabled ? 0.5 : 1 }} />
}
import type { GuestPin, PinMode } from './types'

const MODES: Array<[PinMode, string]> = [['keep', 'Keep on this node'], ['never', 'Never move'], ['avoid', 'Avoid these nodes'], ['prefer', 'Prefer these nodes']]

export function pinWords(p: GuestPin): string {
  return p.mode === 'never' ? 'Never moved' : p.mode === 'keep' ? `Kept on ${p.nodes[0]}` : p.mode === 'avoid' ? `Avoids ${p.nodes.join(', ')}` : `Prefers ${p.nodes.join(', ')}`
}

export function PinControl({ type, vmid, node, nodes, pin, admin, onSaved }: {
  type: string; vmid: number; node: string; nodes: string[]; pin: GuestPin | undefined; admin: boolean; onSaved: () => void
}) {
  const [mode, setMode] = useState<PinMode>(pin?.mode ?? 'keep')
  const [picked, setPicked] = useState<string[]>(pin?.nodes ?? [])
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const url = `/api/placement/guests/${type}/${vmid}/pin`
  const effective = mode === 'keep' ? [node] : mode === 'never' ? [] : picked
  const save = async () => {
    setBusy(true); setMsg('')
    const r = await apiJson(url, 'PUT', { mode, nodes: effective })
    setBusy(false)
    if (r.ok) onSaved(); else setMsg(r.error ?? 'Not saved.')
  }
  const clear = async () => { setBusy(true); const r = await apiJson(url, 'DELETE'); setBusy(false); if (r.ok) onSaved(); else setMsg(r.error ?? 'Not cleared.') }
  return (
    <div className="space-y-2 rounded-lg border p-2.5" style={{ borderColor: 'var(--hx-line)' }} data-testid="pin-control">
      <p className="text-sm" style={{ color: 'var(--text-soft)' }}>
        <b style={{ color: 'var(--text-bright)' }}>Placement pin</b>: {pin ? pinWords(pin) : 'none. Balancing may move this guest.'}
      </p>
      {admin && (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pin type">
            {MODES.map(([m, w]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className="rounded px-2 py-1 text-xs"
                style={{ border: '1px solid var(--border-strong)', background: mode === m ? 'var(--hx-accent)' : 'transparent', color: mode === m ? 'var(--accent-ink)' : 'var(--text-soft)' }}>{w}</button>
            ))}
          </div>
          {(mode === 'avoid' || mode === 'prefer') && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Nodes">
              {nodes.filter(n => mode === 'prefer' || n !== node).map(n => (
                <button key={n} type="button" aria-pressed={picked.includes(n)} onClick={() => setPicked(p => (p.includes(n) ? p.filter(x => x !== n) : [...p, n]))} className="rounded px-2 py-1 text-xs"
                  style={{ border: '1px solid var(--border-strong)', background: picked.includes(n) ? 'var(--hx-accent)' : 'transparent', color: picked.includes(n) ? 'var(--accent-ink)' : 'var(--text-soft)' }}>{n}</button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Btn small kind="primary" disabled={busy || ((mode === 'avoid' || mode === 'prefer') && !picked.length)} onClick={save}>{mode === 'keep' ? `Keep on ${node}` : 'Save pin'}</Btn>
            {pin && <Btn small disabled={busy} onClick={clear}>Clear pin</Btn>}
          </div>
        </>
      )}
      {msg && <p className="text-sm" role="alert" style={{ color: 'var(--warn)' }}>{msg}</p>}
    </div>
  )
}
