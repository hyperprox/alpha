// =============================================================================
//  HyperProx — the Catalogue standard routes (/api/catalogue/standard)
//
//  Admin for every method, reads included (roles.ts: they name guests, addresses and vault items). A fix changes the
//  cluster, so it is confirmed on the page (roles.ts needsConfirm) and refused for an API token here as well.
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { CATALOGUE, findRecipe } from '../lib/catalogue'
import { currentContext } from '../lib/auth'
import { ownerOf } from './ai'
import { homePve } from '../lib/pve-env'
import { wizardStore } from '../lib/catalogue-store'
import { applicability, POINTS, type PointId } from '../lib/catalogue-standard/points'
import { checkStandard, pluginOf, summarise, type GuestRef } from '../lib/catalogue-standard/check'
import { describeFix, fixPoint, FixRefusal, type FixDeps } from '../lib/catalogue-standard/fix'
import { checkChoices, planStandard } from '../lib/catalogue-standard/plan'
import { ipFromConfig } from '../lib/catalogue-standard/guest'
import { realStandardDeps } from '../lib/catalogue-standard/deps'
import type { DetectResult } from '../lib/catalogue-detect'
import { listAccelerators, type GpuUse } from '../lib/accelerators'
import { realMediaDeps } from '../lib/media-folders/production'

export interface StandardRouteDeps {
  detected(refresh: boolean): Promise<DetectResult>
  whoami(): string
  deps(by: string): FixDeps
  /** The guest as the cluster has it now, or null. */
  guest(vmid: number, detected: DetectResult, recipeId: string): Promise<GuestRef | null>
}

const refuse = (reply: FastifyReply, status: number, error: string, code?: string) => reply.status(status).send({ success: false, error, ...(code ? { code } : {}) })

