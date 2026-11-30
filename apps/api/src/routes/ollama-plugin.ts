// =============================================================================
//  HyperProx — Ollama plug-in routes (/api/plugins/ollama)
//
//  Roles (lib/roles.ts): everything here is admin, reads included. The plug-in's gallery card (/api/plugins/ollama/data)
//  stays a viewer read and carries counts and model names only.
//
//    GET  /overview   the version, the installed models with their details and what is loaded now (GPU or CPU), the speed
//                     of each as last measured, who uses this Ollama, models that fit this machine, pulls in progress,
//                     and what is wrong with a fix for each. No address is in the answer.
//    GET  /show       one model's context length and abilities (/api/show), read-only.
//    POST /actions    pull, cancel-pull, delete, unload, benchmark or restart-service. A signed-in admin's act: an API
//                     token is refused by name here and in the gate, the page confirms it first (the gate enforces the
//                     confirmation), and the action is audited before it runs; when the audit cannot be written, nothing
//                     is done. The body names an action from a fixed list and a model name that is checked.
// =============================================================================

import type { FastifyPluginAsync } from 'fastify'
import { hasRole } from '../lib/roles'
import { sendFailure, sendRefusal } from '../lib/failure'
import { OllamaRefusal, ollamaService, type OllamaService } from '../lib/ollama'

export function buildOllamaRoutes(deps: { service?: () => OllamaService } = {}): FastifyPluginAsync {
  const service = deps.service ?? ollamaService
  const fail = (reply: any, e: unknown) => {
    if (e instanceof OllamaRefusal) return sendRefusal(reply, e.status, e.code, e.message)
    if ((e as any)?.name === 'VaultLockedError') throw e
    return sendFailure(reply.request, reply, e, 'Ollama did not answer. The details are in the log.', { status: 502 })
  }
  return async (fastify) => {
    fastify.get('/overview', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot read this page.')
      if (!req.session || !hasRole(req.session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await service().overview() } } catch (e) { return fail(reply, e) }
    })

    fastify.get('/show', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot read this page.')
      if (!req.session || !hasRole(req.session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await service().show(String((req.query as any)?.model ?? '')) } } catch (e) { return fail(reply, e) }
    })

    fastify.post('/actions', async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const s = req.session
      if (!s || !hasRole(s.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await service().run(req.body, s.email) } } catch (e) { return fail(reply, e) }
    })
  }
}

export const ollamaRoutes: FastifyPluginAsync = buildOllamaRoutes()
