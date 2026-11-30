// =============================================================================
//  HyperProx — Single sign-on: the settings
//
//  Two ways in besides the vault sign-in: OIDC (Authentik, Authelia, Pocket ID, Keycloak, Google, ...) and LDAP
//  (LLDAP, Active Directory, OpenLDAP). Which directory group is which HyperProx role is set here too.
//
//  Where it lives: ONE vault item, `hyperprox:auth/sso`. The settings that are not secret travel as one JSON field
//  (`config`), the two secrets (the OIDC client secret, the LDAP bind password) are fields of their own. Nothing is in
//  .env or the database, so while HyperProx is locked there is nothing to read, and nothing here can ever be used to
//  unlock it. Saving needs an owner's vault session (lib/credentials.ts), so single sign-on cannot change it either.
//
//  Safe by default: everything is off; no group means no access (there is no default role unless one is chosen); a role
//  is never above admin (the owner is a vault account only).
// =============================================================================

import { getProviderCredentials, setCredentials, deleteCredential } from '../credentials'

export const SSO_ROLES = ['viewer', 'operator', 'admin'] as const
export type SsoRole = typeof SSO_ROLES[number]

export interface OidcSettings {
  enabled: boolean
  /** The provider's issuer exactly as it names itself (Authentik's ends with a slash): the match is exact, so it is not trimmed. */
  issuer: string
  clientId: string
  /** The words on the sign-in button. */
  label: string
  /** Space-separated. `openid` is always asked for. */
  scopes: string
  /** The claim that lists the person's groups. */
  groupsClaim: string
  /** How the client secret is presented at the token endpoint. */
  authMethod: 'basic' | 'post'
  /** Allow an http:// issuer (a lab provider with no certificate). Off by default; the settings page warns. */
  insecureHttp: boolean
  /** Refuse people whose provider says their email is not verified. On by default. */
  requireVerifiedEmail: boolean
}

export interface LdapSettings {
  enabled: boolean
  /** ldaps://host:636 or ldap://host:389 (the latter only with startTls, or insecure). */
  url: string
  /** Upgrade ldap:// to TLS (StartTLS) before anything is sent. */
  startTls: boolean
  /** Allow plain, unencrypted LDAP. Off by default: passwords would cross the network in the clear. */
  insecure: boolean
  /** Check the server's certificate. On by default. Off only for a lab directory with a self-made certificate. */
  verifyCert: boolean
  /** A PEM certificate authority to trust instead of the system's (not a secret). */
  caCert: string
  label: string
  /** The account HyperProx searches with (read-only is enough). Blank searches anonymously. */
  bindDn: string
  userBase: string
  /** `{username}` is replaced by what the person typed, escaped. */
  userFilter: string
  emailAttr: string
  nameAttr: string
  /** The attribute on the user that lists group DNs or names (memberOf). Used when groupBase is blank. */
  groupAttr: string
  /** Search groups instead: where, and the filter (`{dn}` and `{username}` are escaped and replaced). */
  groupBase: string
  groupFilter: string
}

export interface SsoConfig {
  /** How people reach HyperProx, e.g. https://hyperprox.example.com. The OIDC return address is built from it, never from a Host header. */
  publicUrl: string
  oidc: OidcSettings
  ldap: LdapSettings
  /** Group names (or LDAP group DNs) for each role. A person gets the highest role any of their groups gives. */
  mapping: Record<SsoRole, string[]>
  /** The role for someone who signed in but is in no mapped group. null: they are refused. */
  defaultRole: SsoRole | null
}

export const DEFAULT_CONFIG: SsoConfig = {
  publicUrl: '',
  oidc: {
    enabled: false, issuer: '', clientId: '', label: 'Single sign-on', scopes: 'openid profile email groups',
    groupsClaim: 'groups', authMethod: 'basic', insecureHttp: false, requireVerifiedEmail: true,
  },
  ldap: {
    enabled: false, url: '', startTls: false, insecure: false, verifyCert: true, caCert: '', label: 'Directory sign-in',
    bindDn: '', userBase: '', userFilter: '(uid={username})', emailAttr: 'mail', nameAttr: 'cn',
    groupAttr: 'memberOf', groupBase: '', groupFilter: '(member={dn})',
  },
  mapping: { viewer: [], operator: [], admin: [] },
  defaultRole: null,
}

