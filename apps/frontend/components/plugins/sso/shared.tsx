'use client'

// =============================================================================
//  HyperProx — parts the LLDAP, Authelia and Authentik pages share
//
//  Avatar rings, group chips, a day's sign-in bar, a card per problem with its fix button, the add-person form and the
//  "Use as HyperProx's sign-in" panel (the owner's act: the server asks for the master password, and a single sign-on
//  session is told plainly that it cannot).
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Icon, Pill, styles as vs } from '@/components/visual/kit'
import { Notice } from '@/components/vault/ui'
import { ReconfirmModal } from '@/components/vault/ReconfirmModal'
import { CONNECT_NOTE_OTHER, CONNECT_NOTE_SSO, EMAIL_OK, connectMode, hueOf, initials, personProblem, successShare, type PersonForm, type Problem } from './logic'

export const dim = { color: 'var(--text-dim)' } as const

export function Avatar({ name, off = false, size = 40 }: { name: string; off?: boolean; size?: number }) {
  const hue = hueOf(name)
  const c = off ? 'var(--text-dim)' : `hsl(${hue} 70% 62%)`
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={`${name}${off ? ', not active' : ''}`} style={{ flex: 'none' }}>
      <circle cx="20" cy="20" r="17" fill="none" stroke={c} strokeWidth="2.5" strokeDasharray={off ? '4 4' : undefined} />
      <text x="20" y="25" textAnchor="middle" fontSize="13" fontWeight="600" fill={c} style={{ fontFamily: 'var(--font-mono, monospace)' }}>{initials(name)}</text>
    </svg>
  )
}

export function Chips({ items, tone = 'accent' as 'accent' | 'violet', empty = 'no groups' }: { items: string[]; tone?: 'accent' | 'violet'; empty?: string }) {
  if (!items.length) return <span style={{ fontSize: 12, ...dim }}>{empty}</span>
  return <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>{items.map(g => <Pill key={g} tone={tone}>{g}</Pill>)}</span>
}

export function DayBar({ ok, bad, label }: { ok: number; bad: number; label: string }) {
  const share = successShare(ok, bad)
  return (
    <div>
      <div role="img" aria-label={`${label}: ${ok} worked, ${bad} failed`} style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', background: 'var(--track, rgba(127,127,127,.2))' }}>
        <div style={{ width: `${share * 100}%`, background: 'var(--good)' }} />
        <div style={{ width: `${(1 - share) * 100}%`, background: 'var(--crit-soft, var(--warn))' }} />
      </div>
      <span style={{ fontSize: 12.5, ...dim }}>{ok} worked · {bad} failed</span>
    </div>
  )
}

export function ProblemCards({ problems, busy, onFix, empty }: { problems: Problem[]; busy: string | null; onFix: (p: Problem) => void; empty: string }) {
  if (!problems.length) return <p className="text-sm" style={{ color: 'var(--good)', margin: 0 }}><Icon name="check" size={14} /> {empty}</p>
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {problems.map(p => (
        <li key={p.id} data-sev={p.severity} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <Icon name={p.severity === 'bad' ? 'error' : 'warn'} size={18} label={p.severity === 'bad' ? 'Problem' : 'Warning'} />
          <div style={{ flex: 1, minWidth: 200 }}><b>{p.title}</b><p style={{ margin: '2px 0 0', fontSize: 13, ...dim }}>{p.detail}</p></div>
          {p.fix && <button type="button" className={`${vs.btn} ${p.severity === 'bad' ? vs.btnPri : ''}`} disabled={busy === p.id} onClick={() => onFix(p)}>{busy === p.id ? 'Working…' : p.fix.label}</button>}
          {!p.fix && <span style={{ fontSize: 12.5, ...dim }}>No automatic fix</span>}
        </li>
      ))}
    </ul>
  )
}

/** Read the overview, run actions through /actions (the gate asks for the confirmation), say what happened. */
export function useDirectory<T extends { problems: Problem[] }>(id: string, admin: boolean) {
  const [o, setO] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const [once, setOnce] = useState<string | null>(null)
  const base = `/api/plugins/${id}`
  const load = useCallback(async () => {
    const r = await apiJson<{ data: T }>(`${base}/overview`)
    if (r.ok) { setO(r.body!.data); setError(null) } else setError(r.error ?? 'Could not read it.')
  }, [base])
  useEffect(() => { if (admin) void load() }, [admin, load])
  const act = useCallback(async (key: string, body: Record<string, unknown>) => {
    setBusy(key); setNote(null); setOnce(null)
    const r = await apiJson<{ data: { message: string; overview?: T; link?: string } }>(`${base}/actions`, 'POST', body)
    setBusy(null)
    if (r.ok) {
      setNote({ text: r.body!.data.message, ok: true })
      if (r.body!.data.link) setOnce(r.body!.data.link)
      if (r.body!.data.overview) setO(r.body!.data.overview)
    } else setNote({ text: r.error ?? 'Nothing was changed.', ok: false })
    if (!r.ok) await load()
    return r.ok
  }, [base, load])
  return { o, error, busy, note, once, setOnce, act, load }
}

