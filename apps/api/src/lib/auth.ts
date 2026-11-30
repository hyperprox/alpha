// =============================================================================
//  HyperProx — Sessions
//  HyperProx has no password of its own: a session is a vault sign-in. This
//  module keeps the signed-in sessions (in memory only — a restart or a lock
//  ends them all), the per-request context that tells the credential store whose
//  vault session to write with, and the cookie helpers.
// =============================================================================

import { AsyncLocalStorage } from 'async_hooks'
import type { Role } from './vault/broker'
import { registerSnapshotPart, snapshotChanged } from './vault/snapshot'

export const SESSION_SECONDS   = 12 * 60 * 60
export const RECONFIRM_SECONDS = 5 * 60

export interface ActiveSession {
  sid:    string
  email:  string
  role:   Role
  userId: string
  /** epoch ms until which a re-confirmation is valid */
  reconfirmedUntil: number
  lastSeen: number
}

const sessions = new Map<string, ActiveSession>()

// Told when a session ends (its sid), or when every session does (null): lib/session-sockets.ts closes their sockets.
const endListeners: Array<(sid: string | null) => void> = []
export function onSessionEnd(fn: (sid: string | null) => void): void { endListeners.push(fn) }
function ended(sid: string | null): void {
  for (const fn of endListeners) { try { fn(sid) } catch { /* a listener must not stop the others */ } }
}

/**
 * A session made by single sign-on (lib/sso) has a sid that starts with this. It is not a vault session: the vault
 * knows nothing of it, so it can never unlock HyperProx, re-confirm with a master password, or write to the vault.
 */
export const SSO_SID_PREFIX = 'sso:'
export function isSsoSid(sid: string | null | undefined): boolean { return typeof sid === 'string' && sid.startsWith(SSO_SID_PREFIX) }

export function addSession(s: { sid: string; email: string; role: Role; userId: string }): ActiveSession {
  const session: ActiveSession = { ...s, reconfirmedUntil: 0, lastSeen: Date.now() }
  sessions.set(s.sid, session)
  snapshotChanged()
  return session
}

export function getSession(sid: string): ActiveSession | undefined {
  return sessions.get(sid)
}

export function removeSession(sid: string): void {
  if (sessions.delete(sid)) snapshotChanged()
  ended(sid)
}

export function clearSessions(): void {
  sessions.clear()
  ended(null)
}

export function allSessions(): ActiveSession[] {
  return [...sessions.values()]
}

/**
 * End every session of one person (by vault user id or email): after they are removed, or their role changes,
 * nothing they were signed in with may keep the old role. Returns the sids ended.
 */
export function endSessionsOf(who: { userId?: string | null; email?: string | null }): string[] {
  const email = (who.email ?? '').trim().toLowerCase()
  const ended: string[] = []
  for (const s of allSessions()) {
    if ((who.userId && s.userId === who.userId) || (email && s.email.trim().toLowerCase() === email)) {
      removeSession(s.sid)
      ended.push(s.sid)
    }
  }
  return ended
}

export function markReconfirmed(sid: string, now = Date.now()): number {
  const s = sessions.get(sid)
  // A single-sign-on session has no master password to re-enter: it can never be re-confirmed.
  if (!s || isSsoSid(sid)) return 0
  s.reconfirmedUntil = now + RECONFIRM_SECONDS * 1000
  snapshotChanged()
  return s.reconfirmedUntil
}

/** Whether the session re-entered the master password within the last `ms` (a second, fresh re-confirmation). */
export function reconfirmedWithin(sid: string, ms: number, now = Date.now()): boolean {
  const s = sessions.get(sid)
  return !!s && s.reconfirmedUntil > now && s.reconfirmedUntil - RECONFIRM_SECONDS * 1000 > now - ms
}

/** End the session's re-confirmation, so the next re-confirmed request asks for the master password again. */
export function dropReconfirm(sid: string): void {
  const s = sessions.get(sid)
  if (s) { s.reconfirmedUntil = 0; snapshotChanged() }
}

export function isReconfirmed(sid: string, now = Date.now()): boolean {
  const s = sessions.get(sid)
  return !!s && !isSsoSid(sid) && s.reconfirmedUntil > now
}

// Kept in the keyholder's snapshot (vault/state.ts), so an API restart keeps everyone signed in.
registerSnapshotPart('sessions', {
  save: () => [...sessions.values()],
  load: (data) => {
    if (!Array.isArray(data)) throw new Error('sessions part is not a list')
    sessions.clear()
    for (const s of data as ActiveSession[]) {
      if (typeof s?.sid !== 'string' || typeof s?.email !== 'string' || typeof s?.role !== 'string') continue
      sessions.set(s.sid, {
        sid: s.sid, email: s.email, role: s.role, userId: String(s.userId ?? ''),
        reconfirmedUntil: Number(s.reconfirmedUntil) || 0, lastSeen: Number(s.lastSeen) || Date.now(),
      })
    }
  },
})

// ── Request context ──────────────────────────────────────────────────────────
// The credential store writes through to the vault as the user who made the
// request, without every caller having to pass a session id down.

export interface RequestContext {
  sid: string; email: string; role: Role
  /**
   * Set by the gate only for an API token's PUT /api/plugins/:id/settings when an owner gave that token the
   * plug-in settings permission: which plug-in, and which owner granted it.
   */
  pluginSettings?: { pluginId: string; grantedBy: string; instances?: boolean }
  /** Set once the request's in-page confirmation was taken and audited (lib/confirm.ts): audit rows say so. */
  confirmedInPage?: boolean
}

export const requestContext = new AsyncLocalStorage<RequestContext>()

export function currentContext(): RequestContext | undefined {
  return requestContext.getStore()
}

