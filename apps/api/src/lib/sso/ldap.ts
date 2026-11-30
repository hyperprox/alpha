// =============================================================================
//  HyperProx — Single sign-on: LDAP (LLDAP, Active Directory, OpenLDAP)
//
//  Search-then-bind, through `ldapts`: HyperProx finds the person's entry with the read-only search account, then proves
//  the password by binding as THAT entry on a fresh connection. Then it reads their groups.
//
//  Rules that are not optional:
//    - LDAPS or StartTLS unless the owner ticked "allow unencrypted" (lib/sso/config.ts ldapTlsProblem), checked again
//      here before any connection, and the certificate is verified unless the owner turned that off.
//    - An empty password is refused before any bind: LDAP treats an empty password as an anonymous bind that "succeeds".
//    - What the person typed is escaped (RFC 4515) before it goes into a filter, so it cannot change the search.
//    - Exactly one matching entry, or the sign-in is refused.
// =============================================================================

import { Client } from 'ldapts'
import { ldapTlsProblem, type LdapSettings } from './config'

export class LdapRefusal extends Error {
  constructor(readonly code: 'tls_required' | 'unreachable' | 'bad_credentials' | 'not_found' | 'ambiguous' | 'bad_input', message: string) { super(message); this.name = 'LdapRefusal' }
}

export interface LdapIdentity { dn: string; username: string; email: string; name: string; groups: string[] }

export interface LdapDirectory {
  /** Throws LdapRefusal. A wrong password is `bad_credentials`. */
  authenticate(s: LdapSettings, bindPassword: string, username: string, password: string): Promise<LdapIdentity>
  /** The search account can bind and the user base can be searched; how many entries one search sees (capped). */
  check(s: LdapSettings, bindPassword: string, sampleUsername?: string): Promise<{ bound: boolean; users: number | null; groupsFor?: string[] }>
}

/** RFC 4515 escaping of a value placed inside a filter. */
export function escapeFilterValue(v: string): string {
  let out = ''
  for (const ch of Buffer.from(v, 'utf8')) {
    const c = String.fromCharCode(ch)
    out += ch < 0x20 || ch >= 0x7f || '*()\\'.includes(c) || ch === 0 ? `\\${ch.toString(16).padStart(2, '0')}` : c
  }
  return out
}

export function fillFilter(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(username|dn)\}/g, (_m, k: string) => escapeFilterValue(vars[k] ?? ''))
}

const one = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : v == null ? '' : String(v))
const many = (v: unknown): string[] => (Array.isArray(v) ? v : v == null ? [] : [v]).map(x => (Buffer.isBuffer(x) ? x.toString('utf8') : String(x))).filter(Boolean)

function newClient(s: LdapSettings): Client {
  // ldapts treats ANY tlsOptions as "connect with TLS from the first byte", which is wrong for ldap:// (plain, or StartTLS
  // later): the options are given to the constructor only for ldaps://, and to startTLS() itself otherwise.
  const tlsOptions: Record<string, unknown> = { rejectUnauthorized: s.verifyCert }
  if (s.caCert) tlsOptions.ca = s.caCert
  const ldaps = new URL(s.url).protocol === 'ldaps:'
  return new Client({ url: s.url, timeout: 10_000, connectTimeout: 10_000, ...(ldaps ? { tlsOptions } : {}) })
}

async function connect(s: LdapSettings): Promise<Client> {
  const tls = ldapTlsProblem(s)
  if (tls) throw new LdapRefusal('tls_required', tls)
  const c = newClient(s)
  try {
    if (new URL(s.url).protocol === 'ldap:' && s.startTls) await c.startTLS({ rejectUnauthorized: s.verifyCert, ...(s.caCert ? { ca: s.caCert } : {}) })
  } catch (e: any) {
    await c.unbind().catch(() => undefined)
    throw new LdapRefusal('unreachable', `The directory could not start an encrypted connection: ${String(e?.message ?? e).slice(0, 140)}`)
  }
  return c
}

