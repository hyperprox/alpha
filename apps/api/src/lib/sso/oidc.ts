// =============================================================================
//  HyperProx — Single sign-on: OpenID Connect
//
//  The standard authorization-code flow with PKCE (S256), a random state and a random nonce, through `openid-client`
//  (which checks the ID token's signature against the provider's own keys, its issuer, its audience (our client ID),
//  its expiry and our nonce, and that the state and the issuer in the return address match). Nothing here is
//  written by hand except the choice of what to ask for and what to read back.
//
//  The provider is reached only at the address the owner saved (issuer), over https unless the owner ticked the
//  lab option. Discovery must name the same issuer, or it is refused.
// =============================================================================

import * as client from 'openid-client'
import type { OidcSettings } from './config'

export interface OidcIdentity { sub: string; email: string; emailVerified: boolean | null; name: string; groups: unknown }

export interface OidcProvider {
  authorizationUrl(a: { redirectUri: string; state: string; nonce: string; verifier: string; scopes: string }): Promise<string>
  /** Exchanges the code and validates the ID token. Throws OidcRefusal with a code on any failure. */
  exchange(a: { callbackUrl: string; redirectUri: string; state: string; nonce: string; verifier: string; groupsClaim: string }): Promise<OidcIdentity>
}

export type OidcFactory = (settings: OidcSettings, clientSecret: string) => Promise<OidcProvider>

export class OidcRefusal extends Error {
  constructor(readonly code: 'idp_unreachable' | 'idp_refused' | 'token_invalid' | 'no_identity', message: string) { super(message); this.name = 'OidcRefusal' }
}

const CONFIG_TTL_MS = 5 * 60_000
const cache = new Map<string, { at: number; config: client.Configuration }>()
export function resetOidcCache(): void { cache.clear() }

async function configurationFor(s: OidcSettings, secret: string): Promise<client.Configuration> {
  const key = [s.issuer, s.clientId, s.authMethod, s.insecureHttp, secret].join('\n')
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CONFIG_TTL_MS) return hit.config
  try {
    const auth = !secret ? client.None() : s.authMethod === 'post' ? client.ClientSecretPost(secret) : client.ClientSecretBasic(secret)
    const config = await client.discovery(new URL(s.issuer), s.clientId, secret ? { client_secret: secret } : undefined, auth,
      s.insecureHttp ? { execute: [client.allowInsecureRequests], timeout: 10 } as any : { timeout: 10 } as any)
    cache.set(key, { at: Date.now(), config })
    if (cache.size > 20) cache.delete(cache.keys().next().value as string)
    return config
  } catch (e: any) {
    throw new OidcRefusal('idp_unreachable', `Could not read the provider's settings from its address: ${String(e?.message ?? e).slice(0, 160)}`)
  }
}

/** The real thing. Tests pass their own OidcFactory (lib/sso/service.ts takes it as a dependency). */
export const productionOidc: OidcFactory = async (s, secret) => {
  const config = await configurationFor(s, secret)
  return {
    async authorizationUrl(a) {
      const params: Record<string, string> = {
        redirect_uri: a.redirectUri, scope: ensureOpenid(a.scopes), state: a.state, nonce: a.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(a.verifier), code_challenge_method: 'S256', response_type: 'code',
      }
      return client.buildAuthorizationUrl(config, params).href
    },
    async exchange(a) {
      let tokens
      try {
        tokens = await client.authorizationCodeGrant(config, new URL(a.callbackUrl), {
          pkceCodeVerifier: a.verifier, expectedState: a.state, expectedNonce: a.nonce, idTokenExpected: true,
        }, { redirect_uri: a.redirectUri })
      } catch (e: any) {
        // An error from the provider ("access_denied") versus an answer that failed our checks (signature, issuer, audience, nonce, expiry).
        const code = String(e?.error ?? e?.code ?? '')
        if (e?.error) throw new OidcRefusal('idp_refused', `The provider refused the sign-in (${code}).`)
        throw new OidcRefusal(/fetch|ECONN|ENOTFOUND|timeout|network/i.test(String(e?.message)) ? 'idp_unreachable' : 'token_invalid', `The sign-in answer failed validation (${code || String(e?.message ?? e).slice(0, 120)}).`)
      }
      const claims = tokens.claims()
      if (!claims || typeof claims.sub !== 'string' || !claims.sub) throw new OidcRefusal('no_identity', 'The provider sent no identity.')
      let merged: Record<string, unknown> = { ...claims }
      // Many providers keep email and groups out of the ID token: ask the provider's userinfo for what is missing. Its
      // subject must be the same person (checked by the library).
      if ((merged.email === undefined || merged[a.groupsClaim] === undefined) && tokens.access_token) {
        try { merged = { ...(await client.fetchUserInfo(config, tokens.access_token, claims.sub)), ...merged } } catch { /* the ID token alone is used */ }
      }
      const email = typeof merged.email === 'string' ? merged.email.trim().toLowerCase().slice(0, 254) : ''
      const name = String(merged.name ?? merged.preferred_username ?? '').slice(0, 120)
      return {
        sub: claims.sub.slice(0, 200), email, name, groups: merged[a.groupsClaim],
        emailVerified: typeof merged.email_verified === 'boolean' ? merged.email_verified : null,
      }
    },
  }
}

export function ensureOpenid(scopes: string): string {
  const s = scopes.split(/\s+/).filter(Boolean)
  if (!s.includes('openid')) s.unshift('openid')
  return s.join(' ')
}
