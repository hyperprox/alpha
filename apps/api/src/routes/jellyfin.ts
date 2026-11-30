// =============================================================================
//  HyperProx — Jellyfin plug-in routes (/api/plugins/jellyfin)
//
//  Roles (lib/roles.ts):
//    GET  /live                viewer: now playing, counts, bandwidth (one shared reading every 2.5 s)
//    GET  /library             viewer: libraries, never watched, duplicates (read as the administrator; names of files
//                              are for operators and up)
//    POST /library/preview     operator: exactly what a removal would delete; changes nothing
//    POST /library/preview-copy admin: one extra copy of a film, by file
//    POST /library/remove      operator, with an in-page confirmation; refused by name for an API token
//    POST /fix/rescan          operator, confirmed in the page; refused for an API token
//    POST /fix/restart         operator, confirmed in the page; refused for an API token
//  Removal goes through Radarr or Sonarr (matched by id) or the one-file host delete, never Jellyfin's own delete.
//  Every fix and every removal is audited.
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { auditCredentialUse, auditOrThrow } from '../lib/audit'
import { hasRole } from '../lib/roles'
import { findPlugin } from '../plugins'
import { pluginEndpointClient } from '../lib/plugin-host'
import { jellyfinLive } from '../lib/jellyfin/logic'
import { RemoveRefused, previewCopyRemoval, previewRemoval, readLibrary, realFixDeps, remove, rescan, restart, type RemoveDeps } from '../lib/jellyfin/service'
import { runHostDelete } from '../lib/plex-remove/host-delete'
import { nodeExec as runOnNode } from '../lib/node-exec'
import { nodeAddress } from '../lib/ha'
import { livePve } from '../lib/pve-env'
import { auditBy } from '../lib/http/request-actor'

const client = async (id: string, ep = 'default', strict = false) => { const p = findPlugin(id); return p ? pluginEndpointClient(p, ep, { strict }) : null }

export const realRemoveDeps = (): RemoveDeps => ({
  ...realFixDeps(),
  sonarr: () => client('arrstack', 'default', true),
  radarr: () => client('arrstack', 'radarr', true),
  audit: (action, details) => auditCredentialUse(action, 'plugin:jellyfin', details),
  now: () => Date.now(),
  hostDelete: step => runHostDelete(async (node, command) => {
    const pve = livePve()
    const r = await runOnNode(node, command, { host: n => nodeAddress(pve as any, n), timeoutMs: 60_000, maxOutputBytes: 100_000 })
    return r ? { code: r.timedOut ? 124 : r.code, output: r.output } : null
  }, step),
})

function fail(reply: FastifyReply, e: any) {
  if (e instanceof RemoveRefused) return sendRefusal(reply, e.status, 'refused', e.message)
  return sendFailure(reply.request, reply, e, 'Jellyfin did not answer as expected. The details are in the log.', { status: 502 })
}

export function buildJellyfinRoutes(over: { deps?: () => RemoveDeps; live?: () => Promise<any> } = {}): FastifyPluginAsync {
  const deps = over.deps ?? realRemoveDeps
  const live = over.live ?? (async () => { const c = await client('jellyfin'); if (!c) throw new Error('Not configured yet: add your Jellyfin address and API key.'); return jellyfinLive(await c.get('/Sessions', 5000)) })
  let memo: { at: number; p: Promise<any> } | null = null
  const shared = () => {
    const now = Date.now()
    if (!memo || now - memo.at > 2500) { const p = live(); memo = { at: now, p }; p.catch(() => { if (memo?.p === p) memo = null }) }
    return memo.p
  }
  const need = (req: any, reply: FastifyReply, role: 'operator' | 'admin', tokenRefused = true): boolean => {
    if (tokenRefused && req.apiToken) { reply.status(403).send({ success: false, code: 'token_forbidden', error: 'An API token cannot do this.' }); return false }
    if (!hasRole(req.session?.role ?? 'viewer', role)) { reply.status(403).send({ success: false, code: 'forbidden', error: `This needs the ${role} role.` }); return false }
    return true
  }
  return async fastify => {
    fastify.get('/live', async (_req, reply) => {
      try { return { success: true, data: { ok: true, at: Date.now(), ...(await shared()) } } }
      catch (e: any) { return reply.send({ success: true, data: { ok: false, error: String(e?.message ?? e).slice(0, 200) } }) }
    })

    fastify.get('/library', async (req, reply) => {
      try {
        const d = await readLibrary(deps())
        // File paths are for operators and up.
        if (hasRole(req.session?.role ?? 'viewer', 'operator')) return { success: true, data: d }
        return { success: true, data: { ...d, duplicates: d.duplicates.map(g => g.map(c => ({ ...c, path: null }))) } }
      } catch (e) { return fail(reply, e) }
    })

    fastify.post<{ Body: { ids?: unknown } }>('/library/preview', async (req, reply) => {
      if (!need(req, reply, 'operator', false)) return
      try { return { success: true, data: await previewRemoval(req.session!.sid, req.body?.ids, deps()) } } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: { copyId?: unknown; keepId?: unknown } }>('/library/preview-copy', async (req, reply) => {
      if (!need(req, reply, 'admin', false)) return
      const { copyId, keepId } = req.body ?? {}
      if (typeof copyId !== 'string' || typeof keepId !== 'string' || !/^[0-9a-f-]{8,64}$/i.test(copyId) || !/^[0-9a-f-]{8,64}$/i.test(keepId)) return reply.status(400).send({ success: false, code: 'bad_request', error: 'Name the copy to remove and the copy to keep.' })
      try { return { success: true, data: await previewCopyRemoval(req.session!.sid, copyId, keepId, deps()) } } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: { previewId?: unknown } }>('/library/remove', async (req, reply) => {
      if (!need(req, reply, 'operator')) return
      try {
        const out = await remove(req.session!.sid, req.body?.previewId, req.session!.email, deps())
        const done = out.results.filter(r => r.removed)
        try { await auditOrThrow('jellyfin.library.remove', 'plugin:jellyfin', { ...auditBy(req.session!.email), removed: done.length, failed: out.results.length - done.length, titles: out.results.map(r => `${r.removed ? 'removed' : 'kept'}: ${r.title} (${r.via})`) }) } catch { /* per-item rows were written */ }
        return { success: true, data: out }
      } catch (e) { return fail(reply, e) }
    })

    for (const [name, run] of [['rescan', () => rescan(deps())], ['restart', () => restart(deps())]] as const) {
      fastify.post(`/fix/${name}`, async (req, reply) => {
        if (!need(req, reply, 'operator')) return
        try {
          await auditOrThrow(`jellyfin.fix.${name}`, 'plugin:jellyfin', { ...auditBy(req.session!.email) })
          return { success: true, data: { message: await run() } }
        } catch (e) { return fail(reply, e) }
      })
    }
  }
}

export const jellyfinRoutes = buildJellyfinRoutes()