/** A fix: most go straight to /actions; one that needs a value asks for it first; "connect" is the panel below. */
export function fixBody(p: Problem, typed: string): Record<string, unknown> | null {
  if (!p.fix || p.fix.client) return null
  const b: Record<string, unknown> = { action: p.fix.action }
  if (p.fix.target) b.userId = p.fix.target
  if (p.fix.target && p.fix.action === 'set-disabled') { delete b.userId; b.username = p.fix.target }
  if (p.fix.action === 'set-active') b.active = false
  if (p.fix.input === 'email') { if (!EMAIL_OK.test(typed.trim())) return null; b.email = typed.trim() }
  return b
}

export function AddPerson({ busy, groups, onAdd, unit = 'directory' }: { busy: boolean; groups: string[]; onAdd: (f: PersonForm) => void; unit?: string }) {
  const [f, setF] = useState<PersonForm>({ username: '', email: '', displayName: '', group: '' })
  const problem = (f.username || f.email) ? personProblem(f) : null
  return (
    <form aria-label="Add a person" onSubmit={e => { e.preventDefault(); if (!personProblem(f)) { onAdd(f); setF({ username: '', email: '', displayName: '', group: '' }) } }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <input aria-label="User name" placeholder="user name" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} style={{ width: 130 }} />
      <input aria-label="Email" placeholder="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} style={{ width: 200 }} />
      <input aria-label="Display name" placeholder="display name (optional)" value={f.displayName} onChange={e => setF({ ...f, displayName: e.target.value })} style={{ width: 170 }} />
      <select aria-label="Group" value={f.group} onChange={e => setF({ ...f, group: e.target.value })}><option value="">no group</option>{groups.map(g => <option key={g} value={g}>{g}</option>)}</select>
      <button type="submit" className={`${vs.btn} ${vs.btnPri}`} disabled={busy || !!personProblem(f)}>Add to {unit}</button>
      {problem && <span style={{ fontSize: 12.5, color: 'var(--warn-2, var(--warn))' }}>{problem}</span>}
    </form>
  )
}

export function OneTime({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  return (
    <div role="status" style={{ padding: 10, borderRadius: 10, background: 'var(--ground-inset)', border: '1px solid var(--warn)' }}>
      <b>{label}</b>
      <p style={{ margin: '4px 0', fontSize: 12.5, ...dim }}>Shown once. It is not kept anywhere: copy it now.</p>
      <code style={{ overflowWrap: 'anywhere', fontSize: 12.5 }}>{value}</code>{' '}
      <button type="button" className={vs.btn} onClick={onDone}>Done</button>
    </div>
  )
}

/** "Use as HyperProx's sign-in": POST /api/sso/connect/<app>; the owner's act, re-confirmed with the master password. */
export function ConnectPanel({ app, name, connected, extra, body, onDone }: { app: string; name: string; connected: boolean; extra?: React.ReactNode; body?: Record<string, unknown>; onDone: () => void }) {
  const { role } = useSession()
  const mode = connectMode(role)
  const [insecure, setInsecure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(false)
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const go = useCallback(async () => {
    setBusy(true); setMsg(null)
    const r = await apiJson<{ summary: string }>(`/api/sso/connect/${app}`, 'POST', { ...(body ?? {}), ...(insecure ? { insecure: true } : {}) })
    setBusy(false)
    if (r.status === 403 && r.code === 'reconfirm_required') { setAsk(true); return }
    if (r.ok) { setMsg({ text: r.body!.summary, ok: true }); onDone() } else setMsg({ text: r.error ?? 'Nothing was changed.', ok: false })
  }, [app, body, insecure, onDone])
  return (
    <div id="connect-signin">
      <p className="text-sm" style={{ margin: '0 0 8px', ...dim }}>
        {connected ? `HyperProx sign-in already uses ${name}. Run this again to check it and refresh the settings.` : `People will be able to sign in to HyperProx with their ${name} account. HyperProx prepares ${name}'s side, then saves the settings for you.`}
      </p>
      {extra}
      <label className="text-sm" style={{ display: 'flex', gap: 6, margin: '6px 0', ...dim }}><input type="checkbox" checked={insecure} onChange={e => setInsecure(e.target.checked)} /> Allow an unencrypted (http or plain ldap) connection. Trusted lab networks only.</label>
      {mode === 'owner'
        ? <button type="button" className={`${vs.btn} ${vs.btnPri}`} disabled={busy} onClick={() => void go()}>{busy ? 'Working…' : `Use as HyperProx's sign-in`}</button>
        : <Notice kind="info">{mode === 'other' ? CONNECT_NOTE_OTHER : 'Checking who you are…'} {CONNECT_NOTE_SSO}</Notice>}
      {mode === 'owner' && <p style={{ fontSize: 12.5, margin: '6px 0 0', ...dim }}>{CONNECT_NOTE_SSO}</p>}
      {msg && <p role="status" className="text-sm" style={{ color: msg.ok ? 'var(--good)' : 'var(--warn-2)' }}>{msg.text}</p>}
      {ask && <ReconfirmModal onClose={() => setAsk(false)} onDone={() => { setAsk(false); void go() }} />}
    </div>
  )
}
