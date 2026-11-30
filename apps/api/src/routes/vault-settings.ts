// =============================================================================
//  HyperProx: vault settings (/api/settings/vault)
//
//    GET /idle-lock          admin (every /api/settings read): minutes, where the number came from, the range
//    PUT /idle-lock {minutes} owner only, audited first (no audit row, no change), never an API token
//
//  The idle lock is the vault's own safety net, so only the owner moves it, between 5 minutes and 4 hours.
// =============================================================================

import type { FastifyPluginAsync } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { hasRole } from '../lib/roles'
import { auditOrThrow } from '../lib/audit'
import { actorOf, auditBy } from '../lib/http/request-actor'
import { IDLE_LOCK_MAX, IDLE_LOCK_MIN, idleLockMinutes } from '../lib/vault/config'
import { parseIdleMinutes, saveIdleLock } from '../lib/vault/idle-setting'

export const vaultSettingsRoutes: FastifyPluginAsync = async (fastify) => {
  const view = () => ({ ...idleLockMinutes(), min: IDLE_LOCK_MIN, max: IDLE_LOCK_MAX })

  fastify.get('/idle-lock', async () => ({ success: true, data: view() }))

  fastify.put<{ Body: { minutes?: unknown } }>('/idle-lock', async (req, reply) => {
    if ((req as any).apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'An API token cannot change the idle lock.')
    if (!req.session || !hasRole(req.session.role, 'owner')) return sendRefusal(reply, 403, 'forbidden', 'Only the owner can change how long the vault stays unlocked.')
    const minutes = parseIdleMinutes(req.body?.minutes)
    if (minutes === null) return sendRefusal(reply, 400, 'bad_input', `Use a whole number of minutes from ${IDLE_LOCK_MIN} to ${IDLE_LOCK_MAX}.`)
    try {
      await auditOrThrow('vault.idle-lock', 'vault', { ...auditBy(actorOf(req)), minutes, was: idleLockMinutes().minutes })
      await saveIdleLock(minutes, req.session.email)
      return { success: true, data: view() }
    } catch (e) {
      return sendFailure(reply.request, reply, e, 'That could not be saved. The details are in the log.')
    }
  })
}