export interface SsoSecrets { oidcClientSecret: string; ldapBindPassword: string }

const ITEM = ['auth', 'sso'] as const

const str = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : fallback)
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)
const groupList = (v: unknown): string[] => {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n|,/) : []
  const out: string[] = []
  for (const g of raw) { const t = str(g, 300); if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t) }
  return out.slice(0, 50)
}

/** Whatever was stored (or sent), made into a complete, bounded config. Unknown fields are dropped; nothing throws. */
export function normaliseConfig(raw: unknown): SsoConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const o = (r.oidc && typeof r.oidc === 'object' ? r.oidc : {}) as Record<string, any>
  const l = (r.ldap && typeof r.ldap === 'object' ? r.ldap : {}) as Record<string, any>
  const m = (r.mapping && typeof r.mapping === 'object' ? r.mapping : {}) as Record<string, any>
  const d = DEFAULT_CONFIG
  const dr = r.defaultRole
  return {
    publicUrl: str(r.publicUrl, 300).replace(/\/+$/, ''),
    oidc: {
      enabled: bool(o.enabled, false), issuer: str(o.issuer, 300), clientId: str(o.clientId, 200),
      label: str(o.label, 40, d.oidc.label) || d.oidc.label, scopes: str(o.scopes, 200, d.oidc.scopes) || d.oidc.scopes,
      groupsClaim: str(o.groupsClaim, 60, d.oidc.groupsClaim) || d.oidc.groupsClaim,
      authMethod: o.authMethod === 'post' ? 'post' : 'basic', insecureHttp: bool(o.insecureHttp, false),
      requireVerifiedEmail: bool(o.requireVerifiedEmail, true),
    },
    ldap: {
      enabled: bool(l.enabled, false), url: str(l.url, 300), startTls: bool(l.startTls, false), insecure: bool(l.insecure, false),
      verifyCert: bool(l.verifyCert, true), caCert: typeof l.caCert === 'string' ? l.caCert.replace(/\r/g, '').trim().slice(0, 20_000) : '',
      label: str(l.label, 40, d.ldap.label) || d.ldap.label, bindDn: str(l.bindDn, 400), userBase: str(l.userBase, 400),
      userFilter: str(l.userFilter, 400, d.ldap.userFilter) || d.ldap.userFilter,
      emailAttr: str(l.emailAttr, 60, d.ldap.emailAttr) || d.ldap.emailAttr, nameAttr: str(l.nameAttr, 60, d.ldap.nameAttr) || d.ldap.nameAttr,
      groupAttr: str(l.groupAttr, 60, d.ldap.groupAttr) || d.ldap.groupAttr, groupBase: str(l.groupBase, 400),
      groupFilter: str(l.groupFilter, 400, d.ldap.groupFilter) || d.ldap.groupFilter,
    },
    mapping: { viewer: groupList(m.viewer), operator: groupList(m.operator), admin: groupList(m.admin) },
    // "owner" is never a choice here, whatever was sent.
    defaultRole: dr === 'viewer' || dr === 'operator' || dr === 'admin' ? dr : null,
  }
}

/** What is wrong with the settings, in words, or null. Run on save; the services run the same rules again before using them. */
export function configProblem(c: SsoConfig): string | null {
  if (c.publicUrl) {
    let u: URL
    try { u = new URL(c.publicUrl) } catch { return 'The HyperProx address must be a full web address such as https://hyperprox.example.com.' }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'The HyperProx address must start with https:// (or http:// on a trusted network).'
    if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== '/')) return 'The HyperProx address is the site itself: no login, path or query in it.'
  }
  if (c.oidc.enabled) {
    if (!c.publicUrl) return 'Enter the address people use to reach HyperProx first: the sign-in return address is built from it.'
    const p = oidcIssuerProblem(c.oidc)
    if (p) return p
    if (!c.oidc.clientId) return 'Enter the client ID the provider gave HyperProx.'
  }
  if (c.ldap.enabled) {
    const p = ldapTlsProblem(c.ldap)
    if (p) return p
    if (!c.ldap.userBase) return 'Enter the search base for users, such as ou=people,dc=example,dc=com.'
    if (!c.ldap.userFilter.includes('{username}')) return 'The user filter must contain {username}, for example (uid={username}).'
  }
  if (c.ldap.groupBase && !c.ldap.groupFilter) return 'Enter a group filter, such as (member={dn}).'
  return null
}

