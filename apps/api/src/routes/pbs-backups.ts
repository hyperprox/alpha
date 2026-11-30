// =============================================================================
//  HyperProx — Proxmox Backup Server: backups from the cluster side (/api/plugins/pbs/instances/:iid/backups/...)
//
//  Reads are operator (they name guests); listing a backup's files and every job's output are admin. Every change is
//  admin with an in-page confirmation (lib/roles.ts), which keeps API tokens out; the service refuses a token again
//  by name and audits every attempt. Nothing here takes a path to a file on a node: a single-file download streams
//  what Proxmox's file-restore returns for a snapshot this server holds.
// =============================================================================

import crypto from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { actorOf, auditBy } from '../lib/http/request-actor'
import { auditCredentialUse } from '../lib/audit'
import { sendRefusal } from '../lib/failure'
import { PbsInputError } from '../lib/pbs/instances'
import { PbsRefusal } from '../lib/pbs/service'
import { ManageRefusal } from '../lib/pbs/manage'
import { pbsService } from '../lib/pbs'
import { BackupRefusal } from '../lib/pbs/guest-backups/context'
import { backupsService, clusterClient, readSchedule, saveSchedule, startBackupSchedule } from '../lib/pbs/guest-backups'
import { lastTests } from '../lib/pbs/guest-backups/schedule'

type P = { Params: { iid: string } }
const acksOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : [])

function fail(reply: FastifyReply, e: any) {
  if (e instanceof BackupRefusal) return sendRefusal(reply, e.status, e.code, e.message, e.extra)
  if (e instanceof PbsRefusal) return sendRefusal(reply, e.status, e.code, e.message, e.extra)
  if (e instanceof PbsInputError) return sendRefusal(reply, e.status, 'bad_input', e.message)
  if (e instanceof ManageRefusal) return sendRefusal(reply, e.status, e.code, e.message, { problems: e.problems })
  throw e
}

// A download is two steps: a confirmed POST names the file and returns a one-use link; the GET streams it.
const links = new Map<string, { sid: string; clusterId: string; url: string; filename: string; exp: number }>()

