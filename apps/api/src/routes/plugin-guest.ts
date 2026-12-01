// =============================================================================
//  HyperProx — "Which container runs it?" for a plug-in (/api/plugins/<id>/guest)
//
//  GET  the guest HyperProx found for the plug-in (and how), plus every guest a person may pick from.
//  PUT  remember the guest a person picked ({ vmid, cluster? }), or forget it ({ vmid: null }) so it is found by its
//       address again. Admin only, never an API token, confirmed on the page and audited before it is saved.
//  The finding itself is lib/guest-resolve.ts; the plug-ins that need a machine (Ollama, Authelia, the Arr Stack's VPN)
//  list their address here.
// =============================================================================

import type { FastifyPluginAsync } from 'fastify'
import { auditOrThrow } from '../lib/audit'
import { hasRole } from '../lib/roles'
import { sendFailure, sendRefusal } from '../lib/failure'
import { rememberGuest, validatePick } from '../lib/guest-resolve'
import { GUEST_PLUGINS, guestViewOf } from '../lib/plugin-guest'

export const pluginGuestRoutes: FastifyPluginAsync = async (fastify) => {
  for (const plugin of GUEST_PLUGINS) {
    fastify.get(`/${plugin}/guest`, async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot read this.')
      if (!req.session || !hasRole(req.session.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      try { return { success: true, data: await guestViewOf(plugin) } } catch (e) { return sendFailure(req, reply, e, 'HyperProx could not list the guests. The details are in the log.', { status: 502 }) }
    })
    fastify.put(`/${plugin}/guest`, async (req, reply) => {
      if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot use this route.')
      const s = req.session
      if (!s || !hasRole(s.role, 'admin')) return sendRefusal(reply, 403, 'forbidden', 'This needs the admin role.')
      const b = req.body
      if (!b || typeof b !== 'object' || Array.isArray(b)) return sendRefusal(reply, 400, 'bad_request', 'Send a JSON body.')
      const { vmid, cluster } = b as Record<string, unknown>
      try {
        if (vmid === null) {
          await auditOrThrow('plugin-guest.forget', `plugin:${plugin}`, { by: s.email })
          await rememberGuest(plugin, null)
          return { success: true, data: { message: 'HyperProx will find the container by its address again.', ...(await guestViewOf(plugin)) } }
        }
        const ok = await validatePick(vmid, cluster)
        if (!ok) return sendRefusal(reply, 404, 'not_found', 'That guest is not in the cluster any more. Read the list again and pick one.')
        await auditOrThrow('plugin-guest.set', `plugin:${plugin}`, { by: s.email, vmid: ok.vmid, cluster: ok.cluster })
        await rememberGuest(plugin, { vmid: ok.vmid, cluster: ok.cluster })
        return { success: true, data: { message: `HyperProx will use ${ok.name} (${ok.vmid}) for this plug-in.`, ...(await guestViewOf(plugin)) } }
      } catch (e) { return sendFailure(req, reply, e, 'The choice was not saved. The details are in the log.', { status: 502 }) }
    })
  }
}
