// =============================================================================
//  HyperProx — Plex.tv identity routes (/api/plugins/plex/identity)
//
//    GET  /identity             viewer: plex.tv's record of your server against the server's own identity, who is watching
//                               (names for operators and up, a count for a viewer), the running or last fix, and Home
//                               Assistant's Plex entries. ?refresh=1 reads again (operator).
//    POST /identity/reregister  operator, never an API token, confirmed in the page and audited: restart Plex so it writes
//                               its own plex.tv record again. { mode: "now" | "idle" }; "idle" waits until nobody is watching.
//    POST /identity/cancel      operator: stop waiting for "when nobody is watching". Nothing else is undone.
//    POST /identity/ha-repair   admin, never an API token, confirmed in the page and audited: delete the Plex entries of
//                               Home Assistant the check flags, then the same restart. { mode }
//
//  The confirmation names who is watching at that moment, and is asked for here (lib/confirm.ts requireConfirm) rather
//  than by the gate, so its sentence can carry that. Plex is never restarted without it.
//
//  Also starts the watch that raises the alert (lib/plex-identity/service.ts startIdentityWatch).
// =============================================================================

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { hasRole } from '../lib/roles'
import { requireConfirm } from '../lib/confirm'
import { sendFailure, sendRefusal } from '../lib/failure'
import { registerBusySource } from '../lib/busy'
import { IdentityRefusal, IdentityService, startIdentityWatch, whoWords, wordsPeople, type Watching } from '../lib/plex-identity/service'
import { identityService } from '../lib/plex-identity/production'

const MODES = ['now', 'idle'] as const

function watchSentence(w: Watching | null): string {
  if (!w) return 'HyperProx could not check who is watching.'
  if (!w.count) return 'Nobody is watching right now.'
  return `${wordsPeople(w.count)} watching right now (${whoWords(w)}).`
}

export function buildPlexIdentityRoutes(deps: { service?: () => IdentityService } = {}): FastifyPluginAsync {
  const svc = deps.service ?? (() => identityService())
  const fail = (req: FastifyRequest, reply: FastifyReply, e: unknown) => {
    if (e instanceof IdentityRefusal) return sendRefusal(reply, e.status, e.code, e.message)
    if ((e as any)?.name === 'VaultLockedError') throw e
    return sendFailure(req, reply, e, 'Plex did not answer as expected. The details are in the log.', { status: 502 })
  }
  const need = (req: FastifyRequest, reply: FastifyReply, role: 'operator' | 'admin'): boolean => {
    if (req.apiToken) { sendRefusal(reply, 403, 'token_forbidden', 'An API token cannot do this. Sign in and use the Plex page.'); return false }
    if (!hasRole(req.session?.role ?? 'viewer', role)) { sendRefusal(reply, 403, 'forbidden', `This needs the ${role} role.`); return false }
    return true
  }
  const modeOf = (b: unknown): 'now' | 'idle' | null => {
    const m = (b as any)?.mode
    return (MODES as readonly unknown[]).includes(m) ? m : null
  }
  return async (fastify) => {
    if (!deps.service) {
      const off = registerBusySource('plex-identity', () => {
        const j = svc().active
        return j ? [j.phase === 'waiting-idle' ? 'a Plex restart waiting for nobody to be watching' : 'a Plex re-registration'] : []
      })
      const stop = startIdentityWatch(svc(), m => fastify.log.info(m))
      fastify.addHook('onClose', async () => { stop(); off() })
    }

    fastify.get<{ Querystring: { refresh?: string } }>('/identity', async (req, reply) => {
      try {
        const role = req.session?.role ?? 'viewer'
        const v = await svc().view(req.query.refresh === '1' && hasRole(role, 'operator'))
        // Who is watching is for operators and up; a viewer gets the count.
        const watching = v.watching && !hasRole(role, 'operator') ? { count: v.watching.count, people: [] } : v.watching
        // The Home Assistant side names an integration of the house: operators and up too.
        const ha = hasRole(role, 'operator') ? v.ha : null
        return { success: true, data: { ...v, watching, ha } }
      } catch (e) { return fail(req, reply, e) }
    })

    fastify.post<{ Body: { mode?: unknown } }>('/identity/reregister', async (req, reply) => {
      if (!need(req, reply, 'operator')) return
      const mode = modeOf(req.body)
      if (!mode) return sendRefusal(reply, 400, 'bad_request', 'Choose "now" or "when nobody is watching".')
      try {
        const s = svc()
        if (s.active) throw new IdentityRefusal(409, 'in_progress', 'A Plex re-registration is already running. Wait for it to finish.')
        const check = await s.check()
        if (check.state === 'ok') throw new IdentityRefusal(409, 'nothing_to_fix', 'Plex.tv already lists your server correctly, so there is nothing to re-register. Nothing was restarted.')
        if (check.state === 'unknown') throw new IdentityRefusal(409, 'unknown', `${check.headline} Nothing was restarted.`)
        const w = watchSentence(await s.watching())
        const summary = mode === 'now'
          ? `Restart Plex now so it registers with plex.tv again? ${w} Streams stop for a minute or two.`
          : `Restart Plex as soon as nobody is watching, so it registers with plex.tv again? HyperProx looks every 30 seconds and gives up after 6 hours. ${w}`
        if (!(await requireConfirm(req, reply, summary.slice(0, 390)))) return
        return { success: true, data: { job: await s.reregister(mode, req.session!.email) } }
      } catch (e) { return fail(req, reply, e) }
    })

    fastify.post('/identity/cancel', async (req, reply) => {
      if (!need(req, reply, 'operator')) return
      try { return { success: true, data: { cancelled: svc().cancel(req.session!.email), job: svc().jobNow } } } catch (e) { return fail(req, reply, e) }
    })

    fastify.post<{ Body: { mode?: unknown } }>('/identity/ha-repair', async (req, reply) => {
      if (!need(req, reply, 'admin')) return
      const mode = modeOf(req.body)
      if (!mode) return sendRefusal(reply, 400, 'bad_request', 'Choose "now" or "when nobody is watching".')
      try {
        const s = svc()
        if (s.active) throw new IdentityRefusal(409, 'in_progress', 'A Plex re-registration is already running. Wait for it to finish.')
        const { remove } = await s.plan()
        const names = remove.map(e => `"${e.title}"`).join(', ')
        const when = mode === 'now' ? 'restart Plex now' : 'restart Plex as soon as nobody is watching'
        const summary = `Remove the Plex ${remove.length === 1 ? 'entry' : 'entries'} ${names} from Home Assistant, then ${when} so it registers with plex.tv again? Adding Plex back in Home Assistant is then one sign-in. ${watchSentence(await s.watching())}`
        if (!(await requireConfirm(req, reply, summary.slice(0, 390)))) return
        return { success: true, data: await s.repair(mode, req.session!.email) }
      } catch (e) { return fail(req, reply, e) }
    })
  }
}

export const plexIdentityRoutes = buildPlexIdentityRoutes()
