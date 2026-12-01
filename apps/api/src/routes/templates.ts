// =============================================================================
//  HyperProx — Templates (/api/templates)
//
//  Container templates, ISO images, VM templates, cloud-init quick start and the
//  "Create from template" wizard. Admin for every method (lib/roles.ts); every
//  change is confirmed on the page, refused to API tokens, audited, and tracked
//  by a busy marker while it runs (lib/long-jobs.ts).
// =============================================================================

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { sendFailure, sendRefusal } from '../lib/failure'
import { actorOf, actorWords } from '../lib/http/request-actor'
import { auditOrThrow } from '../lib/audit'
import { ProxmoxClient } from '../lib/proxmox-client'
import { currentContext } from '../lib/auth'
import { ownerOf } from './ai'
import { busyJobs, endLongJob, registerLongJob } from '../lib/long-jobs'
import { vaultWritable, setCredentials, deleteProviderCredentials } from '../lib/credentials'
import { proposeFor, readLiveAddresses, notePartial, wizardView, detectFromView } from '../lib/catalogue-installer'
import { recommend, scoreNodes } from '../lib/wizard-placement'
import { CLOUD_IMAGES, CATEGORY_LABELS, searchTiles, validateSourcesChange } from '../lib/templates/model'
import { readSources, saveSources } from '../lib/templates/sources'
import * as svc from '../lib/templates/service'
import * as wiz from '../lib/templates/wizard'
import { loadState as loadSyncState, checkNow as checkCatalogueNow } from '../lib/templates/catalogue-sync-prod'
import * as tk from '../lib/turnkey/service'
import { SERVICE_NAME, fitFor } from '../lib/turnkey/model'
import { productionExecutor } from '../lib/updates/executor'

function pve(): ProxmoxClient {
  return new ProxmoxClient(process.env.PROXMOX_HOST!, Number(process.env.PROXMOX_PORT ?? 8006), `${process.env.PROXMOX_USER}!${process.env.PROXMOX_TOKEN_ID}`, process.env.PROXMOX_TOKEN_SECRET!)
}

export function realDeps(): wiz.TplDeps {
  return {
    pve: pve(),
    cluster: async () => {
      const { view, deps } = await wizardView()
      const live = await readLiveAddresses(deps.client, view.guests)
      notePartial(view, live)
      return { view, live, rule: await deps.readRule(), naming: await deps.readNaming() }
    },
    vaultOpen: async () => vaultWritable(),
    saveSecrets: (c, p, v) => setCredentials(c, p, v),
    deleteSecrets: (c, p) => deleteProviderCredentials(c, p),
    audit: (a, r, d) => auditOrThrow(a, r, d),
    fetchText: async url => {
      const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'HyperProx' } })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return (await r.text()).slice(0, 2_000_000)
    },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    busy: (id, label, guest) => { registerLongJob({ id, owner: 'templates', label, detached: false, guest }); return () => endLongJob(id) },
    busyGuests: () => busyJobs().map(j => j.guest?.vmid).filter((v): v is number => typeof v === 'number'),
  }
}

