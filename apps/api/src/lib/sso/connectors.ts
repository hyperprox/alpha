// =============================================================================
//  HyperProx — Single sign-on: "use this as HyperProx's sign-in"
//
//  The Authentik, Authelia and LLDAP plug-ins (and the Catalogue's last step) each know how to prepare the provider side
//  (make an OIDC client, find the directory's addresses) and hand back the HyperProx side as a connector result. The
//  route POST /api/sso/connect/:app (routes/sso.ts) is the only thing that applies it, and it is the owner's act with
//  the master password, exactly like saving the settings by hand: changing who can sign in is never a plug-in's decision.
// =============================================================================

import type { LdapSettings, OidcSettings, SsoConfig, SsoRole } from './config'

export interface ConnectorResult {
  oidc?: Partial<OidcSettings>
  ldap?: Partial<LdapSettings>
  oidcClientSecret?: string
  ldapBindPassword?: string
  /** Suggested group names per role (merged in only where the owner has none yet). */
  mapping?: Partial<Record<SsoRole, string[]>>
  /** What was prepared on the provider's side, in plain words (shown to the owner). */
  summary: string
}

export interface SsoConnector {
  app: string
  /** `publicUrl` is HyperProx's saved address (the return address is built from it); `body` is what the page sent. */
  connect(input: { publicUrl: string; redirectUri: string; body: Record<string, unknown>; actor: string }): Promise<ConnectorResult>
}

const connectors = new Map<string, SsoConnector>()
export function registerSsoConnector(c: SsoConnector): void { connectors.set(c.app, c) }
export function ssoConnector(app: string): SsoConnector | null { return connectors.get(app) ?? null }
export function ssoConnectorApps(): string[] { return [...connectors.keys()] }

/** Merge a connector's result into the saved settings. Turns on only the way in it prepared. */
export function applyConnectorResult(cur: SsoConfig, r: ConnectorResult): SsoConfig {
  const next: SsoConfig = { ...cur, oidc: { ...cur.oidc, ...(r.oidc ?? {}) }, ldap: { ...cur.ldap, ...(r.ldap ?? {}) }, mapping: { ...cur.mapping } }
  if (r.oidc) next.oidc.enabled = true
  if (r.ldap) next.ldap.enabled = true
  for (const role of ['viewer', 'operator', 'admin'] as const) if (r.mapping?.[role]?.length && !cur.mapping[role].length) next.mapping[role] = r.mapping[role]!
  return next
}

/** A connector that cannot do what was asked, in words for the owner (the route answers it with a 4xx). */
export class SsoConnectorRefusal extends Error {
  constructor(public code: string, message: string, public status = 409) { super(message); this.name = 'SsoConnectorRefusal' }
}
