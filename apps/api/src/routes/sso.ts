// =============================================================================
//  HyperProx — Single sign-on routes
//
//  Public (no session yet; lib/roles.ts SSO_PUBLIC), under /api/auth/sso:
//    GET  /providers        which buttons the sign-in page shows (none while HyperProx is locked)
//    GET  /oidc/start       redirect to the identity provider (PKCE, state, nonce)
//    GET  /oidc/callback    the provider's return: validate, make an SSO session, redirect
//    POST /ldap/sign-in     the directory form: { username, password }
//  Signed in, under /api/sso (lib/roles.ts SSO_ADMIN):
//    GET  /settings         admin: the settings (never a secret) and the return address to give the provider
//    PUT  /settings         owner + master password: save; ends every single-sign-on session
//    POST /test/oidc|ldap   admin: check the SAVED settings against the provider; changes nothing
//    POST /connect/:app     owner + master password: apply what a plug-in prepared (lib/sso/connectors.ts)
//  None of these can unlock HyperProx, and a session they make is never a vault session (lib/sso/service.ts).
// =============================================================================

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { addSession, allSessions, buildAuthCookie, removeSession, requestIsHttps, SESSION_SECONDS, isSsoSid } from '../lib/auth'
import { auditOrThrow } from '../lib/audit'
import { securityEvent } from '../lib/security-events'
import { AttemptLimiter } from '../lib/auth-limits'
import { requestHost } from '../lib/gate'
import {
  configProblem, loadSso, normaliseConfig, oidcRedirectUri, publicView, saveSso,
  SsoRefusal, ssoService, applyConnectorResult, ssoConnector, productionOidc, productionLdap, type SsoConfig,
} from '../lib/sso'
import { isUnlocked } from '../lib/vault/state'

export const FLOW_COOKIE = 'hpx_sso_flow'
/** Failed directory sign-ins per user name: 10 in 15 minutes, from any address. */
export const ldapLimiter = new AttemptLimiter(10, 15 * 60_000)
const LIMIT = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }

