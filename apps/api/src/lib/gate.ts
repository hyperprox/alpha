// =============================================================================
//  HyperProx — Vault gate
//  Every request passes through here, in this order:
//    1. Locked?           423 { ok:false, locked:true }  (except /health*, /api/auth/*)
//    2. Session?          401 when missing, forged, expired or from before a lock
//    3. Role?             403 when the user's vault role is below the route's
//    4. Password?         403 reconfirm_required: revealing a stored secret, or changing who can sign in
//                         (lib/roles.ts needsPassword), needs the master password re-entered
//    5. Confirmed?        403 confirm_required: other important actions are confirmed on the page
//                         (lib/roles.ts needsConfirm, lib/confirm.ts); checked once the body is read
//  An API token (`Authorization: Bearer hpx_...`, lib/api-tokens.ts) takes the
//  place of step 2 and never of step 1: locked is 423 for a token too. A bad one
//  is 401; a good one on a route tokens may never use is 403 token_forbidden.
//  The JWT is signed with a key that exists only while unlocked and is replaced
//  at every unlock, so a token from a previous unlock can never verify again.
// =============================================================================

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import jwt from '@fastify/jwt'
import { isUnlocked, signingKey, touch, onLock } from './vault/state'
import { VaultSessionError, type Role } from './vault/broker'
import { describeFailure } from './failure'
import { installRequestIds } from './request-id'
import { securityEvent } from './security-events'
import { bearerApiToken, tokenForbidden, verifyApiToken, apiTokenStore, type ApiTokenRecord } from './api-tokens'
import { unsafeRequestPath, requiredRole, needsPassword, needsConfirm, hasRole, bypassesLock, normalisePath, tokenPluginScope, SESSION_CHECK, type TokenPluginScope } from './roles'
import {
  extractToken, getSession, clearSessions, removeSession, requestContext, isReconfirmed, isLocalCliRequest,
  buildAuthCookie, isSsoSid, type ActiveSession,
} from './auth'
import { requireConfirm, clearConfirms, TOKEN_CANNOT_CONFIRM } from './confirm'

export interface SessionClaims { sid: string; email: string; role: Role }

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in vault session, when the request carried a valid one. */
    session?: ActiveSession
    /** Set when the request authenticated with an API token rather than a sign-in. */
    apiToken?: { id: string; name: string }
    /**
     * Set only for an API token's plug-in settings save when an owner gave that token the permission to do it
     * without a re-confirmation: which plug-in, and who granted it. routes/plugins.ts audits the save.
     */
    tokenPluginSettings?: { pluginId: string; grantedBy: string; kind: TokenPluginScope['kind'] }
    /** Set by the gate when this request needs an in-page confirmation, checked once its body is read. */
    needsConfirmStep?: boolean
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: SessionClaims
    user:    SessionClaims
  }
}

export class GateLockedError extends Error {
  constructor() { super('HyperProx is locked'); this.name = 'GateLockedError' }
}

let lockHookInstalled = false

/** Verify the request's token against the current signing key. Null when absent or invalid. */
async function authenticate(req: FastifyRequest): Promise<ActiveSession | null> {
  if (!extractToken(req.headers as Record<string, any>)) return null
  try {
    const claims = await req.jwtVerify<SessionClaims>({ algorithms: ['HS256'] } as any)
    const session = getSession(claims.sid)
    if (!session || session.email !== claims.email) return null
    // Defence in depth: a single-sign-on session is never above admin, whatever the stored role says.
    if (isSsoSid(session.sid) && session.role === 'owner') return null
    return session
  } catch {
    return null
  }
}

/**
 * The session an API token acts as. Same shape as a sign-in's, but its sid is never in the
 * session map: isReconfirmed() is always false for it, and actingSid() gives it no vault session
 * at all, so it cannot write to the vault (TokenVaultWriteError, 403).
 */
