'use client'

// =============================================================================
//  Settings → Single sign-on
//  Sign in with an identity provider (OIDC: Authentik, Authelia, Pocket ID, Keycloak, Google...) or a directory (LDAP:
//  LLDAP, Active Directory, OpenLDAP), and say which group is which role. The owner saves it with the master password.
//  Single sign-on never unlocks HyperProx and never opens the vault pages: the vault account stays the way in.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson, atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { ReconfirmModal } from '@/components/vault/ReconfirmModal'
import { CopyButton, GhostButton, INPUT, LABEL, Notice, PrimaryButton } from '@/components/vault/ui'
import { HudHeader, Page, Panel, Pill, type StatChip } from '@/components/visual/kit'

type RoleName = 'viewer' | 'operator' | 'admin'
interface Settings {
  publicUrl: string
  oidc: { enabled: boolean; issuer: string; clientId: string; label: string; scopes: string; groupsClaim: string; authMethod: 'basic' | 'post'; insecureHttp: boolean; requireVerifiedEmail: boolean }
  ldap: { enabled: boolean; url: string; startTls: boolean; insecure: boolean; verifyCert: boolean; caCert: string; label: string; bindDn: string; userBase: string; userFilter: string; emailAttr: string; nameAttr: string; groupAttr: string; groupBase: string; groupFilter: string }
  mapping: Record<RoleName, string[]>
  defaultRole: RoleName | null
  oidcClientSecretSet: boolean
  ldapBindPasswordSet: boolean
}
interface Loaded { settings: Settings; redirectUri: string; guessedAddress: string; signedIn: Array<{ email: string; role: string; since: number }> }

const ROLES: Array<{ id: RoleName; label: string; help: string }> = [
  { id: 'viewer', label: 'Viewer', help: 'Can look at everything that is not secret.' },
  { id: 'operator', label: 'Operator', help: 'Viewer, plus start, stop and reboot guests and use terminals.' },
  { id: 'admin', label: 'Admin', help: 'Everything except the vault and who can sign in. Never the owner role.' },
]
const lines = (v: string[]) => v.join('\n')
const unlines = (v: string) => v.split(/\r?\n|,/).map(x => x.trim()).filter(Boolean)

function Check({ id, checked, onChange, children, disabled }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-sm" style={{ color: 'var(--text-soft)' }}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} style={{ marginTop: 3 }} />
      <span>{children}</span>
    </label>
  )
}
function Text({ id, label, value, onChange, disabled, ...rest }: { id: string; label: string; value: string; onChange: (v: string) => void; disabled?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  return (
    <div><label htmlFor={id} style={LABEL}>{label}</label>
      <input id={id} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} style={INPUT} {...rest} /></div>
  )
}

