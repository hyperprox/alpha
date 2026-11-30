'use client'

import { useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { safeNext } from '@/lib/safe-next'
import { GhostButton, INPUT, LABEL, Notice, PrimaryButton } from '@/components/vault/ui'

function Field({ id, label, ...rest }: { id: string; label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} style={LABEL}>{label}</label>
      <input id={id} {...rest} style={INPUT} className="focus:border-[var(--accent)]" />
    </div>
  )
}

const goNext = (raw: string | null) => window.location.assign(safeNext(raw))

/** What the sign-in page says when single sign-on sends someone back (?sso_error=code). Plain words, no provider detail. */
export const SSO_ERRORS: Record<string, string> = {
  locked: 'HyperProx is locked. An owner or admin must sign in with the vault account first; single sign-on cannot unlock it.',
  disabled: 'Single sign-on is not turned on.',
  expired: 'That sign-in took too long or did not start in this browser. Try again.',
  invalid: 'The sign-in could not be completed. Try again.',
  idp_unreachable: 'The sign-in provider could not be reached. Try again, or use the vault sign-in.',
  idp_refused: 'The sign-in provider refused the sign-in.',
  token_invalid: 'The sign-in provider\'s answer did not check out, so nobody was signed in.',
  no_group: 'You signed in, but none of your groups gives access to HyperProx. Ask the owner to add you to a group.',
  unverified_email: 'Your provider says your email address is not verified.',
  no_identity: 'The sign-in provider did not say who you are.',
  bad_credentials: 'Wrong user name or password.',
  tls_required: 'The directory is not set up for an encrypted connection, so HyperProx refused to send your password.',
  too_many_attempts: 'Too many failed attempts for this account. Wait a few minutes and try again.',
  unreachable: 'The directory could not be reached. Try again, or use the vault sign-in.',
}

export interface SsoProviders { locked: boolean; oidc: { label: string } | null; ldap: { label: string } | null }

/**
 * Other ways in, below the vault form: a button for the identity provider and a user name and password form for the
 * directory. They only appear when an owner has turned them on and HyperProx is unlocked. They never unlock it: the vault
 * sign-in above is the way in when it is locked, and always works.
 */
export function SsoOptions({ next, errorCode }: { next: string | null; errorCode?: string | null }) {
  const [p, setP] = useState<SsoProviders | null>(null)
  const [ldapOpen, setLdapOpen] = useState(false)
  const [user, setUser] = useState('')
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    apiJson<SsoProviders & { ok: boolean }>('/api/auth/sso/providers').then(r => { if (r.body && 'locked' in r.body) setP(r.body) })
  }, [])
  const shown = errorCode ? (SSO_ERRORS[errorCode] ?? SSO_ERRORS.invalid) : ''
  if (!p || (!p.oidc && !p.ldap)) return shown ? <Notice kind="error">{shown}</Notice> : null

  async function ldapSubmit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    const r = await apiJson('/api/auth/sso/ldap/sign-in', 'POST', { username: user.trim(), password: pw })
    if (!r.ok) { setError(SSO_ERRORS[r.code ?? ''] ?? r.error ?? SSO_ERRORS.invalid); setBusy(false); return }
    goNext(next)
  }

  return (
    <div className="flex flex-col gap-3" aria-label="Other ways to sign in">
      <div className="flex items-center gap-3 text-xs" style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', letterSpacing: '0.14em' }}>
        <span className="h-px flex-1" style={{ background: 'var(--border-strong)' }} />OR<span className="h-px flex-1" style={{ background: 'var(--border-strong)' }} />
      </div>
      {shown && <Notice kind="error">{shown}</Notice>}
      {p.oidc && (
        <a href={`/api/auth/sso/oidc/start?next=${encodeURIComponent(safeNext(next))}`} className="block w-full rounded-md border px-3 py-2 text-center text-sm font-semibold"
           style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
          Sign in with {p.oidc.label}
        </a>
      )}
      {p.ldap && !ldapOpen && (
        <GhostButton type="button" className="w-full" onClick={() => setLdapOpen(true)}>{p.ldap.label}</GhostButton>
      )}
      {p.ldap && ldapOpen && (
        <form onSubmit={ldapSubmit} className="flex flex-col gap-3" aria-label={p.ldap.label}>
          <Field id="ldap-user" label="User name" autoComplete="username" value={user} onChange={e => setUser(e.target.value)} />
          <Field id="ldap-pass" label="Password" type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} />
          {error && <Notice kind="error">{error}</Notice>}
          <PrimaryButton type="submit" className="w-full" disabled={busy || !user || !pw}>{busy ? 'Signing in...' : 'Sign in'}</PrimaryButton>
        </form>
      )}
      <p className="m-0 text-xs" style={{ color: 'var(--text-muted)' }}>
        These do not unlock HyperProx and cannot open the vault pages: that stays with the vault account above, which always works.
      </p>
    </div>
  )
}