export function oidcIssuerProblem(o: Pick<OidcSettings, 'issuer' | 'insecureHttp'>): string | null {
  let u: URL
  try { u = new URL(o.issuer) } catch { return 'The provider address (issuer) must be a full web address such as https://auth.example.com.' }
  if (u.protocol === 'https:') { /* fine */ }
  else if (u.protocol === 'http:') { if (!o.insecureHttp) return 'The provider address starts with http://, which sends sign-ins unencrypted. Use https://, or tick "Allow an unencrypted (http) provider" on a trusted lab network.' }
  else return 'The provider address must start with https://.'
  if (u.username || u.password || u.hash) return 'The provider address must not have a login or fragment in it.'
  return null
}

/** LDAPS or StartTLS unless the person ticked "insecure": a password must not cross the network in the clear by accident. */
export function ldapTlsProblem(l: Pick<LdapSettings, 'url' | 'startTls' | 'insecure'>): string | null {
  let u: URL
  try { u = new URL(l.url) } catch { return 'The directory address must look like ldaps://host:636.' }
  if (u.protocol === 'ldaps:') return null
  if (u.protocol !== 'ldap:') return 'The directory address must start with ldaps:// (or ldap:// with StartTLS).'
  if (l.startTls || l.insecure) return null
  return 'The directory address is plain ldap://, which sends passwords unencrypted. Use ldaps://, turn on StartTLS, or (on a trusted lab network only) allow unencrypted LDAP.'
}

export interface LoadedSso { config: SsoConfig; secrets: SsoSecrets }

/** The saved settings and secrets. Throws VaultLockedError while HyperProx is locked. */
export async function loadSso(): Promise<LoadedSso> {
  const f = await getProviderCredentials(ITEM[0], ITEM[1])
  let parsed: unknown = {}
  try { parsed = f.config ? JSON.parse(f.config) : {} } catch { parsed = {} }
  return { config: normaliseConfig(parsed), secrets: { oidcClientSecret: f.oidc_client_secret ?? '', ldapBindPassword: f.ldap_bind_password ?? '' } }
}

/**
 * Save the settings. A secret left undefined keeps what is saved, '' removes it. One vault write (setCredentials).
 * Needs an owner's vault session: a single-sign-on request is refused inside (SsoVaultWriteError).
 */
export async function saveSso(config: SsoConfig, secrets: { oidcClientSecret?: string; ldapBindPassword?: string } = {}): Promise<void> {
  const values: Record<string, string> = { config: JSON.stringify(config) }
  const cur = await getProviderCredentials(ITEM[0], ITEM[1]).catch(() => ({} as Record<string, string>))
  if (secrets.oidcClientSecret !== undefined && secrets.oidcClientSecret !== '') values.oidc_client_secret = secrets.oidcClientSecret.slice(0, 1000)
  if (secrets.ldapBindPassword !== undefined && secrets.ldapBindPassword !== '') values.ldap_bind_password = secrets.ldapBindPassword.slice(0, 1000)
  await setCredentials(ITEM[0], ITEM[1], values)
  if (secrets.oidcClientSecret === '' && cur.oidc_client_secret) await deleteCredential(ITEM[0], ITEM[1], 'oidc_client_secret')
  if (secrets.ldapBindPassword === '' && cur.ldap_bind_password) await deleteCredential(ITEM[0], ITEM[1], 'ldap_bind_password')
}

/** What the page and the plug-ins see: the settings and only whether each secret is set. Never a secret. */
export function publicView(l: LoadedSso) {
  return { ...l.config, oidcClientSecretSet: !!l.secrets.oidcClientSecret, ldapBindPasswordSet: !!l.secrets.ldapBindPassword }
}

/** The address the provider must be told to send people back to. */
export function oidcRedirectUri(publicUrl: string): string { return `${publicUrl.replace(/\/+$/, '')}/api/auth/sso/oidc/callback` }
