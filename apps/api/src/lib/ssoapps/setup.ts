// =============================================================================
//  HyperProx — LLDAP, Authelia and Authentik: the chores after the install
//
//  Waits for the app, proves that the generated sign-in HyperProx just made really works (LLDAP: the administrator logs in;
//  Authentik: the bootstrap API token reads its own user; Authelia: its container runs on the configuration it was given),
//  then connects the app's plug-in. LLDAP's plug-in holds the address and the administrator login, Authentik's the address
//  and the API token, Authelia's the address and the configuration folder. Each goes into the plug-in's settings, which the
//  vault keeps; nothing is printed. A plug-in that is not present, or one already following another install, is said and left
//  as it is: the install itself stands. Using the app as HyperProx's sign-in is NOT done here: the owner does that on the
//  plug-in's page, with the master password.
// =============================================================================

import type { Http, StepRef } from '../arr/setup'
import { AUTHELIA_CONFIG_DIR, AUTHELIA_PORT, AUTHENTIK_PORT, LLDAP_PORT, SSO_APP_NAMES, type SsoAppId } from './recipe'

export const SSO_SETUP_STEPS = [
  { id: 'sso-ready', label: 'Wait for it to answer' },
  { id: 'sso-check', label: 'Check that the generated sign-in works' },
  { id: 'sso-plugin', label: 'Connect its plug-in' },
] as const

export interface SsoAppSetupInput {
  app: SsoAppId
  ip: string
  admin: { user: string; password: string }
  /** Authentik's bootstrap API token (the vault's bootstrap_token). */
  token?: string
}

export interface SsoAppSetupDeps {
  http: Http
  wait(ms: number): Promise<unknown>
  /** A script in the container, as root. */
  sh(script: string, timeoutMs: number): Promise<{ code: number; output: string }>
  savePluginSettings(id: string, values: Record<string, string>): Promise<void>
  /** What the plug-in holds now, so an app that is already connected is never replaced by this one. */
  pluginSettings(id: string): Promise<Record<string, string>>
}

const j = (body: string): any => { try { return JSON.parse(body) } catch { return null } }
const PORT: Record<SsoAppId, number> = { lldap: LLDAP_PORT, authelia: AUTHELIA_PORT, authentik: AUTHENTIK_PORT }
const READY: Record<SsoAppId, { path: string; ok: (s: number) => boolean; tries: number }> = {
  lldap: { path: '/', ok: s => s === 200, tries: 60 },
  authelia: { path: '/api/health', ok: s => s === 200, tries: 60 },
  // The first start runs the database migrations.
  authentik: { path: '/-/health/ready/', ok: s => s === 200 || s === 204, tries: 120 },
}

export const ssoAppUrl = (app: SsoAppId, ip: string) => `http://${ip}:${PORT[app]}`

export async function runSsoAppSetup(i: SsoAppSetupInput, step: (id: string) => StepRef, d: SsoAppSetupDeps): Promise<{ url: string; connected: boolean }> {
  const base = ssoAppUrl(i.app, i.ip), name = SSO_APP_NAMES[i.app], rd = READY[i.app]

  const s1 = step('sso-ready')
  let up = false
  for (let n = 0; n < rd.tries && !up; n++) {
    const r = await d.http({ method: 'GET', url: `${base}${rd.path}`, timeoutMs: 5000 }).catch(() => null)
    if (r && rd.ok(r.status)) up = true; else await d.wait(5000)
  }
  if (!up) throw new Error(`${name} did not answer within ${Math.round(rd.tries * 5 / 60)} minutes. Check its containers (docker compose logs) and try again.`)
  s1.status = 'done'; s1.detail = `${name} answers.`

  const s2 = step('sso-check')
  if (i.app === 'lldap') {
    const r = await d.http({ method: 'POST', url: `${base}/auth/simple/login`, json: { username: i.admin.user, password: i.admin.password }, timeoutMs: 20_000 })
    if (r.status !== 200 || typeof j(r.body)?.token !== 'string') throw new Error(`LLDAP would not sign the administrator in (it answered ${r.status}). The generated password is in the vault; check the container's logs.`)
    s2.detail = 'The administrator signs in.'
  } else if (i.app === 'authentik') {
    if (!i.token) throw new Error('Authentik\'s bootstrap token was not kept, so HyperProx cannot connect to it.')
    const r = await d.http({ method: 'GET', url: `${base}/api/v3/core/users/me/`, headers: { authorization: `Bearer ${i.token}` }, timeoutMs: 20_000 })
    if (r.status !== 200 || !j(r.body)?.user?.username) throw new Error(`Authentik refused HyperProx's bootstrap API token (it answered ${r.status}). It is in the vault as bootstrap_token; check the server's logs.`)
    s2.detail = 'The bootstrap API token reads its own user.'
  } else {
    const r = await d.sh(`set -e
test -s ${AUTHELIA_CONFIG_DIR}/configuration.yml
test "$(docker inspect -f '{{.State.Running}}' authelia)" = true`, 60_000)
    if (r.code !== 0) throw new Error('The Authelia container is not running on its configuration. Check it (docker logs authelia).')
    s2.detail = 'Authelia runs on the configuration HyperProx wrote.'
  }
  s2.status = 'done'

  const s3 = step('sso-plugin')
  const settings: Record<string, string> =
    i.app === 'lldap' ? { url: base, username: i.admin.user, password: i.admin.password }
    : i.app === 'authentik' ? { url: base, token: i.token! }
    : { url: base, config_path: AUTHELIA_CONFIG_DIR }
  let connected = false
  try {
    const held = await d.pluginSettings(i.app).catch(() => ({} as Record<string, string>))
    if (held.url) { s3.status = 'skipped'; s3.detail = `The ${name} plug-in already follows another install, so it was left as it is.` }
    else { await d.savePluginSettings(i.app, settings); connected = true; s3.status = 'done'; s3.detail = `The ${name} plug-in is connected.` }
  } catch (e: any) {
    // The install stands; the plug-in can be connected by hand from its page.
    s3.status = 'skipped'; s3.detail = `${name} is installed and working, but its plug-in could not be connected (${String(e?.message ?? e).slice(0, 160)}). Open the plug-in and connect it there.`
  }
  return { url: base, connected }
}