export default function SignInSettingsPage() {
  const { role } = useSession()
  const canRead = atLeast(role, 'admin')
  const isOwner = role === 'owner'
  const [data, setData] = useState<Loaded | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [oidcSecret, setOidcSecret] = useState('')
  const [bindPw, setBindPw] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [askConfirm, setAskConfirm] = useState<null | { then: () => void }>(null)
  const [testName, setTestName] = useState('')

  const load = useCallback(async () => {
    const r = await apiJson<Loaded & { ok: boolean }>('/api/sso/settings')
    if (r.status === 423) { setError('HyperProx is locked. Sign in with the vault account to unlock it.'); return }
    if (!r.ok || !r.body?.settings) { setError(r.error ?? 'Could not read the settings.'); return }
    setError(''); setData(r.body); setDraft(r.body.settings)
  }, [])
  useEffect(() => { if (role === undefined || canRead) load() }, [load, role, canRead])

  if (!draft || !data) {
    return (
      <Page>
        <HudHeader level={2} label="Single sign-on" icon="lock" eyebrow={<><Link href="/settings" style={{ color: 'inherit' }}>&larr; Settings</Link> · Single sign-on</>} title="Single sign-on" chips={[]}>
          <p className="text-sm" style={{ margin: 0, color: 'var(--text-soft)' }}>{role && !canRead ? 'Only owners and admins can see this page.' : 'Loading...'}</p>
        </HudHeader>
        {error && <Notice kind="error">{error}</Notice>}
      </Page>
    )
  }

  const set = (f: (d: Settings) => void) => setDraft(d => { const n = JSON.parse(JSON.stringify(d)) as Settings; f(n); return n })
  const readOnly = !isOwner
  const chips: StatChip[] = [
    { label: 'OIDC', value: data.settings.oidc.enabled ? 'on' : 'off', tone: data.settings.oidc.enabled ? 'good' : undefined },
    { label: 'Directory', value: data.settings.ldap.enabled ? 'on' : 'off', tone: data.settings.ldap.enabled ? 'good' : undefined },
    { label: 'signed in this way', value: data.signedIn.length },
  ]

  async function save() {
    setBusy('save'); setError(''); setNote('')
    const r = await apiJson<{ endedSessions: number }>('/api/sso/settings', 'PUT', {
      config: draft,
      ...(oidcSecret ? { oidcClientSecret: oidcSecret } : {}), ...(bindPw ? { ldapBindPassword: bindPw } : {}),
    })
    setBusy('')
    if (r.status === 403 && r.code === 'reconfirm_required') { setAskConfirm({ then: save }); return }
    if (!r.ok) { setError(r.error ?? 'Could not save.'); return }
    setOidcSecret(''); setBindPw('')
    setNote(`Saved.${r.body?.endedSessions ? ` ${r.body.endedSessions} single sign-on session${r.body.endedSessions === 1 ? ' was' : 's were'} ended so the new rules apply.` : ''}`)
    load()
  }
  async function test(kind: 'oidc' | 'ldap') {
    setBusy(kind); setError(''); setNote('')
    const r = await apiJson<{ ok: boolean; message?: string; error?: string }>(`/api/sso/test/${kind}`, 'POST', kind === 'ldap' && testName ? { username: testName } : {})
    setBusy('')
    if (r.body?.ok) setNote(r.body.message ?? 'Works.'); else setError(r.body?.error ?? r.error ?? 'The test failed.')
  }

  const o = draft.oidc, l = draft.ldap
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.settings) || !!oidcSecret || !!bindPw

  return (
    <Page>
      <HudHeader level={2} label="Single sign-on" icon="lock" eyebrow={<><Link href="/settings" style={{ color: 'inherit' }}>&larr; Settings</Link> · Single sign-on</>}
        title="Single sign-on" chips={chips}>
        <p className="text-sm max-w-3xl" style={{ margin: 0, color: 'var(--text-soft)' }}>
          Let people sign in with your identity provider or directory, and choose what each group can do in HyperProx.
          Single sign-on <strong>never unlocks HyperProx</strong> and never opens the vault, secrets, users or tokens: that stays with the
          vault account, which is also your way in if the provider is down or set up wrong.
        </p>
      </HudHeader>

      {readOnly && <Notice kind="info">Only the owner can change these settings (with the master password). You can look and run the tests.</Notice>}
      {note && <Notice kind="info">{note}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      <Panel title="Your HyperProx address" sub="the return address is built from this">
        <Text id="sso-url" label="Address people use to reach HyperProx" placeholder="https://hyperprox.example.com" value={draft.publicUrl} disabled={readOnly}
              onChange={v => set(d => { d.publicUrl = v })} />
        <p className="text-xs" style={{ color: 'var(--text-muted)', margin: '8px 0 0' }}>
          Tell your provider to send people back to:{' '}
          <code style={{ fontFamily: 'var(--font-mono)' }}>{data.redirectUri}</code> <CopyButton text={data.redirectUri} />
        </p>
      </Panel>

      <Panel title="Sign in with a provider (OIDC)" sub="Authentik, Authelia, Pocket ID, Keycloak, Google...">
        <div className="space-y-3">
          <Check id="oidc-on" checked={o.enabled} disabled={readOnly} onChange={v => set(d => { d.oidc.enabled = v })}>Show &ldquo;Sign in with {o.label || 'single sign-on'}&rdquo; on the sign-in page</Check>
          <Text id="oidc-issuer" label="Provider address (issuer)" placeholder="https://auth.example.com" value={o.issuer} disabled={readOnly} onChange={v => set(d => { d.oidc.issuer = v })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text id="oidc-id" label="Client ID" value={o.clientId} disabled={readOnly} onChange={v => set(d => { d.oidc.clientId = v })} />
            <Text id="oidc-secret" label={data.settings.oidcClientSecretSet ? 'Client secret (saved; type to replace)' : 'Client secret'} type="password" autoComplete="new-password"
                  value={oidcSecret} disabled={readOnly} onChange={setOidcSecret} />
            <Text id="oidc-label" label="Button words" value={o.label} disabled={readOnly} onChange={v => set(d => { d.oidc.label = v })} />
            <Text id="oidc-claim" label="Groups claim" value={o.groupsClaim} disabled={readOnly} onChange={v => set(d => { d.oidc.groupsClaim = v })} />
          </div>
          <Check id="oidc-verified" checked={o.requireVerifiedEmail} disabled={readOnly} onChange={v => set(d => { d.oidc.requireVerifiedEmail = v })}>Refuse people whose provider says their email is not verified</Check>
          <Check id="oidc-http" checked={o.insecureHttp} disabled={readOnly} onChange={v => set(d => { d.oidc.insecureHttp = v })}>Allow an unencrypted (http) provider</Check>
          {o.insecureHttp && <Notice kind="warn">An http provider sends sign-ins in the clear. Use this only on a trusted lab network.</Notice>}
          <div><GhostButton type="button" onClick={() => test('oidc')} disabled={!!busy}>{busy === 'oidc' ? 'Testing...' : 'Test the saved provider'}</GhostButton></div>
        </div>
      </Panel>

      <Panel title="Sign in with a directory (LDAP)" sub="LLDAP, Active Directory, OpenLDAP">
        <div className="space-y-3">
          <Check id="ldap-on" checked={l.enabled} disabled={readOnly} onChange={v => set(d => { d.ldap.enabled = v })}>Show a user name and password form on the sign-in page</Check>
          <Text id="ldap-url" label="Directory address" placeholder="ldaps://ldap.example.com:636" value={l.url} disabled={readOnly} onChange={v => set(d => { d.ldap.url = v })} />
          <Check id="ldap-tls" checked={l.startTls} disabled={readOnly} onChange={v => set(d => { d.ldap.startTls = v })}>Use StartTLS (for an ldap:// address)</Check>
          <Check id="ldap-insecure" checked={l.insecure} disabled={readOnly} onChange={v => set(d => { d.ldap.insecure = v })}>Allow plain, unencrypted LDAP</Check>
          {(l.insecure || /^ldap:\/\//i.test(l.url) && !l.startTls) && <Notice kind="warn">Plain LDAP sends every password across the network unencrypted. Use ldaps:// or StartTLS; allow plain only on a trusted lab network.</Notice>}
          <Check id="ldap-verify" checked={l.verifyCert} disabled={readOnly} onChange={v => set(d => { d.ldap.verifyCert = v })}>Check the directory&apos;s certificate</Check>
          {!l.verifyCert && <Notice kind="warn">Without the certificate check, anyone on the path can pose as your directory and read passwords.</Notice>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Text id="ldap-bind" label="Search account (bind DN)" placeholder="uid=hyperprox-search,ou=people,dc=example,dc=com" value={l.bindDn} disabled={readOnly} onChange={v => set(d => { d.ldap.bindDn = v })} />
            <Text id="ldap-bindpw" label={data.settings.ldapBindPasswordSet ? 'Its password (saved; type to replace)' : 'Its password'} type="password" autoComplete="new-password" value={bindPw} disabled={readOnly} onChange={setBindPw} />
            <Text id="ldap-base" label="Where users are" placeholder="ou=people,dc=example,dc=com" value={l.userBase} disabled={readOnly} onChange={v => set(d => { d.ldap.userBase = v })} />
            <Text id="ldap-filter" label="User filter" value={l.userFilter} disabled={readOnly} onChange={v => set(d => { d.ldap.userFilter = v })} />
            <Text id="ldap-mail" label="Email attribute" value={l.emailAttr} disabled={readOnly} onChange={v => set(d => { d.ldap.emailAttr = v })} />
            <Text id="ldap-group" label="Groups attribute" value={l.groupAttr} disabled={readOnly} onChange={v => set(d => { d.ldap.groupAttr = v })} />
            <Text id="ldap-label" label="Button words" value={l.label} disabled={readOnly} onChange={v => set(d => { d.ldap.label = v })} />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div style={{ minWidth: 220 }}><Text id="ldap-testuser" label="Optional: a user name to look up" value={testName} onChange={setTestName} /></div>
            <GhostButton type="button" onClick={() => test('ldap')} disabled={!!busy}>{busy === 'ldap' ? 'Testing...' : 'Test the saved directory'}</GhostButton>
          </div>
        </div>
      </Panel>

      <Panel title="Which group is which role" sub="a person gets the highest role any of their groups gives">
        <div className="grid gap-3 sm:grid-cols-3">
          {ROLES.map(r => (
            <div key={r.id}>
              <label htmlFor={`map-${r.id}`} style={LABEL}>{r.label} <Pill>{r.id}</Pill></label>
              <textarea id={`map-${r.id}`} rows={4} disabled={readOnly} value={lines(draft.mapping[r.id])} onChange={e => set(d => { d.mapping[r.id] = unlines(e.target.value) })}
                        placeholder={'one group per line'} style={{ ...INPUT, fontFamily: 'var(--font-mono)' }} />
              <p className="text-xs" style={{ color: 'var(--text-muted)', margin: '4px 0 0' }}>{r.help}</p>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 12 }}>
          <label htmlFor="default-role" style={LABEL}>Someone in none of these groups</label>
          <select id="default-role" disabled={readOnly} value={draft.defaultRole ?? ''} onChange={e => set(d => { d.defaultRole = (e.target.value || null) as RoleName | null })} style={{ ...INPUT, cursor: 'pointer' }}>
            <option value="">Is refused (safest)</option>
            <option value="viewer">Gets viewer</option>
          </select>
        </div>
        <p className="text-xs" style={{ color: 'var(--text-muted)', margin: '8px 0 0' }}>
          Use a group name, or a full directory path (cn=admins,ou=groups,dc=example,dc=com) to match exactly that group. The owner role is
          never given by a directory.
        </p>
      </Panel>

      {data.signedIn.length > 0 && (
        <Panel title="Signed in with single sign-on now" sub={`${data.signedIn.length}`}>
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-soft)', fontSize: 14 }}>
            {data.signedIn.map(s => <li key={s.email + s.since}>{s.email} <Pill>{s.role}</Pill></li>)}
          </ul>
        </Panel>
      )}

      {isOwner && (
        <div className="flex items-center gap-3">
          <PrimaryButton onClick={save} disabled={busy === 'save' || !dirty}>{busy === 'save' ? 'Saving...' : 'Save'}</PrimaryButton>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Saving asks for your master password and signs out everyone who used single sign-on, so the new rules apply.</span>
        </div>
      )}
      {askConfirm && <ReconfirmModal onClose={() => setAskConfirm(null)} onDone={() => { const t = askConfirm.then; setAskConfirm(null); t() }} />}
    </Page>
  )
}
