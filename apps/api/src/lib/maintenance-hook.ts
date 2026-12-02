import type { FastifyInstance } from 'fastify'
import { isUpdatingItself, refusedWhileUpdating, UPDATING_CODE, UPDATING_MESSAGE } from './maintenance'

/** Registers the refusal: while deploy.sh holds the flag, no change request starts anything new. */
export function maintenanceHook(server: FastifyInstance): void {
  server.addHook('onRequest', async (req, reply) => {
    if (refusedWhileUpdating(req.method, req.url) && isUpdatingItself()) {
      return reply.status(503).header('Retry-After', '60').send({ ok: false, success: false, code: UPDATING_CODE, error: UPDATING_MESSAGE })
    }
  })
}
