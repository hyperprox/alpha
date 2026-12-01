'use client'

// =============================================================================
//  HyperProx — the Authelia plug-in page
//
//  People as avatar tiles (a dashed ring for a disabled one), a bar of the last day's sign-ins, configuration health
//  (valid, policy, storage, OpenID), a card per problem with its fix, restart, and "Use as HyperProx's sign-in" (the
//  owner's act). Authelia is read and edited through the machine it runs in: the users file is backed up beside itself
//  before every change. No password hash and no secret is ever shown. Admin only.
// =============================================================================

import { GuestPicker } from '@/components/plugins/GuestPicker'
import { useState } from 'react'
import { atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { BusyNote, Notice } from '@/components/vault/ui'
import { HudHeader, Panel, Pill, styles as vs } from '@/components/visual/kit'
import { PluginSwitcher } from '@/components/plugins/visual/plugin-kit'
import { Avatar, Chips, ConnectPanel, DayBar, ProblemCards, dim, fixBody, useDirectory } from './shared'
import { ago, plural, type Problem } from './logic'

export interface AUser { username: string; displayName: string; email: string; groups: string[]; disabled: boolean }
export interface AOverview {
  healthy: boolean | null; users: AUser[]
  events: { successes: number; failures: Array<{ username: string; count: number; lastAt: string | null }>; recent: Array<{ at: string | null; username: string; ok: boolean }> }
  config: { parsed: boolean; defaultPolicy: string | null; storage: string | null; oidc: boolean; oidcClients: number; hyperproxClient: boolean; inlineSecrets: string[]; valid: boolean; validation: string }
  signIn: { connected: boolean }; problems: Problem[]
}

export function AutheliaPeople({ users, busy, onAct }: { users: AUser[]; busy: string | null; onAct: (key: string, body: Record<string, unknown>) => void }) {
  const [group, setGroup] = useState<Record<string, string>>({})
  if (!users.length) return <p className="text-sm" style={dim}>The users file has no people.</p>
  return (
    <ul aria-label="People" style={{ margin: 0, padding: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {users.map(u => (
        <li key={u.username} data-disabled={u.disabled ? 'true' : 'false'} style={{ listStyle: 'none', padding: 12, borderRadius: 14, background: 'var(--ground-inset)', display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--line, rgba(127,127,127,.25))', opacity: u.disabled ? 0.7 : 1 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Avatar name={u.displayName || u.username} off={u.disabled} />
            <div style={{ minWidth: 0 }}><b style={{ overflowWrap: 'anywhere' }}>{u.displayName || u.username}</b> {u.disabled && <Pill tone="warn">disabled</Pill>}<div style={{ fontSize: 12.5, ...dim, overflowWrap: 'anywhere' }}>{u.username} · {u.email || 'no email'}</div></div>
          </div>
          <Chips items={u.groups} />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct(`dis:${u.username}`, { action: 'set-disabled', username: u.username, disabled: !u.disabled })}>{u.disabled ? 'Enable' : 'Disable'}</button>
            <input aria-label={`Group for ${u.username}`} placeholder="add to group" value={group[u.username] ?? ''} onChange={e => setGroup({ ...group, [u.username]: e.target.value })} style={{ width: 130 }} />
            <button type="button" className={vs.btn} disabled={!!busy || !(group[u.username] ?? '').trim()} onClick={() => { onAct(`grp:${u.username}`, { action: 'add-to-group', username: u.username, group: group[u.username].trim() }); setGroup({ ...group, [u.username]: '' }) }}>Add</button>
          </div>
        </li>
      ))}
    </ul>
  )
}

export function ConfigHealth({ c }: { c: AOverview['config'] }) {
  const row = (label: string, text: string, tone: 'good' | 'warn' | 'bad' | 'accent') => <li key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={dim}>{label}</span><Pill tone={tone}>{text}</Pill></li>
  return (
    <ul aria-label="Configuration" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {row('Authelia\'s own check', c.valid ? 'valid' : 'not valid', c.valid ? 'good' : 'bad')}
      {row('Default policy', c.defaultPolicy ?? 'unknown', c.defaultPolicy === 'deny' || c.defaultPolicy === 'two_factor' ? 'good' : c.defaultPolicy === 'bypass' ? 'bad' : 'warn')}
      {row('Storage', c.storage ?? 'unknown', 'accent')}
      {row('OpenID Connect', c.oidc ? `on, ${plural(c.oidcClients, 'client')}` : 'not set up', c.oidc ? 'good' : 'warn')}
      {row('Secrets in the file', c.inlineSecrets.length ? `${c.inlineSecrets.length} in plain text` : 'none', c.inlineSecrets.length ? 'warn' : 'good')}
    </ul>
  )
}

export function AutheliaPage() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const d = useDirectory<AOverview>('authelia', admin)
  const [rotate, setRotate] = useState(false)
  if (!admin) return <div className={vs.page}><PluginSwitcher current="authelia" /><Notice kind="info">The Authelia plug-in page needs the admin role. The card on the Plug-ins page shows the totals.</Notice></div>
  const o = d.o
  const fix = (p: Problem) => {
    if (p.fix?.client) { document.getElementById('connect-signin')?.scrollIntoView?.({ behavior: 'smooth' }); return }
    const b = fixBody(p, ''); if (b) void d.act(p.id, b)
  }
  const failed = o ? o.events.failures.reduce((a, f) => a + f.count, 0) : 0
  const chips = o ? [
    { label: 'people', value: o.users.length, tone: 'accent' as const },
    { label: 'failed (24 h)', value: failed, tone: failed >= 10 ? 'crit' as const : 'dim' as const },
    { label: 'authelia', value: o.healthy === null ? '?' : o.healthy ? 'up' : 'down', tone: o.healthy ? 'good' as const : 'crit' as const },
  ] : [{ label: 'reading', value: '…', tone: 'dim' as const }]
  return (
    <div className={vs.page}>
      <PluginSwitcher current="authelia" />
      <HudHeader eyebrow="Plug-in · Sign-in portal" title="Authelia" icon="lock" chips={chips} />
      {d.error && <Notice kind="error">{d.error}</Notice>}
      {d.error && !o && <Panel title="Which machine runs Authelia?"><GuestPicker plugin="authelia" question="Which machine runs Authelia?" onChanged={() => void d.load()} /></Panel>}
      {!o && !d.error && <BusyNote>Reading Authelia…</BusyNote>}
      {d.note && <p className="text-sm" role="status" style={{ color: d.note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{d.note.text}</p>}
      {o && (<>
        <Panel title="What needs you" actions={<button type="button" className={vs.btn} disabled={!!d.busy} onClick={() => void d.act('restart', { action: 'restart' })}>Restart Authelia</button>}>
          <ProblemCards problems={o.problems} busy={d.busy} onFix={fix} empty="No problems: Authelia answers and its configuration is sound." />
        </Panel>
        <Panel title="People" sub={plural(o.users.length, 'person', 'people')}><AutheliaPeople users={o.users} busy={d.busy} onAct={(k, b) => void d.act(k, b)} /></Panel>
        <Panel title="Sign-ins, last 24 hours">
          <DayBar ok={o.events.successes} bad={failed} label="Sign-ins" />
          {o.events.recent.length > 0 && <ul aria-label="Recent sign-ins" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {o.events.recent.slice(0, 8).map((e, i) => <li key={i}><Pill tone={e.ok ? 'good' : 'bad'}>{e.ok ? 'ok' : 'failed'}</Pill> {e.username} <span style={dim}>{ago(e.at, Date.now())}</span></li>)}
          </ul>}
        </Panel>
        <Panel title="Configuration"><ConfigHealth c={o.config} /><div style={{ marginTop: 8 }}><GuestPicker plugin="authelia" question="Which machine runs Authelia?" onChanged={() => void d.load()} folded /></div></Panel>
        <Panel title="HyperProx sign-in" sub="Adds an OpenID client for HyperProx to Authelia's configuration">
          <ConnectPanel app="authelia" name="Authelia" connected={o.signIn.connected} body={rotate ? { rotateSecret: true } : {}} onDone={() => void d.load()} extra={
            <div><p className="text-sm" style={{ margin: 0, ...dim }}>The configuration file is backed up beside itself, checked by Authelia, and put back if the check or the restart fails. Authelia restarts for a few seconds.</p>
              <label className="text-sm" style={{ display: 'flex', gap: 6, margin: '6px 0', ...dim }}><input type="checkbox" checked={rotate} onChange={e => setRotate(e.target.checked)} /> Make a new client secret even if HyperProx already has a client</label></div>} />
        </Panel>
      </>)}
    </div>
  )
}
