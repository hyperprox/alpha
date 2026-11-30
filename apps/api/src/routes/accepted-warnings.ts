// =============================================================================
//  HyperProx — accepted warnings (/api/accepted-warnings)
//
//  GET lists them (any signed-in person: the dashboard greys them). PUT and DELETE
//  /:code accept or stop accepting one warning: admin, confirmed on the page
//  (lib/roles.ts), audited, and never an API token's decision.
// =============================================================================

import type { FastifyPluginAsync } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { actorOf, actorWords } from '../lib/http/request-actor'
import { auditOrThrow } from '../lib/audit'
import { acceptWarning, unacceptWarning, listAccepted, AcceptedWarningsRefusal } from '../lib/accepted-warnings'

export const acceptedWarningsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', async (_req, reply) => {
    try { return { success: true, data: await listAccepted() } } catch (e) { return sendFailure(reply.request, reply, e, 'The accepted warnings could not be read.') }
  })

  fastify.addHook('preHandler', async (req, reply) => {
    if (req.method !== 'GET' && req.apiToken) return reply.status(403).send({ success: false, code: 'token_forbidden', error: 'API tokens cannot accept warnings.' })
  })

  for (const method of ['PUT', 'DELETE'] as const) {
    fastify.route<{ Params: { code: string } }>({
      method, url: '/:code',
      handler: async (req, reply) => {
        const who = actorWords(actorOf(req))
        try {
          await auditOrThrow(method === 'PUT' ? 'warning.accept' : 'warning.unaccept', req.params.code, { by: who })
          const data = method === 'PUT' ? await acceptWarning(req.params.code, who) : await unacceptWarning(req.params.code, who)
          return { success: true, data }
        } catch (e) {
          if (e instanceof AcceptedWarningsRefusal) return sendRefusal(reply, e.status, e.code, e.message)
          return sendFailure(reply.request, reply, e, 'That could not be saved. The details are in the log.')
        }
      },
    })
  }
}
