// =============================================================================
//  HyperProx — Single sign-on: what a sign-in does
//
//  Whatever the way in (OIDC or LDAP), a successful sign-in ends the same way (admit): the groups become a role (never
//  above admin; none means refused), and a session is made that is NOT a vault session (sid "sso:..."). That is the whole
//  security story, and it is why none of this can unlock HyperProx:
//    - while HyperProx is locked every path here stops at "locked" before it touches a provider;
//    - nothing here calls the vault broker, the keyholder or unlock();
//    - the session has no vault session behind it, so the gate treats it as never re-confirmed (lib/auth.ts) and refuses
//      what the vault's own rules guard (secret reveal, users, roles, tokens, vault writes: lib/gate.ts, lib/credentials.ts).
//  The vault sign-in on /login, and the owner account, are untouched and keep working whatever happens to a provider.
// =============================================================================

import { randomUUID } from 'node:crypto'
import { isUnlocked } from '../vault/state'
import { SSO_SID_PREFIX } from '../auth'
import { loadSso, oidcRedirectUri, ldapTlsProblem, oidcIssuerProblem, type LoadedSso, type SsoRole } from './config'
import { groupsFromClaim, roleForGroups } from './groups'
import { newId, startFlow, takeFlow } from './flow-store'
import { OidcRefusal, productionOidc, type OidcFactory } from './oidc'
import { LdapRefusal, productionLdap, type LdapDirectory } from './ldap'

/** The reasons a sign-in page can be sent back with (?sso_error=...). Plain codes: the page says what each means. */
export type SsoFailure =
  | 'locked' | 'disabled' | 'expired' | 'invalid' | 'idp_unreachable' | 'idp_refused' | 'token_invalid'
  | 'no_group' | 'unverified_email' | 'no_identity' | 'bad_credentials' | 'tls_required' | 'too_many_attempts' | 'unreachable'

export class SsoRefusal extends Error {
  constructor(readonly code: SsoFailure, message: string, readonly who?: string) { super(message); this.name = 'SsoRefusal' }
}

export interface SsoSessionGrant { sid: string; email: string; role: SsoRole; userId: string; via: 'oidc' | 'ldap'; groups: number }

export interface SsoDeps {
  load: () => Promise<LoadedSso>
  unlocked: () => boolean
  oidc: OidcFactory
  ldap: LdapDirectory
  now: () => number
}

export const productionDeps = (): SsoDeps => ({ load: loadSso, unlocked: isUnlocked, oidc: productionOidc, ldap: productionLdap, now: Date.now })

/** `next` must stay on this site: a path, never an address. */
export function safeNextPath(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : ''
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || /[\u0000-\u001f]/.test(s) || s.length > 500) return '/'
  if (s.startsWith('/login') || s.startsWith('/api/')) return '/'
  return s
}

export class SsoService {
  constructor(private deps: SsoDeps = productionDeps()) {}

  /** What the sign-in page offers. While locked, nothing: a provider cannot unlock HyperProx. */
  async providers(): Promise<{ locked: boolean; oidc: { label: string } | null; ldap: { label: string } | null }> {
    if (!this.deps.unlocked()) return { locked: true, oidc: null, ldap: null }
    try {
      const { config: c } = await this.deps.load()
      return {
        locked: false,
        oidc: c.oidc.enabled && !oidcIssuerProblem(c.oidc) && c.publicUrl ? { label: c.oidc.label } : null,
        ldap: c.ldap.enabled && !ldapTlsProblem(c.ldap) ? { label: c.ldap.label } : null,
      }
    } catch { return { locked: !this.deps.unlocked(), oidc: null, ldap: null } }
  }

  private async loaded(): Promise<LoadedSso> {
    if (!this.deps.unlocked()) throw new SsoRefusal('locked', 'HyperProx is locked. An owner or admin must sign in with the vault account first.')
    try { return await this.deps.load() } catch { throw new SsoRefusal('locked', 'HyperProx is locked.') }
  }

  /** Step 1: where to send the browser, and the id its cookie must carry back. */
  async oidcStart(nextRaw: unknown): Promise<{ url: string; flowId: string }> {
    const { config: c, secrets } = await this.loaded()
    if (!c.oidc.enabled || !c.publicUrl) throw new SsoRefusal('disabled', 'Single sign-on is not turned on.')
    const bad = oidcIssuerProblem(c.oidc)
    if (bad) throw new SsoRefusal('disabled', bad)
    let provider
    try { provider = await this.deps.oidc(c.oidc, secrets.oidcClientSecret) } catch (e) { throw refusal(e) }
    const flow = startFlow({ state: newId(), nonce: newId(), verifier: newId() + newId(), next: safeNextPath(nextRaw), flowId: newId() }, this.deps.now())
    try {
      const url = await provider.authorizationUrl({ redirectUri: oidcRedirectUri(c.publicUrl), state: flow.state, nonce: flow.nonce, verifier: flow.verifier, scopes: c.oidc.scopes })
      return { url, flowId: flow.flowId }
    } catch (e) { throw refusal(e) }
  }

