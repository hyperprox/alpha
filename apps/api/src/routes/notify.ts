// =============================================================================
//  HyperProx — Settings → Notifications API
//  /api/settings/notifications/*: admin only (lib/roles.ts makes every
//  /api/settings route admin, reads included). Turning "usable while locked"
//  on or off is owner only: it moves a secret out of or into the vault.
//  Responses carry masks and result codes, never a URL, token or body.
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { currentContext, isReconfirmed } from '../lib/auth'
import { contextActor } from '../lib/http/request-actor'
import { sendRefusal } from '../lib/failure'
import { auditOrThrow } from '../lib/audit'
import { inviteOrigin } from './users'
import { normalisePublicUrl, savePublicUrl, savedPublicUrl } from '../lib/notify/public-url'
import { getNotifyService } from '../lib/notify'
import {
  NotifyForbiddenError, NotifyInputError, NotifyNotFoundError, NotifyUnavailableError, publicUrlFrom,
  type Actor, type ChannelInput, type NotifyService,
} from '../lib/notify/service'
import { CHANNEL_KINDS, FAMILIES, LOCKED_OK, SELF_HOSTABLE } from '../lib/notify/types'

const INPUT_KEYS: Array<keyof ChannelInput> = [
  'name', 'kind', 'enabled', 'minSeverity', 'eventFilter', 'quietHours', 'lanOverride', 'usableWhileLocked', 'private', 'chatId',
  'url', 'token', 'botToken', 'signingSecret', 'clearToken', 'clearSigningSecret',
]

function pick(body: unknown): ChannelInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of INPUT_KEYS) if (k in b) out[k] = b[k]
  return out as ChannelInput
}

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof NotifyInputError) return sendRefusal(reply, 400, 'bad_input', e.message)
  if (e instanceof NotifyForbiddenError) return sendRefusal(reply, 403, 'forbidden', e.message)
  if (e instanceof NotifyNotFoundError) return sendRefusal(reply, 404, 'not_found', e.message)
  if (e instanceof NotifyUnavailableError) return sendRefusal(reply, 409, 'unavailable', e.message)
  if ((e as Error)?.name === 'VaultLockedError') return sendRefusal(reply, 409, 'vault_unwritable', 'The vault cannot be written right now; sign in again and retry.')
  // Anything else could carry an address or a token in its message: say nothing specific.
  reply.log?.warn?.(`[notify] request failed: ${(e as any)?.code ?? (e as Error)?.name ?? 'error'}`)
  return sendRefusal(reply, 500, 'internal', 'Could not complete that; nothing was sent.')
}

export function buildNotifyRoutes(deps: { service?: NotifyService } = {}): FastifyPluginAsync {
  return async (fastify) => {
    const svc = (): NotifyService => {
      const s = deps.service ?? getNotifyService()
      if (!s) throw new NotifyUnavailableError('Notifications are not running.')
      return s
    }
    /** Who asked (lib/http/request-actor.ts); outside a signed-in request, nothing here runs. */
    const actor = (): Actor => {
      if (!currentContext()) throw new NotifyForbiddenError('Sign in first.')
      return contextActor()
    }

    fastify.get('/channels', async (req, reply) => {
      try {
        return {
          ok: true,
          channels: await svc().listChannels(),
          meta: {
            kinds: CHANNEL_KINDS, families: FAMILIES, selfHostable: SELF_HOSTABLE, lockedOk: LOCKED_OK,
            canSetUsableWhileLocked: actor().role === 'owner', publicUrlSet: !!(savedPublicUrl() ?? publicUrlFrom(process.env)),
            publicUrl: savedPublicUrl() ?? publicUrlFrom(process.env) ?? null,
            publicUrlFromEnv: !savedPublicUrl() && !!publicUrlFrom(process.env),
            publicUrlInstalled: publicUrlFrom(process.env) ?? null,
            publicUrlSuggest: inviteOrigin(req),
          },
        }
      } catch (e) { return fail(reply, e) }
    })

    /**
     * Marking a channel private lets sign-in links reach it, so it needs the master password again (an API
     * token can never do it). Other edits do not.
     */
    const privateNeedsReconfirm = async (body: unknown, id: string | null): Promise<boolean> => {
      if ((body as any)?.private !== true) return false
      if (id) { const cur = (await svc().listChannels()).find(c => c.id === id); if (cur?.private) return false }
      const c = currentContext()
      return !c || !isReconfirmed(c.sid)
    }
    const RECONFIRM = { ok: false, code: 'reconfirm_required', error: 'Re-enter your master password to mark a channel private' }

    // PUT /public-url { url }: the address messages link to (an empty url clears it). Admin (every /api/settings route),
    // audited first, never an API token's. A saved address wins over the install's HYPERPROX_PUBLIC_URL; clearing it
    // goes back to that one.
    fastify.put<{ Body: { url?: unknown } }>('/public-url', async (req, reply) => {
      const raw = typeof req.body?.url === 'string' ? req.body.url : ''
      if (raw.trim() !== '' && !normalisePublicUrl(raw)) return sendRefusal(reply, 400, 'bad_input', 'That is not a web address. Use the address you open HyperProx at, such as https://hyperprox.example.com.')
      try {
        const who = actor()
        await auditOrThrow('notify.public-url', 'notifications', { by: who.email, set: raw.trim() !== '' })
        const url = await savePublicUrl(raw, who.email)
        return { ok: true, publicUrl: url ?? publicUrlFrom(process.env) ?? null }
      } catch (e) { return fail(reply, e) }
    })

    fastify.post('/channels', async (req, reply) => {
      if (await privateNeedsReconfirm(req.body, null)) return reply.status(403).send(RECONFIRM)
      try { return reply.status(201).send({ ok: true, channel: await svc().createChannel(pick(req.body), actor()) }) }
      catch (e) { return fail(reply, e) }
    })

    fastify.put<{ Params: { id: string } }>('/channels/:id', async (req, reply) => {
      try { if (await privateNeedsReconfirm(req.body, req.params.id)) return reply.status(403).send(RECONFIRM) } catch (e) { return fail(reply, e) }
      try { return { ok: true, channel: await svc().updateChannel(req.params.id, pick(req.body), actor()) } }
      catch (e) { return fail(reply, e) }
    })

    fastify.delete<{ Params: { id: string } }>('/channels/:id', async (req, reply) => {
      try { await svc().deleteChannel(req.params.id, actor()); return { ok: true } }
      catch (e) { return fail(reply, e) }
    })

    fastify.post<{ Params: { id: string } }>('/channels/:id/test', async (req, reply) => {
      try { return { ok: true, result: await svc().testChannel(req.params.id, actor()) } }
      catch (e) { return fail(reply, e) }
    })

    fastify.get<{ Querystring: { channelId?: string; limit?: string } }>('/deliveries', async (req, reply) => {
      try { return { ok: true, deliveries: await svc().deliveries(req.query.channelId || undefined, Number(req.query.limit) || 50) } }
      catch (e) { return fail(reply, e) }
    })
  }
}

export const notifyRoutes = buildNotifyRoutes()