export function tokenSession(row: ApiTokenRecord): ActiveSession {
  return {
    sid: `token:${row.id}`, email: `token:${row.name}`, role: row.role as Role, userId: '',
    reconfirmedUntil: 0, lastSeen: Date.now(),
  }
}

/** The route Fastify matched, as registered (it routes on the decoded path; req.url is raw). */
function routePath(req: FastifyRequest): string | null {
  const url = (req as any).routeOptions?.url
  return typeof url === 'string' && url ? url : null
}

/**
 * The path the router actually served: the matched route with the values it read for each parameter put back
 * (`/api/proxmox/vms/:node/:vmid/:type/:action` → `/api/proxmox/vms/n1/100/lxc/start`), so the role rules, which
 * look at literal segments, judge it the way they judge a plain path. Null when no route matched.
 */
function servedPath(req: FastifyRequest): string | null {
  const route = routePath(req)
  if (route === null) return null
  const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>
  const value = (name: string, fallback: string) => (typeof params[name] === 'string' ? params[name] as string : fallback)
  return route
    .replace(/:([A-Za-z0-9_]+)(\([^)]*\))?/g, (whole, name: string) => value(name, whole))
    .replace(/\*$/, () => value('*', '*'))
}

/** The stricter of two role requirements: a role beats none, and the higher role wins. */
function stricterRole(a: Role | null, b: Role | null): Role | null {
  if (a === null) return b
  if (b === null) return a
  return hasRole(a, b) ? a : b
}

/** Routes that read or write the vault as the signed-in person: closed to a single-sign-on session whatever its role. */
const SSO_VAULT_ONLY = /^\/api\/(secrets|users|roles|auth\/(tokens|roles))(\/|$)/

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * The host the browser asked for. nginx and Next's rewrite proxy, both on this machine, pass it on as
 * X-Forwarded-Host (nginx replaces whatever the client sent); from anywhere else only Host counts.
 */
export function requestHost(req: FastifyRequest): string {
  const h = req.headers as Record<string, any>
  const fwd = typeof h['x-forwarded-host'] === 'string' ? h['x-forwarded-host'].split(',')[0].trim() : ''
  if (fwd && LOOPBACK.has(req.socket?.remoteAddress ?? '')) return fwd.toLowerCase()
  return String(h.host ?? '').toLowerCase()
}

/**
 * True when a state-changing request or a WebSocket upgrade comes from another site: its Origin is not this
 * host (or, with no Origin, Sec-Fetch-Site says cross-site). The session cookie is SameSite=Lax, which a
 * same-site page (another service on a sibling name) or an old browser does not stop; this does. A request
 * with neither header (curl, scripts, the CLI) carries no browser's ambient cookie and is let through.
 * When the proxy dropped the port from Host, a same-hostname Origin on any port is accepted.
 */
export function crossOriginRequest(req: FastifyRequest): boolean {
  const h = req.headers as Record<string, any>
  const upgrade = String(h.upgrade ?? '').toLowerCase() === 'websocket'
  if (SAFE_METHODS.has(req.method) && !upgrade) return false
  const host = requestHost(req)
  const origin = typeof h.origin === 'string' ? h.origin.trim() : ''
  if (origin) {
    if (origin === 'null' || !host) return true
    let o: URL
    try { o = new URL(origin) } catch { return true }
    const oh = o.host.toLowerCase()
    if (oh === host) return false
    return host.includes(':') || o.hostname.toLowerCase() !== host
  }
  const site = typeof h['sec-fetch-site'] === 'string' ? h['sec-fetch-site'].toLowerCase() : ''
  return site !== '' && site !== 'same-origin' && site !== 'none'
}

/**
 * Register @fastify/jwt (keyed to the unlock state) and the gate hooks.
 * Call before registering any route.
 */
