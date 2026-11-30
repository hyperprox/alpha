// =============================================================================
//  HyperProx — Authentik: the live wiring
//
//  Settings (address, API token) are plug-in settings in the vault; the token is read here, inside core code, and sent
//  only as the Authorization header to that address. It is scrubbed out of every error. "Connect HyperProx as an app"
//  is a single-sign-on connector: it makes the OAuth2 provider and the application (each only if missing, read back),
//  makes the three HyperProx groups, and hands back the provider's client ID and secret for the owner's route to keep
//  in the vault.
// =============================================================================

import { auditOrThrow } from '../audit'
import { registerSsoConnector, SsoConnectorRefusal, loadSso } from '../sso'
import { SsoPluginRefusal, baseUrl, jsonClient, settingsOf } from '../sso-plugins/common'
import { APP_SLUG, AuthentikService, SSO_GROUPS, type AkDeps, type AkIo } from './service'

export * from './service'
export const PLUGIN_ID = 'authentik'

export function authentikIo(s: Record<string, string>, fetchImpl: typeof fetch = fetch): AkIo | null {
  if (!s.url || !s.token) return null
  const c = jsonClient(baseUrl(s.url, 'Authentik'), [s.token], { Authorization: `Bearer ${s.token}` }, fetchImpl)
  return {
    get: p => c(p, { method: 'GET' }),
    post: (p, body) => c(p, { method: 'POST', body: body ?? {} }),
    patch: (p, body) => c(p, { method: 'PATCH', body }),
  }
}

export function productionAuthentik(): AuthentikService {
  const deps: AkDeps = {
    io: async () => authentikIo(await settingsOf(PLUGIN_ID)),
    signInConnected: async () => {
      const [{ config }, s] = await Promise.all([loadSso(), settingsOf(PLUGIN_ID)])
      return !!(config.oidc.enabled && config.oidc.issuer && s.url && config.oidc.issuer.startsWith(`${s.url.replace(/\/+$/, '')}/application/o/`))
    },
    audit: (a, d) => auditOrThrow(a, 'plugin:authentik', d),
  }
  return new AuthentikService(deps)
}

let svc: AuthentikService | null = null
export function authentikService(): AuthentikService { return svc ?? (svc = productionAuthentik()) }
export function setAuthentikService(s: AuthentikService | null): void { svc = s }

const list = (r: any): any[] => (Array.isArray(r?.results) ? r.results : [])
const SCOPES = ['openid', 'email', 'profile'] as const

