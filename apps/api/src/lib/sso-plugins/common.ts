// =============================================================================
//  HyperProx — shared parts of the LLDAP, Authelia and Authentik plug-ins
//
//  One refusal class (its message is written for people), a small JSON-over-HTTP client that never follows a redirect,
//  caps what it reads and scrubs the plug-in's own secrets and every address out of what it reports, a finder for the
//  guest an address belongs to, and the route builder every one of the three pages uses.
// =============================================================================

import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import type { FastifyPluginAsync } from 'fastify'
import { getSettings, webAddressProblem } from '../plugin-host'
import { stripAddresses } from '../redact-addresses'
import { hasRole } from '../roles'
import { sendFailure, sendRefusal } from '../failure'
import { homePve } from '../pve-env'
import { listGuests, type ClusterGuest } from '../pve/guests'
import { configAddresses } from '../wizard-placement'

export class SsoPluginRefusal extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); this.name = 'SsoPluginRefusal' }
}

/** What a plug-in page's service offers: one overview (names people) and one action runner. */
export interface SsoPluginService {
  overview(): Promise<unknown>
  run(body: unknown, actor: string): Promise<unknown>
}

export interface Problem {
  id: string; severity: 'bad' | 'warn'; title: string; detail: string
  /** `input` names a value the page asks for first; `client` actions are done by the page itself (no call to /actions). */
  fix: { action: string; label: string; confirm: string; input?: 'email' | 'username'; target?: string; client?: 'connect-signin' } | null
}

export const sortProblems = (p: Problem[]) => [...p].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1))

export const text = (e: unknown, hide: string[] = []): string => {
  let t = String((e as any)?.message ?? e).replace(/[\u0000-\u001f]/g, ' ')
  for (const h of hide) if (h && h.length >= 4) t = t.split(h).join('[hidden]')
  return stripAddresses(t).slice(0, 200)
}

/** A random password or secret: letters and digits only, so it survives any form or file. */
export function randomSecret(len = 24): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const b = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += A[b[i] % A.length]
  return out
}

export const asObject = (b: unknown): Record<string, unknown> => {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new SsoPluginRefusal('bad_request', 'Send a JSON body.')
  return b as Record<string, unknown>
}

export function oneOf<T extends string>(list: readonly T[], v: unknown): T {
  if (!(list as readonly string[]).includes(v as string)) throw new SsoPluginRefusal('bad_request', 'Unknown action.')
  return v as T
}

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/
const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,200}\.[A-Za-z]{2,24}$/
export const GROUP = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/
export function username(v: unknown, what = 'user name'): string {
  if (typeof v !== 'string' || !USERNAME.test(v.trim())) throw new SsoPluginRefusal('bad_request', `Enter a ${what} of letters, digits, dots, dashes and underscores (up to 64).`)
  return v.trim()
}
export function email(v: unknown): string {
  if (typeof v !== 'string' || !EMAIL.test(v.trim())) throw new SsoPluginRefusal('bad_request', 'Enter a full email address such as sam@example.com.')
  return v.trim()
}
export function groupName(v: unknown): string {
  if (typeof v !== 'string' || !GROUP.test(v.trim())) throw new SsoPluginRefusal('bad_request', 'Enter a group name of letters, digits, spaces, dots, dashes and underscores (up to 64).')
  return v.trim()
}
export function displayName(v: unknown, fallback: string): string {
  const t = typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 100) : ''
  return t || fallback
}

/** The plug-in's address, checked, or a plain refusal. */
export function baseUrl(raw: string | undefined, what: string): string {
  const t = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!t) throw new SsoPluginRefusal('not_connected', `${what} is not connected yet. Add its address in the plug-in's settings.`, 409)
  const p = webAddressProblem(`The ${what} address`, t)
  if (p) throw new SsoPluginRefusal('bad_settings', p, 409)
  return t
}

export async function settingsOf(id: string): Promise<Record<string, string>> {
  return getSettings(id)
}