export async function registerGate(server: FastifyInstance): Promise<void> {
  installRequestIds(server)
  await server.register(jwt, {
    // Read at every sign and verify: null while locked, a fresh key per unlock.
    secret: async () => {
      const key = signingKey()
      if (!key) throw new GateLockedError()
      return key
    },
    sign:   { algorithm: 'HS256' },
    verify: { extractToken: (req: FastifyRequest) => extractToken(req.headers as Record<string, any>) ?? undefined } as any,
  })

  if (!lockHookInstalled) {
    lockHookInstalled = true
    onLock(() => { clearSessions(); clearConfirms() })
  }

  server.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    // Only a plain path is accepted as the request target. An absolute-form target (GET http://host/api/... HTTP/1.1)
    // keeps the scheme and host in req.url, so every check below would read a different path from the one the
    // router serves.
    if (!req.url.startsWith('/')) return reply.status(400).send({ ok: false, code: 'bad_path', error: 'That address contains characters HyperProx does not accept here.' })
    if (req.method === 'OPTIONS') return
    // A path that could smuggle a second segment or a query into a Proxmox call is refused outright.
    if (unsafeRequestPath(req.url)) return reply.status(400).send({ ok: false, code: 'bad_path', error: 'That address contains characters HyperProx does not accept here.' })
    // Another site's page driving a signed-in browser (a form post, a fetch, a WebSocket): refused, locked or not.
    if (crossOriginRequest(req)) return reply.status(403).send({ ok: false, code: 'cross_origin', error: 'This request came from another site, so HyperProx refused it.' })

    // Every check below is made on the raw path and on the matched route, and the stricter answer wins, so a path
    // the router reads differently from these checks (encoded, doubled slashes, odd case) cannot get a weaker one.
    const path   = normalisePath(req.url)
    const route = routePath(req)
    const served = servedPath(req)
    const needed = stricterRole(requiredRole(req.method, path), served !== null ? requiredRole(req.method, served) : null)

    const apiToken = bearerApiToken(req.headers as Record<string, any>)
    const tokenRefused = apiToken !== null && (tokenForbidden(req.method, path) || (route !== null && tokenForbidden(req.method, route)))

    if (!isUnlocked()) {
      if (bypassesLock(path)) {
        if (tokenRefused) {
          securityEvent(req, 'api_token_forbidden', 'token_forbidden')
          return reply.status(403).send({ ok: false, code: 'token_forbidden', error: 'API tokens cannot use this route' })
        }
        return
      }
      return reply.status(423).send({ ok: false, locked: true })
    }

    let session: ActiveSession | null
    if (apiToken !== null) {
      // A token is checked even on routes that need no session: a bad one is never ignored.
      const row = await verifyApiToken(apiToken)
      if (!row) {
        securityEvent(req, 'api_token_invalid', 'invalid_token', 'api token (unknown)')
        return reply.status(401).send({ ok: false, code: 'invalid_token', error: 'API token is invalid, revoked or expired' })
      }
      if (tokenRefused) {
        securityEvent(req, 'api_token_forbidden', 'token_forbidden', `token:${row.name}`)
        return reply.status(403).send({ ok: false, code: 'token_forbidden', error: 'API tokens cannot use this route' })
      }
      session = tokenSession(row)
      req.session = session
      req.apiToken = { id: row.id, name: row.name }
      // The owner-granted plug-in settings permission: the raw path and the matched route must both be on the
      // allowlist (roles.ts tokenPluginScope), as the same kind and for the same plug-in (a route parameter such as
      // :id stands for the plug-in in the path). Anything else is an ordinary token request.
      if (row.pluginSettingsWithoutReconfirm === true && row.pluginSettingsGrantedBy && route !== null) {
        const raw = tokenPluginScope(req.method, path)
        const matched = tokenPluginScope(req.method, route)
        if (raw && matched && raw.kind === matched.kind && (matched.pluginId.startsWith(':') || matched.pluginId === raw.pluginId)) {
          req.tokenPluginSettings = { pluginId: raw.pluginId, grantedBy: row.pluginSettingsGrantedBy, kind: raw.kind }
        }
      }
      // No touch(): automation must not keep HyperProx unlocked. Only people reset the idle timer.
    } else {
      session = await authenticate(req)
      if (session) {
        req.session = session
        // Grafana behind /grafana/ asks on every request and dashboards refresh themselves: not a person.
        // So the check neither resets the idle timer nor makes this the "most recent" session that
        // actingSid() lends to token requests and background vault writes.
        if (path !== SESSION_CHECK) {
          session.lastSeen = Date.now()
          touch()
        }
      }
    }

    if (needed === null) return
    // `hyperprox lock` on the host has no session; a truly local request may lock and do nothing else.
    if (path === '/api/auth/lock' && req.method === 'POST' && isLocalCliRequest(req.socket?.remoteAddress, req.headers as Record<string, any>)) return

    if (!session) {
      return reply.status(401).send({ ok: false, code: 'unauthenticated', error: 'Authentication required' })
    }
    if (!hasRole(session.role, needed)) {
      securityEvent(req, 'role_denied', 'forbidden', undefined, { required: needed, role: session.role })
      return reply.status(403).send({ ok: false, code: 'forbidden', error: `This needs the ${needed} role`, required: needed, role: session.role })
    }
    // The vault's own pages (its item list, the people in it, API tokens, role management) talk to the vault as the
    // person. A single-sign-on session is not one, so it is refused here instead of failing deep inside as an ended session.
    if (isSsoSid(session.sid) && (SSO_VAULT_ONLY.test(path) || (served !== null && SSO_VAULT_ONLY.test(served)))) {
      securityEvent(req, 'role_denied', 'sso_vault_protected', session.email, { required: 'vault sign-in' })
      return reply.status(403).send({ ok: false, code: 'sso_forbidden', error: 'This page needs the vault sign-in (email, master password and 2FA code). Single sign-on cannot open it.' })
    }
    // A token with the plug-in settings permission skips only the confirmation on its allowlisted saves; every other
    // rule still applies.
    if (needsPassword(req.method, path) || (served !== null && needsPassword(req.method, served))) {
      // Revealing a secret, changing who can sign in or handing out a way in: the vault's own rules, and a single
      // sign-on session is not a vault session, so it can never meet them (and is told why, not asked for a password).
      if (isSsoSid(session.sid)) {
        securityEvent(req, 'role_denied', 'sso_vault_protected', session.email, { required: 'vault sign-in' })
        return reply.status(403).send({ ok: false, code: 'sso_forbidden', error: 'This needs the vault sign-in (email, master password and 2FA code). Single sign-on cannot do it.' })
      }
      if (!isReconfirmed(session.sid)) {
        return reply.status(403).send({ ok: false, code: 'reconfirm_required', error: 'Re-enter your master password to continue' })
      }
      return
    }
    const confirmOpts = { tokenPluginScope: !!req.tokenPluginSettings }
    if (needsConfirm(req.method, path, confirmOpts) || (served !== null && needsConfirm(req.method, served, confirmOpts))) {
      // A token cannot confirm anything: refused now, before its body is read.
      if (req.apiToken) {
        securityEvent(req, 'api_token_forbidden', 'token_forbidden', `token:${req.apiToken.name}`)
        return reply.status(403).send({ ok: false, code: 'token_forbidden', error: TOKEN_CANNOT_CONFIRM })
      }
      req.needsConfirmStep = true
    }
  })

  // The in-page confirmation is bound to the request's body, so it is checked once the body is read and before any
  // handler runs: taken (single use), audited (fail closed), or answered with a fresh one (lib/confirm.ts).
  server.addHook('preValidation', async (req, reply) => {
    if (!req.needsConfirmStep) return
    if (!(await requireConfirm(req, reply))) return reply
  })

  // A vault session that the vault no longer knows (signed out elsewhere, expired) is a 401; a
  // credential read that raced a lock is a 423. Everything else gets the one failure answer (lib/failure.ts):
  // a plain sentence, a code and the request id, with the error itself in the log.
  server.setErrorHandler((err, req, reply) => {
    if (err instanceof VaultSessionError) {
      // A single-sign-on session has no vault session to end: the vault not knowing it is the rule, not an expiry.
      if (req.session && isSsoSid(req.session.sid)) {
        return reply.status(403).send({ ok: false, code: 'sso_forbidden', error: 'This needs the vault sign-in. Single sign-on cannot do it.' })
      }
      // For a token request the ended session is the signed-in one it borrowed, not the caller's cookie.
      if (req.session && !req.apiToken) {
        removeSession(req.session.sid)
        reply.header('Set-Cookie', buildAuthCookie('', 0, req.headers))
      }
      return reply.status(401).send({ ok: false, code: 'session_expired', error: 'Your vault session has ended — sign in again' })
    }
    if ((err as Error)?.name === 'SsoVaultWriteError') return reply.status(403).send({ ok: false, code: 'sso_forbidden', error: (err as Error).message, requestId: String(req.id) })
    if ((err as Error)?.name === 'TokenVaultWriteError') return reply.status(403).send({ ok: false, code: 'token_forbidden', error: (err as Error).message, requestId: String(req.id) })
    if ((err as Error)?.name === 'VaultLockedError') return reply.status(423).send({ ok: false, locked: true, requestId: String(req.id) })
    // KeyholderLockError is never { locked: true } (the keyholder may still hold the unlocked state); KeyholderUnavailableError is.
    const { status, body } = describeFailure(req, err)
    return reply.status(status).send(body)
  })

  // Every state-changing request made with an API token goes to the audit log: token name, method,
  // path (no query string, no body) and the status it got. Never the token.
  server.addHook('onResponse', async (req, reply) => {
    if (!req.apiToken || SAFE_METHODS.has(req.method)) return
    try {
      await apiTokenStore().audit('api_token.request', req.apiToken.name, {
        id: req.apiToken.id, method: req.method, path: normalisePath(req.url), status: reply.statusCode,
      })
    } catch (e: any) {
      req.log.warn({ err: e?.message, token: req.apiToken.name }, '[api-token] audit write failed')
    }
  })

  // A plug-in instance added or changed through the owner-granted permission is audited before its handler runs,
  // and refused if the entry cannot be written (the settings route audits its own saves: routes/plugins.ts).
  // Field names only, never a value.
  server.addHook('preHandler', async (req, reply) => {
    const g = req.tokenPluginSettings
    if (!req.apiToken || !g || g.kind !== 'instances') return
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {}
    const keys = Object.keys(body).filter(k => /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 30)
    try {
      await apiTokenStore().audit('plugin.settings.save', g.pluginId, {
        via: `token ${req.apiToken.name}, without reconfirm`, tokenId: req.apiToken.id, grantedBy: g.grantedBy,
        action: `${req.method} ${routePath(req) ?? normalisePath(req.url)}`, keys,
      })
    } catch (e: any) {
      req.log.warn({ err: e?.message, plugin: g.pluginId }, '[api-token] plug-in save refused: audit write failed')
      return reply.status(503).send({ success: false, code: 'audit_unavailable', error: 'The audit log could not be written, so this change was not made.' })
    }
  })

  // Run the rest of the request inside the caller's context, so the credential
  // store can write to the vault as this user. Callback style on purpose: the
  // context set here must wrap the handler, which an async hook cannot do.
  server.addHook('onRequest', (req, _reply, done) => {
    const s = req.session
    if (!s) return done()
    const g = req.apiToken ? req.tokenPluginSettings : undefined
    requestContext.run({ sid: s.sid, email: s.email, role: s.role, ...(g ? { pluginSettings: { pluginId: g.pluginId, grantedBy: g.grantedBy, instances: g.kind !== 'settings' } } : {}) }, done)
  })
}