/** The request context of an API token (gate.ts tokenSession): its sid is never a signed-in session. */
export function isTokenContext(ctx: RequestContext | undefined = requestContext.getStore()): boolean {
  return !!ctx && ctx.sid.startsWith('token:')
}

/** The request (or the work a request started) belongs to a single-sign-on session: it never gets a vault session. */
export function isSsoContext(ctx: RequestContext | undefined = requestContext.getStore()): boolean {
  return !!ctx && isSsoSid(ctx.sid)
}

/**
 * The vault session to act as: the request's own, else the most recently active
 * signed-in session (for work that outlives its request, e.g. a background job).
 *
 * Never for a single-sign-on session (its work gets null, and a background write never borrows one), and never for an
 * API token, nor for work a token's request started: a token must not borrow a person's vault
 * session to write with (and so put a credential, a setting or a pin in the vault under their name). Its vault
 * writes fail as TokenVaultWriteError; its reads, from the unlock cache, are unaffected.
 */
export function actingSid(): string | null {
  const ctx = requestContext.getStore()
  if (isTokenContext(ctx) || isSsoContext(ctx)) return null
  if (ctx && sessions.has(ctx.sid)) return ctx.sid
  let best: ActiveSession | null = null
  // Never a single-sign-on session: only a person who signed in to the vault can write to it.
  for (const s of sessions.values()) if (!isSsoSid(s.sid) && (!best || s.lastSeen > best.lastSeen)) best = s
  return best?.sid ?? null
}

/** The vault item category plug-in settings live in (lib/plugin-host.ts PLUGIN_CATEGORY; not imported: a cycle). */
const PLUGIN_SETTINGS_CATEGORY = 'plugin'
/** cli/api-token.ts CLI_ACTOR: a grant made by root on the host (not imported: the CLI pulls in Prisma). */
const HOST_CLI = 'host-cli'

/**
 * The vault session an API token's plug-in settings save writes with, or null. Only when the gate marked this
 * request as a granted plug-in settings save (RequestContext.pluginSettings), only for that plug-in's own item
 * (`plugin/<id>`, plus `plugin/<id>.<instance>` for an instance add or change), and only with a signed-in owner session of the owner who granted it (granted by root from the
 * host CLI, "host-cli": the most recently active signed-in owner). Every other token write gets null and stays refused.
 */
export function grantedPluginSettingsSid(category: string, provider: string): string | null {
  const ctx = requestContext.getStore()
  const g = ctx?.pluginSettings
  if (!ctx || !isTokenContext(ctx) || !g) return null
  if (category !== PLUGIN_SETTINGS_CATEGORY) return null
  // A settings save writes only `plugin/<id>`. An instance add or change also writes that instance's own item,
  // `plugin/<id>.<instance>`, and nothing deeper (so never PBS's backup-management token, `pbs.<instance>.manage`).
  const rest = provider.startsWith(`${g.pluginId}.`) ? provider.slice(g.pluginId.length + 1) : null
  const ownInstance = g.instances === true && rest !== null && /^[A-Za-z0-9_-]+$/.test(rest)
  if (provider !== g.pluginId && !ownInstance) return null
  let best: ActiveSession | null = null
  for (const s of sessions.values()) {
    if (isSsoSid(s.sid) || s.role !== 'owner' || (g.grantedBy !== HOST_CLI && s.email !== g.grantedBy)) continue
    if (!best || s.lastSeen > best.lastSeen) best = s
  }
  return best?.sid ?? null
}

// ── Local CLI lock ───────────────────────────────────────────────────────────
// `hyperprox lock` runs on the host and has no vault session. It may lock (and
// only lock) when it is truly local: the socket peer is loopback, it carries no
// session token, and there are no X-Forwarded-* headers. nginx shares the
// host network and reaches the API on loopback too, but every nginx location
// that proxies to the API sets X-Forwarded-For, so proxied requests never count.

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLocalCliRequest(remoteAddress: string | undefined, headers: Record<string, any>): boolean {
  if (!remoteAddress || !LOOPBACK.has(remoteAddress)) return false
  if (Object.keys(headers).some(h => h.toLowerCase().startsWith('x-forwarded-') || h.toLowerCase() === 'forwarded')) return false
  return extractToken(headers) === null
}

// ── Token extraction ─────────────────────────────────────────────────────────

export const COOKIE_NAME = 'hyperprox_token'

/**
 * Pull the JWT from the auth cookie, falling back to a Bearer header so curl and
 * scripts still work. The cookie is what the browser uses: the frontend proxies
 * /api/* through Next rewrites, so a same-host cookie rides along automatically
 * and no fetch call site needs to change.
 */
export function extractToken(headers: Record<string, any>): string | null {
  const auth = headers['authorization']
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim()

  const raw = headers['cookie']
  if (typeof raw !== 'string') return null

  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === COOKIE_NAME) return part.slice(eq + 1).trim()
  }
  return null
}

/**
 * True when the browser reached HyperProx over https. nginx always sets X-Forwarded-Proto itself (it
 * replaces whatever the client sent, and believes an upstream proxy's value only from a trusted address),
 * so this is the scheme the browser used. Plain http on :3000 or :3002 directly carries no such header.
 */
export function requestIsHttps(headers: Record<string, any> | undefined): boolean {
  const proto = headers?.['x-forwarded-proto']
  return typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https'
}

/**
 * Serialise the auth cookie. Max-Age 0 clears it. Pass the request headers so a session made over https
 * gets `Secure` and is never sent back over plain http; without them the cookie is built as before.
 */
export function buildAuthCookie(token: string, maxAgeSeconds: number, headers?: Record<string, any>): string {
  return [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
    ...(requestIsHttps(headers) ? ['Secure'] : []),
  ].join('; ')
}
