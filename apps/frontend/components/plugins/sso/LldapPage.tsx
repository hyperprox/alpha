'use client'

// =============================================================================
//  HyperProx — the LLDAP plug-in page
//
//  People as avatar tiles with their group chips, groups as bars by member count, a card per problem with its fix, a form
//  to add a person, and "Use as HyperProx's sign-in" (the owner's act). Every action is confirmed first (the server
//  enforces it and says in words what it will do), audited, and read back. Admin only.
// =============================================================================

import { useState } from 'react'
import Link from 'next/link'
import { atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { BusyNote, Notice } from '@/components/vault/ui'
import { HudHeader, Panel, styles as vs } from '@/components/visual/kit'
import { PluginSwitcher } from '@/components/plugins/visual/plugin-kit'
import { AddPerson, Avatar, Chips, ConnectPanel, ProblemCards, dim, fixBody, useDirectory } from './shared'
import { EMAIL_OK, groupBars, plural, type Problem } from './logic'

export interface LUser { id: string; email: string; displayName: string; created: string | null; groups: string[] }
export interface LGroup { id: number; name: string; members: number; builtIn: boolean }
export interface LOverview { users: LUser[]; groups: LGroup[]; adminUser: string; signIn: { connected: boolean }; problems: Problem[] }

export function PeopleTiles({ users, groups, busy, onAct }: { users: LUser[]; groups: LGroup[]; busy: string | null; onAct: (key: string, body: Record<string, unknown>) => void }) {
  const [pick, setPick] = useState<Record<string, string>>({})
  if (!users.length) return <p className="text-sm" style={dim}>No people yet. Add one below.</p>
  return (
    <ul aria-label="People" style={{ margin: 0, padding: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {users.map(u => {
        const free = groups.filter(g => !u.groups.includes(g.name))
        return (
          <li key={u.id} style={{ listStyle: 'none', padding: 12, borderRadius: 14, background: 'var(--ground-inset)', display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--line, rgba(127,127,127,.25))' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <Avatar name={u.displayName || u.id} />
              <div style={{ minWidth: 0 }}><b style={{ overflowWrap: 'anywhere' }}>{u.displayName || u.id}</b><div style={{ fontSize: 12.5, ...dim, overflowWrap: 'anywhere' }}>{u.id} · {u.email || 'no email'}</div></div>
            </div>
            <Chips items={u.groups} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {free.length > 0 && <>
                <select aria-label={`Group for ${u.id}`} value={pick[u.id] ?? ''} onChange={e => setPick({ ...pick, [u.id]: e.target.value })}><option value="">add to group…</option>{free.map(g => <option key={g.id} value={g.name}>{g.name}</option>)}</select>
                <button type="button" className={vs.btn} disabled={!pick[u.id] || !!busy} onClick={() => onAct(`add:${u.id}`, { action: 'add-to-group', userId: u.id, group: pick[u.id] })}>Add</button>
              </>}
              {u.groups.map(g => <button key={g} type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`rm:${u.id}:${g}`, { action: 'remove-from-group', userId: u.id, group: g })}>Remove from {g}</button>)}
              <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`reset:${u.id}`, { action: 'reset-password', userId: u.id })}>Email reset link</button>
              <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`del:${u.id}`, { action: 'delete-user', userId: u.id })}>Delete</button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function GroupBars({ groups }: { groups: LGroup[] }) {
  if (!groups.length) return <p className="text-sm" style={dim}>No groups.</p>
  return (
    <ul aria-label="Groups" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {groupBars(groups).map(g => (
        <li key={g.id}>
          <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}><b>{g.name}</b><span style={dim}>{plural(g.members, 'person', 'people')}{g.builtIn ? ' · built in' : ''}</span></span>
          <div role="img" aria-label={`${g.name}: ${plural(g.members, 'person', 'people')}`} style={{ height: 8, borderRadius: 4, background: 'var(--track, rgba(127,127,127,.2))' }}><div style={{ width: `${Math.max(g.members ? 6 : 0, g.share * 100)}%`, height: '100%', borderRadius: 4, background: 'var(--hx-accent)' }} /></div>
        </li>
      ))}
    </ul>
  )
}

export function LldapPage() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const d = useDirectory<LOverview>('lldap', admin)
  const [askEmail, setAskEmail] = useState<{ p: Problem; value: string } | null>(null)
  const [newGroup, setNewGroup] = useState('')
  const [bindUser, setBindUser] = useState('')
  const [bindPw, setBindPw] = useState('')
  const [useAdmin, setUseAdmin] = useState(false)
  const [startTls, setStartTls] = useState(false)
  if (!admin) return <div className={vs.page}><PluginSwitcher current="lldap" /><Notice kind="info">The LLDAP plug-in page needs the admin role. The card on the Plug-ins page shows the totals.</Notice></div>
  const o = d.o
  const fix = (p: Problem) => {
    if (p.fix?.input === 'email') { setAskEmail({ p, value: '' }); return }
    if (p.fix?.client) { document.getElementById('connect-signin')?.scrollIntoView?.({ behavior: 'smooth' }); return }
    const b = fixBody(p, ''); if (b) void d.act(p.id, b)
  }
  const chips = o ? [
    { label: 'people', value: o.users.length, tone: 'accent' as const },
    { label: 'groups', value: o.groups.length, tone: 'accent' as const },
    { label: 'sign-in', value: o.signIn.connected ? 'connected' : 'off', tone: o.signIn.connected ? 'good' as const : 'warn' as const },
  ] : [{ label: 'reading', value: '…', tone: 'dim' as const }]
  const connectBody = useAdmin ? { useAdmin: true, startTls } : { bindUser, bindPassword: bindPw, startTls }
  return (
    <div className={vs.page}>
      <PluginSwitcher current="lldap" />
      <HudHeader eyebrow="Plug-in · Directory" title="LLDAP" icon="lock" chips={chips} />
      {d.error && <Notice kind="error">{d.error}</Notice>}
      {!o && !d.error && <BusyNote>Reading LLDAP…</BusyNote>}
      {d.note && <p className="text-sm" role="status" style={{ color: d.note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{d.note.text}</p>}
      {o && (<>
        <Panel title="What needs you"><ProblemCards problems={o.problems} busy={d.busy} onFix={fix} empty="No problems: the directory looks healthy." />
          {askEmail && (
            <form onSubmit={e => { e.preventDefault(); if (EMAIL_OK.test(askEmail.value.trim())) { const b = fixBody(askEmail.p, askEmail.value); if (b) void d.act(askEmail.p.id, b); setAskEmail(null) } }} style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <input aria-label="Email address" placeholder="email address" value={askEmail.value} onChange={e => setAskEmail({ ...askEmail, value: e.target.value })} />
              <button type="submit" className={`${vs.btn} ${vs.btnPri}`} disabled={!EMAIL_OK.test(askEmail.value.trim())}>Save email</button>
            </form>)}
        </Panel>
        <Panel title="People" sub={plural(o.users.length, 'person', 'people')}><PeopleTiles users={o.users} groups={o.groups} busy={d.busy} onAct={(k, b) => void d.act(k, b)} /></Panel>
        <Panel title="Add a person" sub="LLDAP cannot set a password from here: it emails a link if it can send mail">
          <AddPerson busy={!!d.busy} groups={o.groups.map(g => g.name)} unit="LLDAP" onAdd={f => void d.act('add', { action: 'add-user', userId: f.username.trim(), email: f.email.trim(), displayName: f.displayName.trim() || undefined, group: f.group || undefined })} />
        </Panel>
        <Panel title="Groups" sub={plural(o.groups.length, 'group')}>
          <GroupBars groups={o.groups} />
          <form onSubmit={e => { e.preventDefault(); if (newGroup.trim()) { void d.act('group', { action: 'create-group', name: newGroup.trim() }); setNewGroup('') } }} style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <input aria-label="New group name" placeholder="new group" value={newGroup} onChange={e => setNewGroup(e.target.value)} />
            <button type="submit" className={vs.btn} disabled={!newGroup.trim() || !!d.busy}>Make group</button>
          </form>
        </Panel>
        <Panel title="HyperProx sign-in" sub="People sign in to HyperProx with their LLDAP account">
          <ConnectPanel app="lldap" name="LLDAP" connected={o.signIn.connected} body={connectBody} onDone={() => void d.load()} extra={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <p className="text-sm" style={{ margin: 0, ...dim }}>HyperProx searches LLDAP with a read-only account (a person in the group lldap_strict_readonly), or with the administrator login, which is more than it needs.</p>
              <label className="text-sm" style={{ display: 'flex', gap: 6 }}><input type="checkbox" checked={useAdmin} onChange={e => setUseAdmin(e.target.checked)} /> Use the administrator login instead</label>
              {!useAdmin && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input aria-label="Read-only account" placeholder="read-only account" value={bindUser} onChange={e => setBindUser(e.target.value)} />
                <input aria-label="Read-only account password" type="password" autoComplete="off" placeholder="its password" value={bindPw} onChange={e => setBindPw(e.target.value)} />
              </div>}
              <label className="text-sm" style={{ display: 'flex', gap: 6 }}><input type="checkbox" checked={startTls} onChange={e => setStartTls(e.target.checked)} /> The LDAP address uses StartTLS</label>
            </div>} />
        </Panel>
        <p className="text-sm" style={dim}>No LLDAP address yet? <Link href="/catalogue" style={{ color: 'var(--hx-accent)' }}>Install one from the Catalogue</Link>.</p>
      </>)}
    </div>
  )
}