const NODE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/
const STORE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function buildTemplatesRoutes(over: Partial<{ deps: () => wiz.TplDeps; whoami: (req: any) => string; tk: () => tk.TkExec }> = {}): FastifyPluginAsync {
  const deps = over.deps ?? realDeps
  const whoami = over.whoami ?? (() => ownerOf(currentContext()))
  return async (fastify) => {
    const fail = (reply: FastifyReply, e: any, friendly = 'That did not work. The details are in the log.') => {
      if (e instanceof svc.TemplateRefusal) return sendRefusal(reply, e.status, e.code, e.message)
      if (e?.name === 'VaultLockedError') throw e
      return sendFailure(reply.request, reply, e, friendly, { adminDetail: true })
    }
    // Writes are a signed-in person's act, never an API token's.
    fastify.addHook('preHandler', async (req, reply) => {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.apiToken) return reply.status(403).send({ ok: false, success: false, code: 'token_forbidden', error: 'API tokens cannot change templates.' })
    })
    const bad = (reply: FastifyReply, error: string) => sendRefusal(reply, 400, 'bad_input', error)
    const nodeOf = (reply: FastifyReply, v: unknown) => { const n = String(v ?? ''); if (!NODE.test(n)) { bad(reply, 'Pick a node.'); return null } return n }
    const audit = (req: any, action: string, resource: string, details: Record<string, unknown>) => auditOrThrow(action, resource, { by: actorWords(actorOf(req)), ...details })

    // ── container templates ──
    fastify.get<{ Querystring: { node?: string; q?: string } }>('/ct', async (req, reply) => {
      try {
        const d = deps()
        const node = req.query.node ? nodeOf(reply, req.query.node) : String(((await d.pve.fetchStrict<any[]>('/nodes')) ?? []).find(n => n.status === 'online')?.node ?? '')
        if (!node) return
        const [tiles, have] = await Promise.all([svc.availableCt(d.pve, node), svc.listVolumes(d.pve, 'vztmpl')])
        const on = new Map<string, Array<{ storage: string; node: string; size: number }>>()
        for (const v of have.volumes) { const l = on.get(v.name) ?? []; l.push({ storage: v.storage, node: v.node, size: v.size }); on.set(v.name, l) }
        const shown = searchTiles(tiles, String(req.query.q ?? '')).map(t => ({ ...t, downloadedOn: on.get(t.template) ?? [], ...(t.section === 'turnkey' ? { fit: fitFor(t.template) } : {}) }))
        const cats = [...new Set(shown.map(t => t.category))].map(id => ({ id, label: CATEGORY_LABELS[id] ?? id, count: shown.filter(t => t.category === id).length }))
        return { success: true, data: { node, tiles: shown, categories: cats, targets: have.targets, downloaded: have.volumes } }
      } catch (e) { return fail(reply, e) }
    })

    fastify.post<{ Body: { node?: string; storage?: string; template?: string } }>('/ct/download', async (req, reply) => {
      const node = nodeOf(reply, req.body?.node); if (!node) return
      const storage = String(req.body?.storage ?? ''), template = String(req.body?.template ?? '')
      if (!STORE.test(storage) || !/^[A-Za-z0-9._+-]{1,160}$/.test(template)) return bad(reply, 'Pick a template and a storage.')
      try {
        const upid = await svc.downloadCt(deps().pve, node, storage, template)
        await audit(req, 'templates.download', `${storage}:vztmpl/${template}`, { node, kind: 'vztmpl' })
        return { success: true, data: { node, upid } }
      } catch (e) { return fail(reply, e, 'The download could not be started.') }
    })

    fastify.get<{ Params: { node: string; upid: string } }>('/tasks/:node/:upid', async (req, reply) => {
      const node = nodeOf(reply, req.params.node); if (!node) return
      try { return { success: true, data: await svc.taskView(deps().pve, node, req.params.upid) } } catch (e) { return fail(reply, e) }
    })

    // ── ISO images and URL downloads ──
    fastify.get('/iso', async (_req, reply) => {
      try { return { success: true, data: await svc.listVolumes(deps().pve, 'iso') } } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: { node?: string; url?: string } }>('/probe', async (req, reply) => {
      const node = nodeOf(reply, req.body?.node); if (!node) return
      const v = (await import('../lib/templates/model')).validateUrlDownload('iso', { url: req.body?.url, filename: 'probe.iso', noChecksum: true })
      if (!v.value && v.errors.some(e => /address|http|node itself|user name/.test(e))) return bad(reply, v.errors.filter(e => /address|http|node itself|user name/.test(e)).join(' '))
      try { return { success: true, data: await svc.probeUrl(deps().pve, node, String(req.body?.url)) } } catch (e) { return fail(reply, e, 'Proxmox could not look at that address.') }
    })
    fastify.post<{ Body: { node?: string; storage?: string; kind?: string; url?: string; filename?: string; checksum?: string; algorithm?: string; noChecksum?: boolean } }>('/download', async (req, reply) => {
      const node = nodeOf(reply, req.body?.node); if (!node) return
      const storage = String(req.body?.storage ?? ''), kind = req.body?.kind === 'vztmpl' ? 'vztmpl' : 'iso'
      if (!STORE.test(storage)) return bad(reply, 'Pick a storage.')
      try {
        const r = await svc.downloadUrl(deps().pve, node, storage, kind, req.body ?? {})
        await audit(req, 'templates.download', `${storage}:${kind}/${r.filename}`, { node, kind, url: String(req.body?.url).slice(0, 300), verified: Boolean(req.body?.checksum) })
        return { success: true, data: { node, upid: r.upid, filename: r.filename } }
      } catch (e) { return fail(reply, e, 'The download could not be started.') }
    })

    fastify.post<{ Body: { node?: string; volid?: string; kind?: string } }>('/volumes/delete', async (req, reply) => {
      const node = nodeOf(reply, req.body?.node); if (!node) return
      const kind = req.body?.kind === 'iso' ? 'iso' : 'vztmpl', volid = String(req.body?.volid ?? '')
      try {
        await svc.deleteVolume(deps().pve, node, volid, kind)
        await audit(req, 'templates.delete', volid, { node, kind })
        return { success: true, data: { volid } }
      } catch (e) { return fail(reply, e, 'It could not be deleted.') }
    })

    // ── VM templates ──
    fastify.get('/vm', async (_req, reply) => {
      try {
        const d = deps()
        const [templates, guests] = await Promise.all([svc.listVmTemplates(d.pve), svc.guestRows(d.pve, false)])
        const ha = await d.pve.fetchStrict<any[]>('/cluster/ha/resources').catch(() => [] as any[])
        const candidates = guests.filter(g => g.type === 'qemu' && g.template !== 1).map(g => ({ vmid: g.vmid, name: g.name ?? '', node: g.node, status: g.status ?? '', ha: ha.some(r => r.sid === `vm:${g.vmid}`) }))
        return { success: true, data: { templates, candidates } }
      } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: { vmid?: number } }>('/vm/convert', async (req, reply) => {
      const vmid = Number(req.body?.vmid)
      if (!Number.isInteger(vmid) || vmid < 100) return bad(reply, 'Pick a VM.')
      try {
        const node = await svc.convertToTemplate(deps().pve, vmid)
        await audit(req, 'templates.convert', `vm:${vmid}`, { node })
        return { success: true, data: { vmid, node } }
      } catch (e) { return fail(reply, e, 'It could not be made a template.') }
    })


    // ── catalogue sources ──
    fastify.get('/sources', async (_req, reply) => {
      try { return { success: true, data: { sources: await readSources() } } } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: unknown }>('/sources', async (req, reply) => {
      const v = validateSourcesChange(req.body)
      if (!v.value) return bad(reply, v.errors.join(' '))
      try {
        const sources = await saveSources(v.value, whoami(req) || 'unknown')
        await audit(req, 'templates.sources', 'catalogue-sources', { sources })
        return { success: true, data: { sources } }
      } catch (e) { return fail(reply, e, 'The sources could not be saved.') }
    })

    // ── container templates on disk, per storage (the Storage page's Templates & ISOs tab) ──
    fastify.get('/vztmpl', async (_req, reply) => {
      try { return { success: true, data: await svc.listVolumes(deps().pve, 'vztmpl') } } catch (e) { return fail(reply, e) }
    })

    // ── what the daily Catalogue sync found (lib/templates/catalogue-sync.ts) ──
    fastify.get('/news', async (_req, reply) => {
      try {
        const s = await loadSyncState()
        return { success: true, data: { notes: s.notes.slice(0, 10), lastRun: s.lastRun, lastOk: s.lastOk, lastError: s.lastError, errorKind: s.errorKind ?? null, waiting: !!s.waiting, node: s.node ?? null, shortlist: s.shortlist,
          removed: Object.values(s.snapshot ?? {}).filter(x => x.removedAt).map(x => ({ name: x.name, section: x.section, removedAt: x.removedAt })) } }
      } catch (e) { return fail(reply, e) }
    })

    // Check now: the same check the daily timer runs. Locked is an answer (waiting), not an error.
    fastify.post('/news/check', async (req, reply) => {
      try {
        await audit(req, 'templates.catalogue.check', 'catalogue-sync', {})
        const r = await checkCatalogueNow()
        return { success: true, data: { ok: r.ok, waiting: !!r.waiting, error: r.error ?? null } }
      } catch (e) { return fail(reply, e) }
    })

    // ── TurnKey appliances: the generic panel (containers tagged turnkey) ──
    const tkExec = () => (over.tk ?? (() => productionExecutor()))()
    const vmidOf = (reply: FastifyReply, v: unknown) => { const n = Number(v); if (!Number.isInteger(n) || n < 100 || n > 999_999_999) { bad(reply, 'Pick an appliance.'); return null } return n }
    const tkFail = (reply: FastifyReply, e: any) => {
      if (e instanceof tk.TurnkeyRefusal) return sendRefusal(reply, e.status, e.code, e.message)
      if (e?.name === 'GuestExcludedRefusal' || e?.name === 'ExclusionsUnknownRefusal') return sendRefusal(reply, e.status ?? 409, e.code ?? 'excluded', e.message)
      return fail(reply, e)
    }
    fastify.get('/turnkey', async (_req, reply) => {
      try { return { success: true, data: { appliances: await tk.appliances(tkExec()) } } } catch (e) { return tkFail(reply, e) }
    })
    fastify.get<{ Params: { vmid: string } }>('/turnkey/:vmid', async (req, reply) => {
      const vmid = vmidOf(reply, req.params.vmid); if (vmid === null) return
      try { return { success: true, data: await tk.reading(tkExec(), vmid) } } catch (e) { return tkFail(reply, e) }
    })
    fastify.post<{ Params: { vmid: string }; Body: { unit?: string } }>('/turnkey/:vmid/restart', async (req, reply) => {
      const vmid = vmidOf(reply, req.params.vmid); if (vmid === null) return
      const unit = String(req.body?.unit ?? '')
      if (!SERVICE_NAME.test(unit)) return bad(reply, 'Pick a service.')
      try {
        await audit(req, 'templates.turnkey.restart', `ct:${vmid}`, { unit })
        return { success: true, data: { detail: await tk.restartService(tkExec(), vmid, unit) } }
      } catch (e) { return tkFail(reply, e) }
    })
    fastify.post<{ Params: { vmid: string } }>('/turnkey/:vmid/security-updates', async (req, reply) => {
      const vmid = vmidOf(reply, req.params.vmid); if (vmid === null) return
      try {
        await audit(req, 'templates.turnkey.security-updates', `ct:${vmid}`, {})
        return { success: true, data: { detail: await tk.applySecurityUpdates(tkExec(), vmid) } }
      } catch (e) { return tkFail(reply, e) }
    })
    // ── the wizard ──
    // What the wizard offers for a source: nodes with the placement advisor's verdict, the proposed ID and address.
    fastify.get<{ Querystring: { kind?: string; node?: string; cores?: string; memoryMb?: string; diskGb?: string; storage?: string } }>('/create/options', async (req, reply) => {
      try {
        const d = deps()
        const { view } = await wizardView()
        const need = { cores: Number(req.query.cores) || 1, memoryMb: Number(req.query.memoryMb) || 512, diskGb: Number(req.query.diskGb) || 8, ...(req.query.storage ? { storage: String(req.query.storage) } : {}) }
        const verdicts = scoreNodes(view.nodes, view.storages, need)
        const recommendation = recommend(verdicts, view.nodes)
        const node = req.query.node && NODE.test(req.query.node) ? req.query.node : recommendation?.node ?? view.nodes.find(n => n.online)?.node ?? ''
        const full = await d.cluster()
        const proposal = node ? await proposeFor(node, full.view, full.live, full.naming) : null
        const jobs = await d.pve.fetchStrict<any[]>('/cluster/backup').catch(() => [] as any[])
        const ha = await d.pve.fetchStrict<any[]>('/cluster/ha/status/manager_status').then(() => true, () => false)
        return { success: true, data: {
          node, recommendation,
          nodes: view.nodes.map(n => ({ node: n.node, online: n.online, cores: n.cores, memTotalMb: n.memTotalMb, memUsedMb: n.memUsedMb, bridges: n.bridges, verdict: verdicts.find(v => v.node === n.node) ?? null,
            storages: view.storages.filter(s => s.node === n.node && s.active) })),
          proposal, naming: { saved: Boolean(full.naming), rule: full.rule },
          backupJobs: (jobs ?? []).filter(j => j.vmid && !j.all && !j.pool).map(j => ({ id: j.id, schedule: j.schedule ?? '', comment: j.comment ?? '', storage: j.storage ?? '' })),
          haAvailable: ha, vaultOpen: vaultWritable(), namingSource: detectFromView(full.view).verdict,
        } }
      } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: unknown }>('/create/plan', async (req, reply) => {
      const owner = whoami(req)
      if (!owner) return sendRefusal(reply, 401, 'unauthenticated', 'Sign in first.')
      try {
        const r = await wiz.plan(deps(), req.body, owner)
        if (!r.plan) return sendRefusal(reply, 422, 'plan_refused', 'The plan cannot be used as it is.', { problems: r.errors, warnings: r.warnings })
        return { success: true, data: { planId: r.plan.id, lines: r.plan.lines, warnings: r.plan.warnings, steps: r.plan.steps, vault: r.plan.vault, expiresAt: new Date(r.plan.expires).toISOString() } }
      } catch (e) { return fail(reply, e, 'The plan could not be checked.') }
    })
    fastify.post<{ Body: { planId?: string } }>('/create/apply', async (req, reply) => {
      const owner = whoami(req)
      if (!owner) return sendRefusal(reply, 401, 'unauthenticated', 'Sign in first.')
      const id = req.body?.planId
      if (typeof id !== 'string' || Object.keys(req.body ?? {}).some(k => k !== 'planId')) return bad(reply, 'Apply takes only planId.')
      try {
        const p = wiz.getPlan(id, owner)
        const { job } = await wiz.apply(deps(), id, owner)
        return { success: true, data: { jobId: job.jobId, steps: job.steps, title: p?.input.name } }
      } catch (e) { return fail(reply, e, 'It could not be started.') }
    })
    fastify.get<{ Params: { id: string } }>('/jobs/:id', async (req, reply) => {
      const j = wiz.getJob(req.params.id)
      if (!j || j.owner !== whoami(req)) return sendRefusal(reply, 404, 'not_found', 'No such job.')
      return { success: true, data: j }
    })

    // ── cloud images ──
    fastify.get('/cloud', async (_req, reply) => {
      try {
        const d = deps()
        const [imp, img, vms] = await Promise.all([svc.targets(d.pve, 'import'), svc.targets(d.pve, 'images'), svc.listVmTemplates(d.pve)])
        const { view } = await d.cluster()
        return { success: true, data: { images: CLOUD_IMAGES.map(({ id, name, family, version, defaultUser, initials, hue, url }) => ({ id, name, family, version, defaultUser, initials, hue, host: new URL(url).host })),
          importTargets: imp, diskTargets: img, nextVmid: view.nextId ?? null, templates: vms.filter(t => t.cloudInit).length,
          bridges: [...new Set(view.nodes.flatMap(n => n.bridges.map(b => b.iface)))] } }
      } catch (e) { return fail(reply, e) }
    })
    fastify.post<{ Body: unknown }>('/cloud/plan', async (req, reply) => {
      const owner = whoami(req)
      if (!owner) return sendRefusal(reply, 401, 'unauthenticated', 'Sign in first.')
      try {
        const r = await wiz.planCloud(deps(), req.body, owner)
        if (!r.plan) return sendRefusal(reply, 422, 'plan_refused', 'The plan cannot be used as it is.', { problems: r.errors })
        return { success: true, data: { planId: r.plan.id, lines: r.plan.lines, steps: r.plan.steps, vault: r.plan.vault, warnings: [] } }
      } catch (e) { return fail(reply, e, 'The plan could not be checked.') }
    })
    fastify.post<{ Body: { planId?: string } }>('/cloud/apply', async (req, reply) => {
      const owner = whoami(req)
      if (!owner) return sendRefusal(reply, 401, 'unauthenticated', 'Sign in first.')
      if (typeof req.body?.planId !== 'string' || Object.keys(req.body).some(k => k !== 'planId')) return bad(reply, 'Apply takes only planId.')
      try { const { job } = await wiz.applyCloud(deps(), req.body.planId, owner); return { success: true, data: { jobId: job.jobId, steps: job.steps } } } catch (e) { return fail(reply, e, 'It could not be started.') }
    })
  }
}

export const templatesRoutes = buildTemplatesRoutes()
