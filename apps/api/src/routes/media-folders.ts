// =============================================================================
//  HyperProx — Media folders routes (the Catalogue wizard's "Media folders" step)
//  Under /api/catalogue/wizard, so roles.ts already makes every method admin; saving is also confirmed on the page.
// =============================================================================

import type { FastifyPluginAsync } from 'fastify'
import { currentContext } from '../lib/auth'
import { ownerOf } from './ai'
import { FOLDER_KINDS, KIND_LABEL, appLibraries, takesMediaFolders } from '../lib/media-folders/logic'
import { browse, getSaved, listRoots, MediaFolderError, planFor, putSaved, type MediaDeps } from '../lib/media-folders/service'
import { realMediaDeps } from '../lib/media-folders/production'

export interface MediaRoutesDeps { media: MediaDeps; whoami: () => string }

export const mediaFolderRoutes = (over: Partial<MediaRoutesDeps> = {}): FastifyPluginAsync => async fastify => {
  const deps: MediaRoutesDeps = { media: realMediaDeps(), whoami: () => ownerOf(currentContext()), ...over }
  const fail = (reply: any, e: any) => {
    if (e instanceof MediaFolderError) return reply.status(400).send({ success: false, error: e.message })
    return reply.status(502).send({ success: false, error: 'The node could not be read. Check its saved login.' })
  }
  const nodeOf = (q: any) => (typeof q?.node === 'string' && /^[A-Za-z0-9-]{1,63}$/.test(q.node) ? q.node : '')

  // GET /wizard/media-folders — "Your media folders", with the kinds the wizard offers.
  fastify.get('/wizard/media-folders', async (_req, reply) => {
    const saved = await getSaved(deps.media)
    return reply.send({ success: true, data: { saved, kinds: FOLDER_KINDS.map(k => ({ key: k, label: KIND_LABEL[k] })) } })
  })
  // PUT — remember the folders; later installs default to them. Confirmed on the page (roles.ts).
  fastify.put<{ Body: { folders?: unknown } }>('/wizard/media-folders', async (req, reply) => {
    const r = await putSaved(req.body?.folders ?? [], deps.whoami(), deps.media)
    if (!r.saved) return reply.status(400).send({ success: false, error: 'The folders cannot be saved as they are.', problems: r.errors })
    return reply.send({ success: true, data: { saved: r.saved } })
  })
  // GET /wizard/media-folders/roots?node= — mounted storages and the usual media folders on a node.
  fastify.get<{ Querystring: { node?: string } }>('/wizard/media-folders/roots', async (req, reply) => {
    const node = nodeOf(req.query)
    if (!node) return reply.status(400).send({ success: false, error: 'Pick a node.' })
    try { return reply.send({ success: true, data: { node, roots: await listRoots(node, deps.media) } }) } catch (e) { return fail(reply, e) }
  })
  // GET /wizard/media-folders/browse?node=&path= — one folder's sub-folders. Read-only.
  fastify.get<{ Querystring: { node?: string; path?: string } }>('/wizard/media-folders/browse', async (req, reply) => {
    const node = nodeOf(req.query)
    const path = typeof req.query?.path === 'string' ? req.query.path : ''
    if (!node || !path) return reply.status(400).send({ success: false, error: 'Pick a node and a folder.' })
    try { return reply.send({ success: true, data: await browse(node, path, deps.media) }) } catch (e) { return fail(reply, e) }
  })
  // POST /wizard/media-folders/check — what installing a recipe with these folders would mount and create. Changes nothing.
  fastify.post<{ Body: { recipeId?: string; node?: string; folders?: unknown } }>('/wizard/media-folders/check', async (req, reply) => {
    const recipeId = String(req.body?.recipeId ?? ''); const node = nodeOf(req.body)
    if (!node || !takesMediaFolders(recipeId)) return reply.status(400).send({ success: false, error: 'That recipe does not take media folders.' })
    try {
      const p = await planFor(recipeId, req.body?.folders, node, deps.media)
      return reply.send({ success: true, data: { ...p, libraries: appLibraries(recipeId, p.mounts) } })
    } catch (e) { return fail(reply, e) }
  })
}