  /** Step 2: the provider sent the browser back. `callbackPathAndQuery` is the request's own path and query. */
  async oidcCallback(callbackPathAndQuery: string, cookieFlowId: string): Promise<SsoSessionGrant & { next: string }> {
    const { config: c, secrets } = await this.loaded()
    if (!c.oidc.enabled || !c.publicUrl) throw new SsoRefusal('disabled', 'Single sign-on is not turned on.')
    // The return address is rebuilt from the saved HyperProx address, never from a Host header.
    const callbackUrl = new URL(callbackPathAndQuery, c.publicUrl)
    const state = callbackUrl.searchParams.get('state') ?? ''
    const flow = state ? takeFlow(state, cookieFlowId, this.deps.now()) : null
    if (!flow) throw new SsoRefusal('expired', 'This sign-in has expired or did not start here. Start again.')
    let id
    try {
      const provider = await this.deps.oidc(c.oidc, secrets.oidcClientSecret)
      id = await provider.exchange({ callbackUrl: callbackUrl.href, redirectUri: oidcRedirectUri(c.publicUrl), state: flow.state, nonce: flow.nonce, verifier: flow.verifier, groupsClaim: c.oidc.groupsClaim })
    } catch (e) { throw refusal(e) }
    const who = id.email || id.sub
    if (c.oidc.requireVerifiedEmail && id.emailVerified === false) throw new SsoRefusal('unverified_email', 'The provider says this email address is not verified.', who)
    const email = id.email || `${id.sub}@sso.invalid`
    const groups = groupsFromClaim(id.groups)
    const role = roleForGroups(groups, c.mapping, c.defaultRole)
    if (!role) throw new SsoRefusal('no_group', 'You are signed in to the provider, but none of your groups gives access to HyperProx.', who)
    return { ...this.admit(email, `oidc:${id.sub}`, role, 'oidc', groups.length), next: flow.next }
  }

  /** The directory form. Rate limits are the route's job; this refuses the unsafe cases itself. */
  async ldapSignIn(username: string, password: string): Promise<SsoSessionGrant> {
    const { config: c, secrets } = await this.loaded()
    if (!c.ldap.enabled) throw new SsoRefusal('disabled', 'Directory sign-in is not turned on.')
    const tls = ldapTlsProblem(c.ldap)
    if (tls) throw new SsoRefusal('tls_required', tls)
    if (!password) throw new SsoRefusal('bad_credentials', 'Enter your password.', username)
    let who
    try { who = await this.deps.ldap.authenticate(c.ldap, secrets.ldapBindPassword, username, password) } catch (e) { throw refusal(e, username) }
    const role = roleForGroups(who.groups, c.mapping, c.defaultRole)
    if (!role) throw new SsoRefusal('no_group', 'Your directory account is not in a group that gives access to HyperProx.', username)
    const email = who.email || `${who.username}@ldap.invalid`
    return this.admit(email, `ldap:${who.dn}`, role, 'ldap', who.groups.length)
  }

  /** Make the session record. Never above admin, whatever was asked. */
  private admit(email: string, subject: string, role: SsoRole, via: 'oidc' | 'ldap', groups: number): SsoSessionGrant {
    if ((role as string) === 'owner') throw new SsoRefusal('no_group', 'A directory cannot grant the owner role.')
    return { sid: `${SSO_SID_PREFIX}${randomUUID()}`, email: email.toLowerCase(), role, userId: `sso:${subject}`.slice(0, 300), via, groups }
  }
}

function refusal(e: unknown, who?: string): SsoRefusal {
  if (e instanceof SsoRefusal) return e
  if (e instanceof OidcRefusal) return new SsoRefusal(e.code === 'no_identity' ? 'no_identity' : e.code, e.message, who)
  if (e instanceof LdapRefusal) {
    const code: SsoFailure = e.code === 'bad_credentials' || e.code === 'not_found' || e.code === 'ambiguous' || e.code === 'bad_input' ? 'bad_credentials'
      : e.code === 'tls_required' ? 'tls_required' : 'unreachable'
    // A missing user and a wrong password look the same to the person: no way to learn which names exist.
    return new SsoRefusal(code, code === 'bad_credentials' ? 'Wrong user name or password.' : e.message, who)
  }
  return new SsoRefusal('invalid', 'The sign-in could not be completed.', who)
}

let svc: SsoService | null = null
export function ssoService(): SsoService { return svc ?? (svc = new SsoService()) }
export function setSsoService(s: SsoService | null): void { svc = s }