export const standardRoutes = (detected: StandardRouteDeps['detected'], over: Partial<StandardRouteDeps> = {}): FastifyPluginAsync => async fastify => {
  const d: StandardRouteDeps = {
    detected, whoami: () => ownerOf(currentContext()),
    deps: by => realStandardDeps(by, detected),
    async guest(vmid, det, recipeId) {
      const rows = await homePve().getClusterResources('vm').catch(() => [] as any[])
      const row = (rows as any[]).find(r => Number(r.vmid) === vmid && (r.type === 'lxc' || r.type === 'qemu'))
      if (!row) return null
      // Only a guest this recipe is known to run in (found by the Catalogue's detection, or made by an install).
      const seen = (det.apps[recipeId] ?? []).find(x => x.guest && Number(x.guest.vmid) === vmid)
      const job = (await wizardStore().list('job').catch(() => [])).map(r => r.data as any).find(j => j?.recipeId === recipeId && Number(j?.vmid) === vmid && j?.status === 'completed')
      if (!seen && !job) return null
      const cfg = await homePve().fetchStrict<Record<string, any>>(`/nodes/${encodeURIComponent(row.node)}/${row.type}/${vmid}/config`).catch(() => ({}))
      const ip = ipFromConfig(row.type, cfg) ?? (seen?.target ? seen.target.split(':')[0] : null) ?? (job?.ip ? String(job.ip).split('/')[0] : null)
      return { vmid, node: String(row.node), type: row.type, ip, ...(row.name ? { hostname: String(row.name) } : {}) }
    },
    ...over,
  }
  const vmidOf = (raw: unknown) => { const n = Number(raw); return Number.isInteger(n) && n >= 100 && n < 1_000_000_000 ? n : null }
  const pointOf = (raw: unknown): PointId | null => (POINTS as readonly string[]).includes(String(raw)) ? (raw as PointId) : null

  // GET /recipes — which points apply to every recipe, with why not for the ones that do not.
  fastify.get('/recipes', async (_req, reply) => reply.send({ success: true, data: { recipes: CATALOGUE.map(r => ({
    id: r.id, name: r.name, plugin: pluginOf(r), points: applicability(r, pluginOf(r)),
  })) } }))

  // GET /accelerators?use= — every node's graphics, with what already uses each card. Reads over the node logins: a person only.
  fastify.get<{ Querystring: { use?: string } }>('/accelerators', async (req, reply) => {
    if ((req as any).apiToken) return refuse(reply, 403, 'API tokens cannot look at the nodes\' graphics.', 'token_forbidden')
    const use = (['transcoding', 'inference', 'detection'] as const).find(u => u === req.query.use) as GpuUse | undefined
    const media = realMediaDeps()
    const rows = await homePve().getClusterResources('vm').catch(() => [] as any[])
    const data = await listAccelerators({
      nodeRun: media.nodeRun, nodes: media.nodes,
      guests: async node => {
        const mine = (rows as any[]).filter(x => x.node === node && x.type === 'lxc').slice(0, 80)
        const out: Array<{ vmid: number; name: string; config: Record<string, any> }> = []
        for (const g of mine) out.push({ vmid: Number(g.vmid), name: String(g.name ?? g.vmid), config: await homePve().fetchStrict<Record<string, any>>(`/nodes/${encodeURIComponent(node)}/lxc/${g.vmid}/config`).catch(() => ({})) })
        return out
      },
    }, use)
    return reply.send({ success: true, data: { nodes: data } })
  })

  // POST /plan — the seven points for an install being planned, with what the install will do about each.
  fastify.post<{ Body: { recipeId?: string; publish?: boolean; mediaFolders?: boolean; bindMounts?: boolean; choices?: unknown } }>('/plan', async (req, reply) => {
    const r = findRecipe(String(req.body?.recipeId ?? ''))
    if (!r) return refuse(reply, 404, 'No such recipe.')
    const choices = checkChoices(req.body?.choices)
    return reply.send({ success: true, data: { choices, items: planStandard(r, { publish: req.body?.publish === true, mediaFolders: req.body?.mediaFolders === true, bindMounts: req.body?.bindMounts === true }, choices) } })
  })

  // GET /guest/:vmid?recipe= — the seven points for one installed app, read now.
  fastify.get<{ Params: { vmid: string }; Querystring: { recipe?: string } }>('/guest/:vmid', async (req, reply) => {
    const vmid = vmidOf(req.params.vmid); const recipe = findRecipe(String(req.query.recipe ?? ''))
    if (!vmid || !recipe) return refuse(reply, 400, 'Say which guest and which app.')
    const g = await d.guest(vmid, await d.detected(false), recipe.id)
    if (!g) return refuse(reply, 404, `${recipe.name} is not known to run in guest ${vmid}.`)
    const points = await checkStandard(recipe, g, d.deps(d.whoami()))
    return reply.send({ success: true, data: { vmid, recipe: recipe.id, guest: g, points, summary: summarise(points) } })
  })

  // POST /guest/:vmid/describe — what a fix would do, in words, changing nothing (the confirm text).
  fastify.post<{ Params: { vmid: string }; Body: { recipe?: string; point?: string } }>('/guest/:vmid/describe', async (req, reply) => {
    if ((req as any).apiToken) return refuse(reply, 403, 'API tokens cannot set up the standard.', 'token_forbidden')
    const vmid = vmidOf(req.params.vmid); const recipe = findRecipe(String(req.body?.recipe ?? '')); const point = pointOf(req.body?.point)
    if (!vmid || !recipe || !point) return refuse(reply, 400, 'Say which guest, app and point.')
    const g = await d.guest(vmid, await d.detected(false), recipe.id)
    if (!g) return refuse(reply, 404, `${recipe.name} is not known to run in guest ${vmid}.`)
    try { return reply.send({ success: true, data: { text: await describeFix(point, g, recipe, d.deps(d.whoami())) } }) }
    catch (e: any) { return refuse(reply, e instanceof FixRefusal ? 409 : 502, e.message) }
  })

  // POST /guest/:vmid/fix — set one point up, then read it back. Confirmed on the page; never an API token.
  fastify.post<{ Params: { vmid: string }; Body: { recipe?: string; point?: string; zone?: string; name?: string; instanceId?: string; user?: string; password?: string } }>('/guest/:vmid/fix', async (req, reply) => {
    if ((req as any).apiToken) return refuse(reply, 403, 'API tokens cannot set up the standard.', 'token_forbidden')
    const vmid = vmidOf(req.params.vmid); const recipe = findRecipe(String(req.body?.recipe ?? '')); const point = pointOf(req.body?.point)
    if (!vmid || !recipe || !point) return refuse(reply, 400, 'Say which guest, app and point.')
    const g = await d.guest(vmid, await d.detected(false), recipe.id)
    if (!g) return refuse(reply, 404, `${recipe.name} is not known to run in guest ${vmid}.`)
    try {
      const done = await fixPoint(point, g, recipe, d.deps(d.whoami()), { zone: req.body?.zone, name: req.body?.name, instanceId: req.body?.instanceId, user: req.body?.user, password: req.body?.password })
      const points = await checkStandard(recipe, g, d.deps(d.whoami()))
      return reply.send({ success: true, data: { done, points, summary: summarise(points) } })
    } catch (e: any) { return refuse(reply, e instanceof FixRefusal ? 409 : 502, e.message) }
  })
}
