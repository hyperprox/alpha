// =============================================================================
//  HyperProx — Arr Stack VPN (Gluetun) panel routes (/api/plugins/arrstack/vpn)
//
//  Roles (lib/roles.ts):
//    GET  /vpn           viewer, like the Arr Stack page: tunnel up or down, where it comes out, the forwarded port
//                        against qBittorrent's listening port, speeds, uptime and any problem. The tunnel's public
//                        address only for an admin; everyone else sees that it is hidden. Never a VPN login.
//    POST /vpn/actions   admin, confirmed on the page (lib/roles.ts needsConfirm, lib/confirm.ts: the gate takes the
//                        single-use token and audits it before this runs): one fix (set-port, reconnect, restart-qbit).
//                        Audited again before it runs. The confirmation names the port (setConfirmNames below).
//    GET  /vpn/servers   viewer: the current provider's places (or ?provider=) with their measured round-trip time, the live
//                        tunnel's time and speed, and a tip when the place in use is much slower than the best. Cached ten minutes.
//    POST /vpn/servers/measure   admin: measure again (the "Re-measure" button). Not confirmed: it only reads and pings.
//    GET  /vpn/providers viewer: every provider Gluetun knows, with port forwarding, protocols, and whether this stack can switch.
//    POST /vpn/provider/login   admin: save a provider's login in the vault (never returned, never logged).
//    POST /vpn/switch, /vpn/provider/switch   admin, confirmed: change the place, or the provider. Starts at once and runs
//                        in the background (answer 202); GET /vpn/switch is the progress and, at the end, the result. A
//                        switch that does not hold is put back by HyperProx.
//  The POST is a signed-in admin's act: API tokens are refused by name (lib/api-tokens.ts tokenForbidden).
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { requireConfirm } from '../lib/confirm'
import { setConfirmNames } from '../lib/confirm-text'
import { hasRole } from '../lib/roles'
import { MissLimiter } from '../lib/plex-art'
import { VpnRefusal, type SwitchRequest, type VpnService } from '../lib/arr-vpn/service'
import { arrVpnService } from '../lib/arr-vpn/production'
import { forViewer, type FixName } from '../lib/arr-vpn/parse'
import { adapterFor, validRegion, type Protocol } from '../lib/arr-vpn/servers'

const FIXES: FixName[] = ['set-port', 'reconnect', 'restart-qbit']

