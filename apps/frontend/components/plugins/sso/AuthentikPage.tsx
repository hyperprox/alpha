'use client'

// =============================================================================
//  HyperProx — the Authentik plug-in page
//
//  People as avatar tiles with their last sign-in, a bar of the last day's sign-ins and failures, applications with their
//  providers, outposts with a pulse, groups as bars, a card per problem with its fix, a form to add a person, a recovery
//  link (shown once, never kept) and "Use as HyperProx's sign-in" (the owner's act). Every action is confirmed first,
//  audited, and read back. Admin only.
// =============================================================================

import { useState } from 'react'
import { atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { BusyNote, Notice } from '@/components/vault/ui'
import { HudHeader, Panel, Pill, styles as vs } from '@/components/visual/kit'
import { PluginSwitcher } from '@/components/plugins/visual/plugin-kit'
import { AddPerson, Avatar, Chips, ConnectPanel, DayBar, OneTime, ProblemCards, dim, fixBody, useDirectory } from './shared'
import { GroupBars } from './LldapPage'
import { ago, plural, type Problem } from './logic'

export interface KUser { id: number; username: string; name: string; email: string; active: boolean; lastLogin: string | null; groups: string[] }
export interface KOverview {
  version: string | null; users: KUser[]; groups: Array<{ id: string; name: string; members: number }>
  apps: Array<{ name: string; slug: string; provider: string | null }>; logins24h: number
  failures24h: Array<{ username: string; count: number; lastAt: string | null }>
  outposts: Array<{ name: string; healthy: boolean | null; lastSeen: string | null; version: string | null; outdated: boolean }>
  signIn: { connected: boolean }; problems: Problem[]
}

export function AuthentikPeople({ users, groups, busy, onAct, now }: { users: KUser[]; groups: string[]; busy: string | null; onAct: (key: string, body: Record<string, unknown>) => void; now: number }) {
  const [pick, setPick] = useState<Record<number, string>>({})
  if (!users.length) return <p className="text-sm" style={dim}>No people yet.</p>
  return (
    <ul aria-label="People" style={{ margin: 0, padding: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {users.map(u => (
        <li key={u.id} data-active={u.active ? 'true' : 'false'} style={{ listStyle: 'none', padding: 12, borderRadius: 14, background: 'var(--ground-inset)', display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--line, rgba(127,127,127,.25))', opacity: u.active ? 1 : 0.7 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Avatar name={u.name || u.username} off={!u.active} />
            <div style={{ minWidth: 0 }}><b style={{ overflowWrap: 'anywhere' }}>{u.name || u.username}</b> {!u.active && <Pill tone="warn">inactive</Pill>}<div style={{ fontSize: 12.5, ...dim, overflowWrap: 'anywhere' }}>{u.username} · last sign-in {ago(u.lastLogin, now)}</div></div>
          </div>
          <Chips items={u.groups} />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`act:${u.id}`, { action: 'set-active', userId: u.id, active: !u.active })}>{u.active ? 'Deactivate' : 'Activate'}</button>
            <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`rec:${u.id}`, { action: 'recovery-link', userId: u.id })}>Recovery link</button>
            <select aria-label={`Group for ${u.username}`} value={pick[u.id] ?? ''} onChange={e => setPick({ ...pick, [u.id]: e.target.value })}><option value="">add to group…</option>{groups.filter(g => !u.groups.includes(g)).map(g => <option key={g} value={g}>{g}</option>)}</select>
            <button type="button" className={vs.btn} disabled={!pick[u.id] || !!busy} onClick={() => onAct(`grp:${u.id}`, { action: 'add-to-group', userId: u.id, group: pick[u.id] })}>Add</button>
          </div>
        </li>
      ))}
    </ul>
  )
}

export function Outposts({ list, now }: { list: KOverview['outposts']; now: number }) {
  if (!list.length) return <p className="text-sm" style={dim}>No outposts.</p>
  return (
    <ul aria-label="Outposts" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {list.map(p => (
        <li key={p.name} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label={p.healthy ? 'reporting' : p.healthy === false ? 'not reporting' : 'unknown'}><circle cx="7" cy="7" r="5" fill={p.healthy ? 'var(--good)' : p.healthy === false ? 'var(--crit-soft, red)' : 'var(--text-dim)'} /></svg>
          <b>{p.name}</b><span style={{ fontSize: 12.5, ...dim }}>{p.version ? `v${p.version} · ` : ''}last seen {ago(p.lastSeen, now)}</span>
          {p.outdated && <Pill tone="warn">version differs</Pill>}
        </li>
      ))}
    </ul>
  )
}