// ── HTTP ───────────────────────────────────────────────────────────────────

export interface JsonCall { method?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number }
export type JsonFetch = (path: string, o?: JsonCall) => Promise<any>

export class UpstreamError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'UpstreamError' }
}

const MAX_BYTES = 4 * 1024 * 1024

/** A client for one provider: never follows a redirect, reads at most 4 MB, and reports errors without addresses or secrets. */
export function jsonClient(base: string, hide: string[], defaults: Record<string, string> = {}, fetchImpl: typeof fetch = fetch): JsonFetch {
  return async (path, o = {}) => {
    const res = await fetchImpl(`${base}${path.startsWith('/') ? path : `/${path}`}`, {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'), redirect: 'manual', signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
      headers: { Accept: 'application/json', ...(o.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...defaults, ...(o.headers ?? {}) },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    })
    if (res.status >= 300 && res.status < 400) throw new UpstreamError(res.status, 'The service answered with a redirect, which is not followed.')
    const raw = (await res.text().catch(() => '')).slice(0, MAX_BYTES)
    let parsed: any = null
    try { parsed = raw.trim() ? JSON.parse(raw) : null } catch { parsed = null }
    if (!res.ok) {
      const msg = parsed && typeof parsed === 'object' ? (parsed.detail ?? parsed.message ?? parsed.error ?? (typeof parsed === 'string' ? parsed : '')) : raw
      throw new UpstreamError(res.status, text(typeof msg === 'string' && msg ? msg : `The service answered ${res.status}`, hide))
    }
    return parsed
  }
}

// ── the guest an address belongs to ────────────────────────────────────────

export interface FoundGuest { guest: ClusterGuest }
const guestCache = new Map<string, { at: number; found: FoundGuest | null }>()
export function _resetGuestCache(): void { guestCache.clear() }

/** The running guest whose configured address is the host of `addr`, from the cluster's own guest list. */
export async function findGuestByUrl(addr: string, now = Date.now()): Promise<FoundGuest | null> {
  const hit = guestCache.get(addr)
  if (hit && now - hit.at < 5 * 60_000) return hit.found
  let host = ''
  try { host = new URL(addr).hostname } catch { return null }
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? host : (await lookup(host, { family: 4 }).catch(() => null))?.address ?? null
  let found: FoundGuest | null = null
  if (ip) {
    const pve = homePve()
    const guests = (await listGuests(pve)).filter(g => g.running && !g.template)
    const hits = await Promise.all(guests.map(async g => {
      const cfg = await pve.getVMConfig(g.node, g.vmid, g.type).catch(() => null)
      return configAddresses(cfg).includes(ip) ? g : null
    }))
    const g = hits.find(Boolean)
    found = g ? { guest: g } : null
  }
  guestCache.set(addr, { at: now, found })
  return found
}

// ── routes ─────────────────────────────────────────────────────────────────

/**
 * /overview and /actions for one of the three pages. Everything is admin, reads included (the overview names people);
 * an API token is refused by name; the confirmation of an action is enforced by the gate before this runs.
 */
export function buildSsoPluginRoutes(deps: { label: string; service: () => SsoPluginService }): FastifyPluginAsync {
  const fail = (reply: any, e: unknown) => {
    if (e instanceof SsoPluginRefusal) return sendRefusal(reply, e.status, e.code, e.message)
    if ((e as any)?.name === 'VaultLockedError') throw e
    return sendFailure(reply.request, reply, e, `${deps.label} did not answer. The details are in the log.`, { status: 502 })
  }
  return async (fastify) => {
    fastify.get('/overview', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot read this page.')
      if (!req.session || !hasRole(req.session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await deps.service().overview() } } catch (e) { return fail(reply, e) }
    })
    fastify.post('/actions', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const s = req.session
      if (!s || !hasRole(s.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await deps.service().run(req.body, s.email) } } catch (e) { return fail(reply, e) }
    })
  }
}