export const pbsBackupsRoutes: FastifyPluginAsync = async (fastify) => {
  const svc = () => backupsService((fastify as any).prisma)
  const stop = startBackupSchedule((fastify as any).prisma, m => fastify.log.warn(m))
  fastify.addHook('onClose', async () => { stop() })

  // A refusal the gate makes (role, re-confirmation, token) never reaches a handler: record it, like routes/pbs.ts does.
  fastify.addHook('onResponse', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || reply.statusCode < 400 || !req.session || reply.statusCode === 401 || reply.statusCode === 423) return
    const m = /\/instances\/([^/]+)\/(backups\/[a-z/-]+|manage\/(?:protect|retention))$/.exec(req.url.split('?')[0])
    if (!m) return
    await auditCredentialUse('pbs.backups', `pbs:${m[1].replace(/[^a-z0-9]/gi, '').slice(0, 20)}`, { ...auditBy(actorOf(req)), via: req.apiToken ? `api:${req.apiToken.name}` : 'session', action: m[2], result: `refused:http_${reply.statusCode}` }).catch(() => {})
  })

  // The coverage view: every guest and its backup status, the jobs, the problems, and orphaned backup groups.
  fastify.get<P>('/instances/:iid/backups', async (req, reply) => {
    try { return { success: true, data: await svc().view(req.params.iid) } } catch (e) { return fail(reply, e) }
  })

  // The status chip for the Guests views: one line per guest of every cluster any backup server here backs up.
  fastify.get('/backup-status', async (_req, reply) => {
    try {
      const out: Record<string, unknown> = {}
      const servers: Array<{ id: string; name: string }> = []
      for (const m of await pbsService().instances.list()) {
        servers.push({ id: m.id, name: m.name })
        let v: Awaited<ReturnType<ReturnType<typeof svc>['view']>>
        try { v = await svc().view(m.id) } catch { continue }
        for (const c of v.clusters) for (const g of c.guests) {
          const key = `${c.clusterId}:${g.vmid}`
          const prev = out[key] as any
          if (prev?.backedUp && !g.backedUp) continue
          out[key] = { server: m.id, backedUp: g.backedUp, why: g.why, jobs: g.jobs.map(j => j.id), last: g.last, lastTask: g.lastTask, template: g.template, isPbsServer: g.isPbsServer }
        }
      }
      return { success: true, data: { servers, guests: out } }
    } catch (e) { return fail(reply, e) }
  })

  // ── jobs ───────────────────────────────────────────────────────────────

  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/preview-add', async (req, reply) => {
    try { const b = req.body ?? {}; return { success: true, data: await svc().previewAdd(req.params.iid, String(b.clusterId ?? ''), String(b.job ?? ''), Number(b.vmid)) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/preview-create', async (req, reply) => {
    try { const b = req.body ?? {}; return { success: true, data: await svc().previewCreate(req.params.iid, String(b.clusterId ?? ''), b.job) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/add', async (req, reply) => {
    try { const b = req.body ?? {}; return { success: true, data: await svc().addToJob(req.params.iid, actorOf(req), String(b.clusterId ?? ''), String(b.job ?? ''), Number(b.vmid), acksOf(b.acks)) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/remove', async (req, reply) => {
    try { const b = req.body ?? {}; return { success: true, data: await svc().removeFromJob(req.params.iid, actorOf(req), String(b.clusterId ?? ''), String(b.job ?? ''), Number(b.vmid), b.deleteIfEmpty === true) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/create', async (req, reply) => {
    try { const b = req.body ?? {}; return reply.status(201).send({ success: true, data: await svc().createJob(req.params.iid, actorOf(req), String(b.clusterId ?? ''), b.job, acksOf(b.acks)) }) } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/jobs/fix-dead', async (req, reply) => {
    try { return { success: true, data: await svc().fixDead(req.params.iid, actorOf(req), String((req.body ?? {}).clusterId ?? '')) } } catch (e) { return fail(reply, e) }
  })

  // ── restore ────────────────────────────────────────────────────────────

  fastify.get<P & { Querystring: { clusterId?: string; node?: string } }>('/instances/:iid/backups/restore/options', async (req, reply) => {
    try { return { success: true, data: await svc().restoreOptions(req.params.iid, String(req.query.clusterId ?? ''), req.query.node) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/restore/new', async (req, reply) => {
    try { return reply.status(202).send({ success: true, data: await svc().restoreAsNew(req.params.iid, actorOf(req), req.body ?? {}) }) } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/restore/over', async (req, reply) => {
    try { return reply.status(202).send({ success: true, data: await svc().restoreOverOriginal(req.params.iid, actorOf(req), req.body ?? {}) }) } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/test', async (req, reply) => {
    try { return reply.status(202).send({ success: true, data: await svc().testBackup(req.params.iid, actorOf(req), req.body ?? {}) }) } catch (e) { return fail(reply, e) }
  })
  fastify.get<{ Params: { iid: string; jid: string } }>('/instances/:iid/backups/jobs-run/:jid', async (req, reply) => {
    try {
      const j = await svc().job(req.params.jid)
      if (!j || j.instanceId !== req.params.iid) return sendRefusal(reply, 404, 'no_job', 'No such job.')
      return { success: true, data: j }
    } catch (e) { return fail(reply, e) }
  })
  fastify.get<P>('/instances/:iid/backups/jobs-run', async (req, reply) => {
    try { const jobs = await svc().recent(req.params.iid); return { success: true, data: { jobs, lastTests: lastTests(jobs) } } } catch (e) { return fail(reply, e) }
  })

  fastify.get<P>('/instances/:iid/backups/test/schedule', async (req, reply) => {
    try { return { success: true, data: await readSchedule(req.params.iid) } } catch (e) { return fail(reply, e) }
  })
  fastify.put<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/test/schedule', async (req, reply) => {
    try {
      const a = actorOf(req)
      if (a.token) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens can never change backups.')
      const r = await saveSchedule(req.params.iid, req.body ?? {})
      if (!r.s) return sendRefusal(reply, 422, 'bad_input', r.errors.join(' '))
      await auditCredentialUse('pbs.backups', `pbs:${req.params.iid.replace(/[^a-z0-9]/gi, '').slice(0, 20)}`, { ...auditBy(a), action: 'restore-test.schedule', enabled: r.s.enabled, everyDays: r.s.everyDays, hour: r.s.hour, result: 'done' })
      return { success: true, data: r.s }
    } catch (e) { return fail(reply, e) }
  })

  // ── single files ───────────────────────────────────────────────────────

  fastify.get<P & { Querystring: Record<string, string> }>('/instances/:iid/backups/files', async (req, reply) => {
    try { const q = req.query; return { success: true, data: await svc().files(req.params.iid, String(q.clusterId ?? ''), q) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/backups/files/download', async (req, reply) => {
    try {
      const b = req.body ?? {}
      const d = await svc().downloadPath(req.params.iid, actorOf(req), String(b.clusterId ?? ''), b, b.tar === true)
      const token = crypto.randomBytes(24).toString('hex')
      for (const [k, v] of links) if (v.exp < Date.now()) links.delete(k)
      links.set(token, { sid: actorOf(req).sid, clusterId: d.clusterId, url: d.pveUrl, filename: d.filename, exp: Date.now() + 60_000 })
      return { success: true, data: { link: `/api/plugins/pbs/guest-backups/download/${token}`, filename: d.filename } }
    } catch (e) { return fail(reply, e) }
  })
  fastify.get<{ Params: { token: string } }>('/backups/download/:token', async (req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply) => {
    const l = links.get(req.params.token)
    links.delete(req.params.token)
    if (!l || l.exp < Date.now() || l.sid !== actorOf(req).sid) return sendRefusal(reply, 410, 'link_expired', 'That download link has expired or was already used. Start it again.')
    try {
      const res = await clusterClient(l.clusterId).rawGet(l.url, 600_000)
      reply.raw.on('close', () => res.destroy())
      const safe = l.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'download'
      return reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', `attachment; filename="${safe}"`).header('Cache-Control', 'no-store').send(res)
    } catch (e: any) { return sendRefusal(reply, 502, 'download_failed', `Proxmox's file-restore helper timed out or failed (${String(e?.message ?? '').slice(0, 120)}). Single-file download is beta; restore the whole guest as new instead.`) }
  })

  // ── clearing and pruning (the manage token; see lib/pbs/manage.ts) ─────────

  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/manage/protect', async (req, reply) => {
    try { return { success: true, data: await pbsService().manager.setProtected(req.params.iid, actorOf(req), req.body ?? {}) } } catch (e) { return fail(reply, e) }
  })
  fastify.get<P & { Querystring: { store?: string } }>('/instances/:iid/manage/retention', async (req, reply) => {
    try { return { success: true, data: await pbsService().manager.retentionJobs(req.params.iid, String(req.query.store ?? '')) } } catch (e) { return fail(reply, e) }
  })
  fastify.post<P & { Body: Record<string, unknown> }>('/instances/:iid/manage/retention', async (req, reply) => {
    try { const r = await pbsService().manager.setRetention(req.params.iid, actorOf(req), req.body ?? {}); pbsService().forget(req.params.iid); return { success: true, data: r } } catch (e) { return fail(reply, e) }
  })
}