export function AuthentikPage() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const d = useDirectory<KOverview>('authentik', admin)
  const [newGroup, setNewGroup] = useState('')
  if (!admin) return <div className={vs.page}><PluginSwitcher current="authentik" /><Notice kind="info">The Authentik plug-in page needs the admin role. The card on the Plug-ins page shows the totals.</Notice></div>
  const o = d.o
  const fix = (p: Problem) => {
    if (p.fix?.client) { document.getElementById('connect-signin')?.scrollIntoView?.({ behavior: 'smooth' }); return }
    const b = fixBody(p, ''); if (b) void d.act(p.id, b)
  }
  const failed = o ? o.failures24h.reduce((a, f) => a + f.count, 0) : 0
  const now = Date.now()
  const chips = o ? [
    { label: 'people', value: o.users.length, tone: 'accent' as const },
    { label: 'apps', value: o.apps.length, tone: 'accent' as const },
    { label: 'failed (24 h)', value: failed, tone: failed >= 10 ? 'crit' as const : 'dim' as const },
  ] : [{ label: 'reading', value: '…', tone: 'dim' as const }]
  return (
    <div className={vs.page}>
      <PluginSwitcher current="authentik" />
      <HudHeader eyebrow="Plug-in · Identity provider" title="Authentik" icon="lock" chips={chips} />
      {d.error && <Notice kind="error">{d.error}</Notice>}
      {!o && !d.error && <BusyNote>Reading Authentik…</BusyNote>}
      {d.note && <p className="text-sm" role="status" style={{ color: d.note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{d.note.text}</p>}
      {d.once && <OneTime label="Recovery link" value={d.once} onDone={() => d.setOnce(null)} />}
      {o && (<>
        <Panel title="What needs you"><ProblemCards problems={o.problems} busy={d.busy} onFix={fix} empty="No problems: nothing is failing." /></Panel>
        <Panel title="People" sub={plural(o.users.length, 'person', 'people')}><AuthentikPeople users={o.users} groups={o.groups.map(g => g.name)} busy={d.busy} onAct={(k, b) => void d.act(k, b)} now={now} /></Panel>
        <Panel title="Add a person" sub="They get no password: make a recovery link afterwards">
          <AddPerson busy={!!d.busy} groups={o.groups.map(g => g.name)} unit="Authentik" onAdd={f => void d.act('add', { action: 'add-user', username: f.username.trim(), email: f.email.trim(), displayName: f.displayName.trim() || undefined, group: f.group || undefined })} />
        </Panel>
        <Panel title="Sign-ins, last 24 hours"><DayBar ok={o.logins24h} bad={failed} label="Sign-ins" />
          {o.failures24h.length > 0 && <ul aria-label="Failures" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, fontSize: 13 }}>{o.failures24h.slice(0, 6).map(f => <li key={f.username}><Pill tone="bad">{f.count}</Pill> {f.username} <span style={dim}>{ago(f.lastAt, now)}</span></li>)}</ul>}
        </Panel>
        <Panel title="Applications" sub={plural(o.apps.length, 'application')}>
          {o.apps.length ? <ul aria-label="Applications" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>{o.apps.map(a => <li key={a.slug}><b>{a.name}</b> <span style={dim}>→</span> {a.provider ? <Pill tone="accent">{a.provider}</Pill> : <Pill tone="warn">no provider</Pill>}</li>)}</ul> : <p className="text-sm" style={dim}>No applications.</p>}
        </Panel>
        <Panel title="Outposts"><Outposts list={o.outposts} now={now} /></Panel>
        <Panel title="Groups">
          <GroupBars groups={o.groups.map((g, i) => ({ id: i, name: g.name, members: g.members, builtIn: false }))} />
          <form onSubmit={e => { e.preventDefault(); if (newGroup.trim()) { void d.act('group', { action: 'create-group', name: newGroup.trim() }); setNewGroup('') } }} style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <input aria-label="New group name" placeholder="new group" value={newGroup} onChange={e => setNewGroup(e.target.value)} />
            <button type="submit" className={vs.btn} disabled={!newGroup.trim() || !!d.busy}>Make group</button>
          </form>
        </Panel>
        <Panel title="HyperProx sign-in" sub="Makes the application HyperProx and its provider in Authentik">
          <ConnectPanel app="authentik" name="Authentik" connected={o.signIn.connected} onDone={() => void d.load()} />
        </Panel>
      </>)}
    </div>
  )
}