export function buildArrVpnRoutes(deps: { service?: () => VpnService | null; limiter?: MissLimiter } = {}): FastifyPluginAsync {
  const svc = deps.service ?? (() => arrVpnService())
  const limiter = deps.limiter ?? new MissLimiter(10)
  return async (fastify) => {
    setConfirmNames({ vpnPort: () => svc()?.lastForwardedPort() ?? null })
    const need = (reply: FastifyReply): VpnService | null => {
      const s = svc()
      if (!s) { sendRefusal(reply, 503, 'not_ready', 'This is not available yet. Try again in a minute.'); return null }
      return s
    }

    fastify.get('/vpn', async (req, reply) => {
      const s = need(reply); if (!s) return
      try {
        const st = await s.status()
        const admin = !req.apiToken && !!req.session && hasRole(req.session.role, 'admin')
        return { success: true, data: admin ? st : forViewer(st) }
      } catch (e) {
        return sendFailure(req, reply, e, 'The VPN could not be read. The details are in the log.', { status: 502 })
      }
    })

    const admin = (req: any, reply: FastifyReply): { email: string } | null => {
      if (req.apiToken) { sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.'); return null }
      const session = req.session
      if (!session || !hasRole(session.role, 'admin')) { sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.'); return null }
      return { email: session.email }
    }
    const body = (req: any): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    const fail = (req: any, reply: FastifyReply, e: unknown, text: string) => e instanceof VpnRefusal ? sendRefusal(reply, e.status, e.code, e.message) : sendFailure(req, reply, e, text, { status: 502 })
    const providerParam = (q: any): string | undefined => (typeof q?.provider === 'string' && /^[a-z0-9 ._-]{1,40}$/i.test(q.provider) ? q.provider : undefined)

    fastify.get('/vpn/servers', async (req, reply) => {
      const s = need(reply); if (!s) return
      try { return { success: true, data: await s.servers(false, providerParam(req.query)) } } catch (e) { return fail(req, reply, e, 'The servers could not be read. The details are in the log.') }
    })
    fastify.post('/vpn/servers/measure', async (req, reply) => {
      const who = admin(req, reply); if (!who) return
      if (!limiter.allow(who.email)) return sendRefusal(reply, 429, 'rate_limited', 'Too many requests in a minute. Wait a moment and try again.')
      const s = need(reply); if (!s) return
      try { return { success: true, data: await s.servers(true, providerParam(body(req))) } } catch (e) { return fail(req, reply, e, 'The servers could not be measured. The details are in the log.') }
    })
    fastify.get('/vpn/providers', async (req, reply) => {
      const s = need(reply); if (!s) return
      try { return { success: true, data: await s.providers() } } catch (e) { return fail(req, reply, e, 'The providers could not be read. The details are in the log.') }
    })
    fastify.post('/vpn/provider/login', async (req, reply) => {
      const who = admin(req, reply); if (!who) return
      const b = body(req)
      const a = adapterFor(typeof b.provider === 'string' ? b.provider : '')
      if (!a || (b.protocol !== 'openvpn' && b.protocol !== 'wireguard')) return sendRefusal(reply, 400, 'bad_request', 'Choose a provider and how to connect.')
      const s = need(reply); if (!s) return
      try { await s.saveLogin(a.id, b.protocol as Protocol, b, who.email); return { success: true, data: { saved: true } } } catch (e) { return fail(req, reply, e, 'The login could not be saved. The details are in the log.') }
    })
    fastify.get('/vpn/switch', async (req, reply) => {
      const s = need(reply); if (!s) return
      return { success: true, data: s.switchJob() }
    })
    const startSwitch = async (req: any, reply: FastifyReply, build: (b: Record<string, unknown>) => SwitchRequest | string) => {
      const who = admin(req, reply); if (!who) return
      const r = build(body(req))
      if (typeof r === 'string') return sendRefusal(reply, 400, 'bad_request', r)
      if (!(await requireConfirm(req, reply))) return
      const s = need(reply); if (!s) return
      try { reply.code(202); return { success: true, data: await s.startSwitch(r, who.email) } } catch (e) { reply.code(200); return fail(req, reply, e, 'The switch could not start. The details are in the log.') }
    }
    fastify.post('/vpn/switch', (req, reply) => startSwitch(req, reply, b => validRegion(b.region) ? { kind: 'region', region: b.region } : 'Name a server from the list.'))
    fastify.post('/vpn/provider/switch', (req, reply) => startSwitch(req, reply, b => {
      const a = adapterFor(typeof b.provider === 'string' ? b.provider : '')
      if (!a) return 'Choose a provider.'
      if (b.protocol !== 'openvpn' && b.protocol !== 'wireguard') return 'Choose how to connect.'
      if (b.place !== undefined && b.place !== null && b.place !== '' && !validRegion(b.place)) return 'Name a server from the list.'
      return { kind: 'provider', provider: a.id, protocol: b.protocol, place: typeof b.place === 'string' && b.place ? b.place : null }
    }))

    fastify.post('/vpn/actions', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const session = req.session
      if (!session || !hasRole(session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      if (!FIXES.includes(b.action as FixName)) return sendRefusal(reply, 400, 'bad_request', 'Name the fix.')
      // The gate has already taken and audited the confirmation; this only makes sure it did.
      if (!(await requireConfirm(req, reply))) return
      if (!limiter.allow(session.email)) return sendRefusal(reply, 429, 'rate_limited', 'Too many fixes in a minute. Wait a moment and try again.')
      const s = need(reply); if (!s) return
      try { return { success: true, data: await s.act(b.action as FixName, session.email) } } catch (e) {
        if (e instanceof VpnRefusal) return sendRefusal(reply, e.status, e.code, e.message)
        return sendFailure(req, reply, e, 'The fix did not run as expected. The details are in the log.', { status: 502 })
      }
    })
  }
}

export const arrVpnRoutes: FastifyPluginAsync = buildArrVpnRoutes()
