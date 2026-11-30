// =============================================================================
//  HyperProx — Storage: space routes (/api/storage/space)
//
//    GET  /space              viewer: where the space is, what is still being freed, when a pool runs out, who is busy.
//                             The names of what is in a recycle bin are shown to an admin only. `?refresh=1` re-reads
//                             (at most every 8 seconds); otherwise the reading is at most 45 seconds old.
//    POST /space/bins/empty   admin, confirmed on the page, never an API token (lib/api-tokens.ts tokenForbidden): empties
//                             one arr recycle bin. Body { binId, listing }: `listing` is the id of the list the person
//                             saw; if the bin has changed, nothing is deleted. Audited before and after.
//  No master password: recycle bins hold what the apps deleted already, and the apps empty them by themselves.
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { hasRole } from '../lib/roles'
import { MissLimiter } from '../lib/plex-art'
import { SpaceRefusal, type SpaceService } from '../lib/space/service'
import { currentSpaceService } from '../lib/space/production'

export function buildSpaceRoutes(deps: { service?: () => SpaceService; limiter?: MissLimiter } = {}): FastifyPluginAsync {
  const svc = deps.service ?? currentSpaceService
  const limiter = deps.limiter ?? new MissLimiter(6)
  const fail = (reply: FastifyReply, e: unknown) => e instanceof SpaceRefusal
    ? sendRefusal(reply, e.status, e.code, e.message)
    : sendFailure(reply.request, reply, e, 'The storage space could not be read. The details are in the log.', { status: 502 })

  return async (fastify) => {
    fastify.get<{ Querystring: { refresh?: string } }>('/space', async (req, reply) => {
      try {
        const report = await svc().read(req.query?.refresh === '1')
        const s = (req as any).session
        const admin = !(req as any).apiToken && !!s && hasRole(s.role, 'admin')
        return { success: true, data: admin ? report : { ...report, bins: report.bins.map(b => ({ ...b, items: [] })) }, canEmpty: admin }
      } catch (e) { return fail(reply, e) }
    })

    fastify.post('/space/bins/empty', async (req: any, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const s = req.session
      if (!s || !hasRole(s.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      if (!limiter.allow(s.email)) return sendRefusal(reply, 429, 'rate_limited', 'Too many attempts in a minute. Wait a moment and try again.')
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {}
      if (typeof b.binId !== 'string' || !/^[0-9a-f]{10}$/.test(b.binId) || typeof b.listing !== 'string' || !/^[0-9a-f]{24}$/.test(b.listing))
        return sendRefusal(reply, 400, 'bad_request', 'Name the bin and the list you were shown.')
      try { return { success: true, data: await svc().emptyBin(b.binId, b.listing, s.email) } } catch (e) { return fail(reply, e) }
    })
  }
}

export const spaceRoutes: FastifyPluginAsync = buildSpaceRoutes()
