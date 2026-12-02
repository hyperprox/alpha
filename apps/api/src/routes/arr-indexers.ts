// =============================================================================
//  HyperProx — Arr Stack indexer routes (/api/plugins/arrstack/indexers)
//
//    GET  /indexers               viewer: the failing (and paused) indexers, each with its plain reason.
//    GET  /indexers/replacements  viewer: public indexers Prowlarr knows that are not added yet.
//    POST /indexers/actions       admin, confirmed on the page: test, flaresolverr, pause, disable, enable, remove, add.
//  Every POST is a signed-in admin's act: API tokens are refused by name (lib/api-tokens.ts tokenForbidden). No master
//  password: an indexer can be added again; nothing in the library is touched.
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { requireConfirm } from '../lib/confirm'
import { hasRole } from '../lib/roles'
import { MissLimiter } from '../lib/plex-art'
import { ACTIONS, IndexerRefusal, type ActionName, type IndexerService } from '../lib/arr-indexers/service'
import { indexerService, startIndexerTimer } from '../lib/arr-indexers/production'

export function buildArrIndexerRoutes(deps: { service?: () => IndexerService; limiter?: MissLimiter; timer?: boolean } = {}): FastifyPluginAsync {
  const svc = deps.service ?? indexerService
  const limiter = deps.limiter ?? new MissLimiter(20)
  return async (fastify) => {
    const fail = (req: any, reply: FastifyReply, e: unknown) => e instanceof IndexerRefusal
      ? sendRefusal(reply, e.status, e.code, e.message)
      : sendFailure(req, reply, e, 'Prowlarr did not answer as expected. The details are in the log.', { status: 502 })

    if (deps.timer !== false) {
      let stop: (() => void) | null = null
      fastify.addHook('onReady', async () => { stop = startIndexerTimer(svc()) })
      fastify.addHook('onClose', async () => { stop?.() })
    }

    fastify.get('/indexers', async (req, reply) => {
      try { return { success: true, data: await svc().status() } } catch (e) { return fail(req, reply, e) }
    })
    fastify.get('/indexers/replacements', async (req, reply) => {
      try { return { success: true, data: { replacements: await svc().replacements() } } } catch (e) { return fail(req, reply, e) }
    })
    fastify.post('/indexers/actions', async (req, reply) => {
      if ((req as any).apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const session = (req as any).session
      if (!session || !hasRole(session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      if (!ACTIONS.includes(b.action as ActionName)) return sendRefusal(reply, 400, 'bad_request', 'Name the action.')
      if (b.action !== 'add' && !(Number.isInteger(b.id) && (b.id as number) > 0)) return sendRefusal(reply, 400, 'bad_request', 'Name the indexer.')
      if (b.action === 'add' && !(typeof b.definition === 'string' && /^[A-Za-z0-9._-]{1,60}$/.test(b.definition))) return sendRefusal(reply, 400, 'bad_request', 'Name the indexer to add.')
      if (!(await requireConfirm(req, reply))) return
      if (!limiter.allow(session.email)) return sendRefusal(reply, 429, 'rate_limited', 'Too many changes in a minute. Wait a moment and try again.')
      try {
        return { success: true, data: await svc().act({ action: b.action as ActionName, id: b.id as number | undefined, days: b.days as number | undefined, definition: b.definition as string | undefined }, session.email) }
      } catch (e) { return fail(req, reply, e) }
    })
  }
}

export const arrIndexerRoutes: FastifyPluginAsync = buildArrIndexerRoutes()