async function serviceBind(c: Client, s: LdapSettings, bindPassword: string): Promise<void> {
  if (!s.bindDn) return   // anonymous search, as chosen
  try { await c.bind(s.bindDn, bindPassword) } catch (e: any) {
    throw new LdapRefusal('unreachable', `HyperProx's search account could not sign in to the directory: ${String(e?.message ?? e).slice(0, 120)}`)
  }
}

export const productionLdap: LdapDirectory = {
  async authenticate(s, bindPassword, username, password) {
    if (!username || username.length > 256 || /[\u0000-\u001f]/.test(username)) throw new LdapRefusal('bad_input', 'Enter your user name.')
    if (!password || password.length > 1024 || password.includes('\u0000')) throw new LdapRefusal('bad_input', 'Enter your password.')
    const svc = await connect(s)
    let dn = '', attrs: Record<string, unknown> = {}
    try {
      await serviceBind(svc, s, bindPassword)
      const found = await svc.search(s.userBase, {
        scope: 'sub', filter: fillFilter(s.userFilter, { username }), sizeLimit: 2,
        attributes: ['dn', s.emailAttr, s.nameAttr, s.groupAttr, 'uid', 'cn', 'sAMAccountName'].filter(Boolean),
      }).catch((e: any) => { if (/size/i.test(String(e?.message))) return { searchEntries: [{}, {}] } as any; throw new LdapRefusal('unreachable', `The directory search failed: ${String(e?.message ?? e).slice(0, 120)}`) })
      const entries = found.searchEntries
      if (entries.length === 0) throw new LdapRefusal('not_found', 'No such user.')
      if (entries.length > 1) throw new LdapRefusal('ambiguous', 'More than one directory entry matches that name.')
      dn = String(entries[0].dn); attrs = entries[0] as Record<string, unknown>
    } finally { await svc.unbind().catch(() => undefined) }

    // Prove the password as the person, on a fresh connection.
    const user = await connect(s)
    try { await user.bind(dn, password) } catch (e: any) {
      if (/InvalidCredentials|49|invalid/i.test(String(e?.name ?? e?.message))) throw new LdapRefusal('bad_credentials', 'Wrong password.')
      throw new LdapRefusal('unreachable', `The directory could not check the password: ${String(e?.message ?? e).slice(0, 120)}`)
    } finally { await user.unbind().catch(() => undefined) }

    let groups = many(attrs[s.groupAttr])
    if (s.groupBase) {
      const g = await connect(s)
      try {
        await serviceBind(g, s, bindPassword)
        const r = await g.search(s.groupBase, { scope: 'sub', filter: fillFilter(s.groupFilter, { username, dn }), attributes: ['dn', 'cn'], sizeLimit: 500 })
        groups = r.searchEntries.map(e => String(e.dn))
      } catch (e: any) {
        throw new LdapRefusal('unreachable', `The group search failed: ${String(e?.message ?? e).slice(0, 120)}`)
      } finally { await g.unbind().catch(() => undefined) }
    }
    return { dn, username: username.trim(), email: one(attrs[s.emailAttr]).trim().toLowerCase().slice(0, 254), name: one(attrs[s.nameAttr]).slice(0, 120), groups }
  },

  async check(s, bindPassword, sampleUsername) {
    const c = await connect(s)
    try {
      await serviceBind(c, s, bindPassword)
      const r = await c.search(s.userBase, { scope: 'sub', filter: sampleUsername ? fillFilter(s.userFilter, { username: sampleUsername }) : '(objectClass=*)', sizeLimit: 50, attributes: ['dn', s.groupAttr] })
        .catch((e: any) => { throw new LdapRefusal('unreachable', `The user search failed: ${String(e?.message ?? e).slice(0, 120)}`) })
      return { bound: true, users: r.searchEntries.length, ...(sampleUsername && r.searchEntries[0] ? { groupsFor: many((r.searchEntries[0] as any)[s.groupAttr]).slice(0, 30) } : {}) }
    } finally { await c.unbind().catch(() => undefined) }
  },
}