function cookieValue(req: FastifyRequest, name: string): string {
  const raw = req.headers.cookie
  if (typeof raw !== 'string') return ''
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return ''
}
const flowCookie = (value: string, maxAge: number, req: FastifyRequest) =>
  [`${FLOW_COOKIE}=${value}`, 'Path=/api/auth/sso', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`, ...(requestIsHttps(req.headers as any) ? ['Secure'] : [])].join('; ')

const STATUS: Record<string, number> = { locked: 423, disabled: 404, expired: 400, invalid: 400, idp_unreachable: 502, idp_refused: 401, token_invalid: 401, no_group: 403, unverified_email: 403, no_identity: 401, bad_credentials: 401, tls_required: 409, too_many_attempts: 429, unreachable: 502 }

export const ssoPublicRoutes: FastifyPluginAsync = async (fastify) => {
  /** The session, the cookie and the audit row for a successful single sign-in. */
  async function begin(req: FastifyRequest, reply: FastifyReply, g: { sid: string; email: string; role: any; userId: string; via: string; groups: number }) {
    // An audit row first: if it cannot be written, nobody is signed in.
    await auditOrThrow('sso.sign_in', g.via, { by: g.email, role: g.role, groups: g.groups, outcome: 'ok' })
    addSession({ sid: g.sid, email: g.email, role: g.role, userId: g.userId })
    const token = await reply.jwtSign({ sid: g.sid, email: g.email, role: g.role }, { expiresIn: `${SESSION_SECONDS}s` } as any)
    reply.header('Set-Cookie', buildAuthCookie(token, SESSION_SECONDS, req.headers))
    req.log.info({ who: g.email, role: g.role, via: g.via }, '[sso] signed in')
  }

  function failed(req: FastifyRequest, e: unknown): SsoRefusal {
    const r = e instanceof SsoRefusal ? e : new SsoRefusal('invalid', 'The sign-in could not be completed.')
    securityEvent(req, 'sso_sign_in_failed', r.code, r.who)
    return r
  }

  fastify.get('/providers', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { ok: true, ...(await ssoService().providers()) }
  })

  fastify.get('/oidc/start', LIMIT, async (req, reply) => {
    const back = (code: string) => reply.header('Set-Cookie', flowCookie('', 0, req)).redirect(`/login?sso_error=${encodeURIComponent(code)}`)
    try {
      const { url, flowId } = await ssoService().oidcStart((req.query as any)?.next)
      reply.header('Set-Cookie', flowCookie(flowId, 600, req))
      reply.header('Cache-Control', 'no-store')
      return reply.redirect(url)
    } catch (e) { return back(failed(req, e).code) }
  })

  fastify.get('/oidc/callback', LIMIT, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const clear = flowCookie('', 0, req)
    try {
      const grant = await ssoService().oidcCallback(req.url, cookieValue(req, FLOW_COOKIE))
      await begin(req, reply, grant)
      // Two cookies: the session and the cleared flow marker.
      const set = reply.getHeader('Set-Cookie')
      reply.header('Set-Cookie', [...(Array.isArray(set) ? set : set ? [String(set)] : []), clear])
      return reply.redirect(grant.next)
    } catch (e) {
      const r = failed(req, e)
      return reply.header('Set-Cookie', clear).redirect(`/login?sso_error=${encodeURIComponent(r.code)}`)
    }
  })

  fastify.post<{ Body: { username?: string; password?: string } }>('/ldap/sign-in', LIMIT, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : ''
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!username || !password) return reply.status(400).send({ ok: false, code: 'bad_credentials', error: 'Enter your user name and password.' })
    if (username.length > 256 || password.length > 1024) return reply.status(400).send({ ok: false, code: 'bad_credentials', error: 'That user name or password is too long.' })
    const key = username.toLowerCase()
    const wait = ldapLimiter.retryAfter(key)
    if (wait) {
      securityEvent(req, 'sso_sign_in_failed', 'too_many_attempts', username)
      reply.header('Retry-After', String(wait))
      return reply.status(429).send({ ok: false, code: 'too_many_attempts', error: `Too many failed attempts for this account. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.` })
    }
    try {
      const grant = await ssoService().ldapSignIn(username, password)
      ldapLimiter.clear(key)
      await begin(req, reply, grant)
      return { ok: true, user: { email: grant.email, role: grant.role }, expiresIn: SESSION_SECONDS }
    } catch (e) {
      const r = failed(req, e)
      if (r.code === 'bad_credentials') ldapLimiter.fail(key)
      return reply.status(STATUS[r.code] ?? 400).send({ ok: false, code: r.code, error: r.message })
    }
  })

}

export const ssoAdminRoutes: FastifyPluginAsync = async (fastify) => {

  const addressOf = (req: FastifyRequest, c: SsoConfig) => c.publicUrl || `${requestIsHttps(req.headers as any) ? 'https' : 'http'}://${requestHost(req)}`

  fastify.get('/settings', async (req, reply) => {
    if (!isUnlocked()) return reply.status(423).send({ ok: false, locked: true })
    const l = await loadSso()
    return {
      ok: true, settings: publicView(l), redirectUri: oidcRedirectUri(addressOf(req, l.config)),
      guessedAddress: addressOf(req, l.config),
      signedIn: allSessions().filter(s => isSsoSid(s.sid)).map(s => ({ email: s.email, role: s.role, since: s.lastSeen })).slice(0, 100),
    }
  })

  fastify.put<{ Body: { config?: unknown; oidcClientSecret?: unknown; ldapBindPassword?: unknown } }>('/settings', async (req, reply) => {
    const cfg = normaliseConfig(req.body?.config)
    const problem = configProblem(cfg)
    if (problem) return reply.status(400).send({ ok: false, code: 'invalid_settings', error: problem })
    const secret = (v: unknown) => (typeof v === 'string' ? v : undefined)
    await auditOrThrow('sso.settings.save', 'sso', {
      by: req.session?.email, oidc: cfg.oidc.enabled, ldap: cfg.ldap.enabled, viewerGroups: cfg.mapping.viewer.length,
      operatorGroups: cfg.mapping.operator.length, adminGroups: cfg.mapping.admin.length, defaultRole: cfg.defaultRole ?? 'none',
      secretsChanged: secret(req.body?.oidcClientSecret) ? 'oidc' : secret(req.body?.ldapBindPassword) ? 'ldap' : 'no',
    })
    await saveSso(cfg, { oidcClientSecret: secret(req.body?.oidcClientSecret), ldapBindPassword: secret(req.body?.ldapBindPassword) })
    const ended = allSessions().filter(s => isSsoSid(s.sid)).map(s => s.sid)
    for (const sid of ended) removeSession(sid)
    return { ok: true, endedSessions: ended.length, settings: publicView(await loadSso()) }
  })

  fastify.post('/test/oidc', async (_req, reply) => {
    if (!isUnlocked()) return reply.status(423).send({ ok: false, locked: true })
    const { config: c, secrets } = await loadSso()
    if (!c.oidc.issuer) return reply.send({ ok: false, error: 'Save the provider address first.' })
    try {
      const p = await productionOidc(c.oidc, secrets.oidcClientSecret)
      const url = new URL(await p.authorizationUrl({ redirectUri: oidcRedirectUri(c.publicUrl || 'https://example.invalid'), state: 's', nonce: 'n', verifier: randomBytes(32).toString('base64url'), scopes: c.oidc.scopes }))
      return { ok: true, message: `The provider answered and its address matches. Sign-in would go to ${url.origin}.`, redirectUri: oidcRedirectUri(c.publicUrl || 'https://hyperprox.example') }
    } catch (e: any) { return { ok: false, error: String(e?.message ?? e).slice(0, 300) } }
  })

  fastify.post<{ Body: { username?: string } }>('/test/ldap', async (req, reply) => {
    if (!isUnlocked()) return reply.status(423).send({ ok: false, locked: true })
    const { config: c, secrets } = await loadSso()
    if (!c.ldap.url) return reply.send({ ok: false, error: 'Save the directory address first.' })
    try {
      const sample = typeof req.body?.username === 'string' && req.body.username.trim() ? req.body.username.trim().slice(0, 256) : undefined
      const r = await productionLdap.check(c.ldap, secrets.ldapBindPassword, sample)
      return { ok: true, message: sample ? (r.users ? `Found ${sample}.` : `The search worked but found no user called ${sample}.`) : `The search account signed in and the user search saw ${r.users === 50 ? '50 or more' : r.users} entr${r.users === 1 ? 'y' : 'ies'}.`, groups: r.groupsFor }
    } catch (e: any) { return { ok: false, error: String(e?.message ?? e).slice(0, 300) } }
  })

  fastify.post<{ Params: { app: string }; Body: Record<string, unknown> }>('/connect/:app', async (req, reply) => {
    if (!isUnlocked()) return reply.status(423).send({ ok: false, locked: true })
    const conn = ssoConnector(req.params.app)
    if (!conn) return reply.status(404).send({ ok: false, code: 'unknown_app', error: 'HyperProx cannot connect that app to sign-in.' })
    const l = await loadSso()
    const publicUrl = l.config.publicUrl || (typeof req.body?.publicUrl === 'string' ? req.body.publicUrl.replace(/\/+$/, '') : '')
    if (!publicUrl) return reply.status(400).send({ ok: false, code: 'need_address', error: 'Enter the address people use to reach HyperProx first.' })
    await auditOrThrow('sso.connect', conn.app, { by: req.session?.email })
    const result = await conn.connect({ publicUrl, redirectUri: oidcRedirectUri(publicUrl), body: req.body ?? {}, actor: req.session?.email ?? '' })
    const next = applyConnectorResult({ ...l.config, publicUrl }, result)
    const problem = configProblem(next)
    if (problem) return reply.status(400).send({ ok: false, code: 'invalid_settings', error: problem })
    await saveSso(next, { oidcClientSecret: result.oidcClientSecret, ldapBindPassword: result.ldapBindPassword })
    for (const s of allSessions().filter(s => isSsoSid(s.sid))) removeSession(s.sid)
    return { ok: true, summary: result.summary, settings: publicView(await loadSso()) }
  })
}
