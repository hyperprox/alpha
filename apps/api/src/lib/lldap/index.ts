// =============================================================================
//  HyperProx — LLDAP: the live wiring
//
//  The plug-in's settings (address, admin login, the LDAP address and base DN) live in the vault as plug-in settings;
//  the admin password is a secret setting and is read here, inside core code, to make a short-lived login token. It is
//  never returned, logged, audited or put in an error (errors have it scrubbed). "Connect as sign-in" is registered
//  as a single-sign-on connector: it makes sure the three HyperProx groups exist and hands back the directory settings.
// =============================================================================

import { auditOrThrow } from '../audit'
import { registerSsoConnector, SsoConnectorRefusal, loadSso } from '../sso'
import { SsoPluginRefusal, baseUrl, jsonClient, settingsOf } from '../sso-plugins/common'
import { LldapService, SSO_GROUPS, isWeakPassword, type LldapDeps, type LldapIo } from './service'

export * from './service'
export const PLUGIN_ID = 'lldap'

const BASE_DN = /^(dc|o|ou|c)=[^,=]+(,(dc|o|ou|c)=[^,=]+)*$/i

export async function lldapIo(s: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<LldapIo | null> {
  if (!s.url || !s.admin_user || !s.admin_password) return null
  const base = baseUrl(s.url, 'LLDAP')
  const hide = [s.admin_password]
  const plain = jsonClient(base, hide, {}, fetchImpl)
  const login = await plain('/auth/simple/login', { method: 'POST', body: { username: s.admin_user, password: s.admin_password } })
    .catch((e: any) => { throw new SsoPluginRefusal('login_failed', `LLDAP did not accept the administrator login (${String(e?.message ?? e).slice(0, 100)}). Check the plug-in's settings.`, 409) })
  const token = typeof login?.token === 'string' ? login.token : ''
  if (!token) throw new SsoPluginRefusal('login_failed', 'LLDAP did not give a login token. Check the plug-in\'s settings.', 409)
  const authed = jsonClient(base, [...hide, token], { Authorization: `Bearer ${token}` }, fetchImpl)
  return {
    async gql(query, variables) {
      const r = await authed('/api/graphql', { method: 'POST', body: { query, variables: variables ?? {} } })
      if (r?.errors?.length) throw new Error(String(r.errors[0]?.message ?? 'LLDAP refused the request').slice(0, 160))
      return r?.data
    },
    async resetLink(userId) {
      await authed(`/auth/reset/step1/${encodeURIComponent(userId)}`, { method: 'GET' })
      return true
    },
  }
}

/** The LDAP address to sign in against, and how it is protected; or a refusal in words. */
export function ldapTarget(s: Record<string, string>, body: Record<string, unknown>): { url: string; startTls: boolean; insecure: boolean } {
  let url = (s.ldap_url ?? '').trim()
  if (!url) {
    const web = new URL(baseUrl(s.url, 'LLDAP'))
    url = web.protocol === 'https:' ? `ldaps://${web.hostname}:6360` : `ldap://${web.hostname}:3890`
  }
  let u: URL
  try { u = new URL(url) } catch { throw new SsoConnectorRefusal('bad_settings', 'The LDAP address in the plug-in\'s settings must look like ldaps://host:6360.') }
  if (u.protocol === 'ldaps:') return { url, startTls: false, insecure: false }
  if (u.protocol !== 'ldap:') throw new SsoConnectorRefusal('bad_settings', 'The LDAP address must start with ldaps:// or ldap://.')
  if (body.startTls === true) return { url, startTls: true, insecure: false }
  if (body.insecure === true) return { url, startTls: false, insecure: true }
  throw new SsoConnectorRefusal('tls_required', 'LLDAP is only reachable over plain ldap://, which sends passwords unencrypted. Turn on LDAPS in LLDAP (and put its ldaps:// address in the plug-in settings), tick StartTLS if your LLDAP offers it, or on a trusted lab network only, allow unencrypted LDAP.')
}

export function productionLldap(): LldapService {
  const deps: LldapDeps = {
    io: async () => lldapIo(await settingsOf(PLUGIN_ID)),
    admin: async () => { const s = await settingsOf(PLUGIN_ID); return { user: s.admin_user ?? '', weakPassword: isWeakPassword(s.admin_password ?? '') } },
    signInConnected: async () => {
      const [{ config }, s] = await Promise.all([loadSso(), settingsOf(PLUGIN_ID)])
      if (!config.ldap.enabled || !config.ldap.url || !s.url) return false
      try { return new URL(config.ldap.url).hostname === new URL(s.ldap_url || s.url).hostname } catch { return false }
    },
    audit: (a, d) => auditOrThrow(a, 'plugin:lldap', d),
  }
  return new LldapService(deps)
}

let svc: LldapService | null = null
export function lldapService(): LldapService { return svc ?? (svc = productionLldap()) }
export function setLldapService(s: LldapService | null): void { svc = s }

/** "Connect as sign-in": the HyperProx groups made, the directory's settings handed back; the owner's route applies them. */
export function installLldapConnector(service: () => LldapService = lldapService, settings: () => Promise<Record<string, string>> = () => settingsOf(PLUGIN_ID)): void {
  registerSsoConnector({
    app: PLUGIN_ID,
    async connect({ body, actor }) {
      const s = await settings()
      if (!s.url || !s.admin_user || !s.admin_password) throw new SsoConnectorRefusal('not_connected', 'LLDAP is not connected yet. Add its address and administrator login in the plug-in\'s settings first.')
      const base = (s.base_dn ?? '').trim()
      if (!BASE_DN.test(base)) throw new SsoConnectorRefusal('need_base_dn', 'Add LLDAP\'s base DN (for example dc=example,dc=com) in the plug-in\'s settings first.')
      const target = ldapTarget(s, body)
      // The account HyperProx searches with: a read-only account the owner made (preferred), or the administrator login.
      const bindUser = typeof body.bindUser === 'string' ? body.bindUser.trim() : ''
      const bindPass = typeof body.bindPassword === 'string' ? body.bindPassword : ''
      let who: string, pass: string
      if (bindUser && bindPass) { who = bindUser; pass = bindPass }
      else if (body.useAdmin === true) { who = s.admin_user; pass = s.admin_password }
      else throw new SsoConnectorRefusal('need_bind', 'Choose the account HyperProx searches LLDAP with: a read-only account (a person in the group lldap_strict_readonly) with its password, or tick "use the administrator login". A read-only account is safer.')
      if (!/^[A-Za-z0-9._@-]{1,64}$/.test(who)) throw new SsoConnectorRefusal('bad_input', 'That account name has characters LLDAP does not use.')
      const svc = service()
      const made = await svc.makeGroups(SSO_GROUPS)
      return {
        ldap: {
          url: target.url, startTls: target.startTls, insecure: target.insecure, verifyCert: true, label: 'LLDAP',
          bindDn: `uid=${who},ou=people,${base}`, userBase: `ou=people,${base}`, userFilter: '(uid={username})',
          emailAttr: 'mail', nameAttr: 'displayName', groupAttr: 'memberOf', groupBase: '', groupFilter: '(member={dn})',
        },
        ldapBindPassword: pass,
        mapping: { admin: ['hyperprox-admins'], operator: ['hyperprox-operators'], viewer: ['hyperprox-viewers'] },
        summary: `LLDAP is ready as a sign-in: ${made.length ? `made the groups ${made.join(', ')}` : 'the groups hyperprox-admins, hyperprox-operators and hyperprox-viewers already exist'}, and the directory settings are filled in. Put people in those groups to give them a role.`,
      }
    },
  })
}
installLldapConnector()