/** Make (or find) the provider and the application; read both back. Returns what HyperProx needs. */
export async function ensureHyperproxApp(io: AkIo, redirectUri: string): Promise<{ clientId: string; clientSecret: string; created: boolean }> {
  const flow = list(await io.get('/api/v3/flows/instances/?slug=default-provider-authorization-implicit-consent'))[0]
  if (!flow?.pk) throw new SsoConnectorRefusal('no_flow', 'Authentik has no flow called default-provider-authorization-implicit-consent. Add it back (it ships with Authentik) and try again.')
  const maps: string[] = []
  const mapRows = list(await io.get('/api/v3/propertymappings/provider/scope/?page_size=100').catch(() => io.get('/api/v3/propertymappings/scope/?page_size=100')))
  for (const sc of SCOPES) {
    const m = mapRows.find((x: any) => x?.scope_name === sc && /^goauthentik\.io\//.test(String(x?.managed ?? ''))) ?? mapRows.find((x: any) => x?.scope_name === sc)
    if (m?.pk) maps.push(String(m.pk))
  }
  if (maps.length < SCOPES.length) throw new SsoConnectorRefusal('no_scopes', 'Authentik is missing its standard openid, email or profile scopes, so HyperProx cannot ask for them.')
  const key = list(await io.get('/api/v3/crypto/certificatekeypairs/?has_key=true&page_size=20'))[0]
  if (!key?.pk) throw new SsoConnectorRefusal('no_key', 'Authentik has no signing key. Make a certificate in Authentik (System, Certificates) and try again.')

  const existing = list(await io.get(`/api/v3/providers/oauth2/?name=${encodeURIComponent('HyperProx')}`)).find((p: any) => p?.name === 'HyperProx')
  let provider = existing
  let created = false
  if (!provider) {
    const common = { name: 'HyperProx', authorization_flow: flow.pk, client_type: 'confidential', signing_key: key.pk, property_mappings: maps }
    // Newer Authentik versions take a list of {matching_mode, url}; older ones a plain string. Try the new shape first.
    try { provider = await io.post('/api/v3/providers/oauth2/', { ...common, redirect_uris: [{ matching_mode: 'strict', url: redirectUri }] }) }
    catch { provider = await io.post('/api/v3/providers/oauth2/', { ...common, redirect_uris: redirectUri }) }
    created = true
  } else {
    const uris = Array.isArray(provider.redirect_uris) ? provider.redirect_uris.map((r: any) => (typeof r === 'string' ? r : String(r?.url ?? ''))) : String(provider.redirect_uris ?? '').split('\n')
    if (!uris.includes(redirectUri)) {
      try { await io.patch(`/api/v3/providers/oauth2/${provider.pk}/`, { redirect_uris: [{ matching_mode: 'strict', url: redirectUri }] }) }
      catch { await io.patch(`/api/v3/providers/oauth2/${provider.pk}/`, { redirect_uris: redirectUri }) }
    }
  }
  const back = await io.get(`/api/v3/providers/oauth2/${provider.pk}/`)
  const uriBack = Array.isArray(back?.redirect_uris) ? back.redirect_uris.map((r: any) => (typeof r === 'string' ? r : String(r?.url ?? ''))).join('\n') : String(back?.redirect_uris ?? '')
  if (!back?.client_id || !back?.client_secret || !uriBack.includes(redirectUri)) throw new SsoConnectorRefusal('not_applied', 'Authentik did not keep the provider: it reads back without the return address or secret.')

  const app = list(await io.get(`/api/v3/core/applications/?slug=${APP_SLUG}`)).find((a: any) => a?.slug === APP_SLUG)
  if (!app) await io.post('/api/v3/core/applications/', { name: 'HyperProx', slug: APP_SLUG, provider: provider.pk })
  else if (String(app.provider) !== String(provider.pk)) await io.patch(`/api/v3/core/applications/${APP_SLUG}/`, { provider: provider.pk })
  const appBack = list(await io.get(`/api/v3/core/applications/?slug=${APP_SLUG}`)).find((a: any) => a?.slug === APP_SLUG)
  if (!appBack || String(appBack.provider) !== String(provider.pk)) throw new SsoConnectorRefusal('not_applied', 'Authentik did not keep the application HyperProx.')
  return { clientId: String(back.client_id), clientSecret: String(back.client_secret), created }
}

export function installAuthentikConnector(
  service: () => AuthentikService = authentikService,
  settings: () => Promise<Record<string, string>> = () => settingsOf(PLUGIN_ID),
  ioFor: (s: Record<string, string>) => AkIo | null = s => authentikIo(s),
): void {
  registerSsoConnector({
    app: PLUGIN_ID,
    async connect({ redirectUri, body }) {
      const s = await settings()
      const io = ioFor(s)
      if (!io) throw new SsoConnectorRefusal('not_connected', 'Authentik is not connected yet. Add its address and an API token in the plug-in\'s settings first.')
      const url = baseUrl(s.url, 'Authentik')
      if (url.startsWith('http://') && body.insecure !== true) throw new SsoConnectorRefusal('tls_required', 'Authentik is reachable only over http://, which sends sign-ins unencrypted. Put it behind https, or on a trusted lab network only, allow an unencrypted provider.')
      let r: Awaited<ReturnType<typeof ensureHyperproxApp>>
      try { r = await ensureHyperproxApp(io, redirectUri) }
      catch (e) { if (e instanceof SsoConnectorRefusal || e instanceof SsoPluginRefusal) throw e; throw new SsoConnectorRefusal('provider_failed', `Authentik did not accept the setup (${String((e as any)?.message ?? e).slice(0, 120)}). Nothing in HyperProx was changed.`) }
      const made = await service().makeGroups(SSO_GROUPS)
      return {
        oidc: { issuer: `${url}/application/o/${APP_SLUG}`, clientId: r.clientId, label: 'Authentik', scopes: 'openid profile email', groupsClaim: 'groups', authMethod: 'basic', insecureHttp: url.startsWith('http://') },
        oidcClientSecret: r.clientSecret,
        mapping: { admin: ['hyperprox-admins'], operator: ['hyperprox-operators'], viewer: ['hyperprox-viewers'] },
        summary: `Authentik is ready as a sign-in: ${r.created ? 'made the provider and the application HyperProx' : 'the provider and application HyperProx already existed and were checked'}${made.length ? `, and made the groups ${made.join(', ')}` : ''}. Put people in hyperprox-admins, hyperprox-operators or hyperprox-viewers to give them a role.`,
      }
    },
  })
}
installAuthentikConnector()
