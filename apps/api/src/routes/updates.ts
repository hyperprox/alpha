// =============================================================================
//  HyperProx — Updates routes (/api/updates)
//
//  Admin only, reads included. The role matrix (lib/roles.ts) lets any viewer
//  GET, but the inventory lists every pending package and kernel pin on every
//  host, and the plan is a map of what will be taken down and in what order.
//  So the check is repeated here, per route, rather than relying on the gate.
//
//  The work itself is in lib/updates; this file translates HTTP to it. Every
//  write is audited by the runner.
//
//  Every route works for the cluster the request is about (lib/clusters/context.ts): home with no header, a
//  remote with X-HyperProx-Cluster. Each cluster has its own runner, policy and inventory cache
//  (lib/updates/service.ts), and its own view of the jobs, so a job planned for one cluster cannot be confirmed,
//  resumed or rolled back through another. On a remote, everything that changes something (starting a run,
//  confirming, resuming, rolling back, rebooting) also needs an in-page confirmation (lib/confirm.ts, valid
//  five minutes) — which an API token can never do.
//
//  The services, the daily check and the scheduler are built and started by
//  lib/services/bootstrap.ts (lib/updates/runtime.ts); these routes only use them.
// =============================================================================

import { sendFailure, sendRefusal } from '../lib/failure'
import { actorOf, auditBy, isAdmin } from '../lib/http/request-actor'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { hasRole } from '../lib/roles'
import { onLock } from '../lib/vault/state'
import { trackSocket } from '../lib/session-sockets'
import { requireConfirm } from '../lib/confirm'
import { editorView, editPolicy, checkOp, precheck, PolicyEditError } from '../lib/updates/policy-edit'
import { policyStatus, unmatchedSections, sectionKeyFor, type PolicyLoad } from '../lib/updates/policy'
import { type UpdatesExecutor } from '../lib/updates/executor'
import { annotatePlanSafety } from '../lib/updates/ceph-checks'
import { buildPlan } from '../lib/updates/planner'
import { UpdatesRunner, PolicyRequiredError, JobStateError, type RunnerTiming } from '../lib/updates/runner'
import { type NotifyEventInput } from '../lib/notify'
import { ActiveJobError, PrismaStore, jobView, type UpdatesStore } from '../lib/updates/store'
import { APPROVAL_ID, readGuestApps, type AppEnv } from '../lib/updates/apps'
import { UpdatesServices, type ClusterUpdates } from '../lib/updates/service'
import { UpdatesChecker, type CheckStateStore } from '../lib/updates/check'
import { currentClusterId } from '../lib/clusters/context'
import { listClusters } from '../lib/clusters/registry'
import { selfVmidOf } from '../lib/updates/inventory'
import { planHash, PLAN_HASH } from '../lib/updates/plan-hash'
import { AUTO_INSTALL_TIME, withAutoInstall, type AutoInstallStore } from '../lib/updates/auto-install'
import { buildSelectedPlan, parseTargetId, targetId, MAX_SELECTION, type GuardContext } from '../lib/updates/targets'
import { appOnlyGuests, yieldToCheck } from '../lib/updates/check-yield'
import { buildAppPlanView, listAppEntries, pickEntry } from '../lib/updates/app-update'
import { ReadJobs, ReadTimeoutError, excludedApps, overlayFresh, peekExcluded, withFreshApps, type FreshOpts } from '../lib/updates/fresh-apps'
import type { ReadProgress } from '../lib/updates/apps'
import { buildAllPlanView, buildCard, providerIdsOf, runnable, type CardEntry } from '../lib/updates/plugin-card'
import { PLUGINS } from '../plugins'
import { runPluginUpdateInfo, type ShownUpdate } from '../lib/plugin-host'
import { jobLog } from '../lib/log-once'
import { UpdatesRuntime, updatesRuntime } from '../lib/updates/runtime'
import { addSubscriber, broadcast, closeAllSubscribers, removeSubscriber, subscriberCount } from '../lib/updates/broadcast'
import { RebootSettingsError, type RebootStateStore } from '../lib/updates/reboots'

/**
 * What a test builds the routes from when it passes no runtime: a runtime is made from these and its read-only sources
 * installed, but nothing is started (no recovery, no scheduler, no daily check timer: lib/services/bootstrap.ts does
 * that, once, for the production runtime).
 */
export interface UpdatesRouteDeps {
  /** The runtime to answer with. Production: the one lib/services/bootstrap.ts built. */
  runtime?:    () => UpdatesRuntime
  store?:      UpdatesStore
  /** Home's executor. */
  exec?:       UpdatesExecutor
  /** A remote cluster's executor (tests); default the production one bound to that cluster. */
  remoteExec?: (clusterId: string) => UpdatesExecutor
  /** The policy file; its top level is home's, `clusters:` holds the remotes'. */
  loadPolicy?: () => PolicyLoad
  /** Where the Policy editor reads and writes (tests); default the policy file's path. */
  policyFile?: string
  /** Where the daily check keeps its result. Default data/updates-check.json. */
  checkState?: CheckStateStore
  /** Where the last inventory read is kept (tests). */
  inventorySnapshots?: import('../lib/updates/inventory-snapshot').InventorySnapshots | null
  /** The daily check's pauses between machines. */
  checkGapMs?: number
  /** Where the automatic-install switch is kept (tests). */
  autoInstall?: AutoInstallStore
  /** How HyperProx reaches a remote now (tests); default lib/pve-env.ts connectionKey. */
  connection?: (clusterId: string) => string
  hostname?:   string
  timing?:     Partial<RunnerTiming>
  /** App-update providers. Default: the bundled plug-ins' — but only with the production executor. */
  apps?:       AppEnv
  /** Exposes the home runner so tests can wait for a job to settle. */
  onRunner?:   (runner: UpdatesRunner) => void
  /** Minimum time between manual checks (default 15 min). */
  manualCheckGapMs?: number
  /** How long a page's read waits for the machines before it is told "still reading" (default 1.5 s). */
  readWaitMs?: number
  /** Exposes every cluster's service and the checker (tests). */
  onServices?: (services: UpdatesServices, checker: UpdatesChecker) => void
  /** The notification bus; default the installed one (a no-op until it is installed). */
  publish?:    (e: NotifyEventInput) => Promise<void>
  /** What the plug-ins say about home guests (lib/updates/guards.ts); default read live. Tests set it. */
  guards?:     () => Promise<GuardContext>
  /** Automatic reboot settings (tests); default data/updates-reboots.json. */
  rebootState?: RebootStateStore
  /** Whether HyperProx is unlocked, for the reboot timer (tests). */
  isUnlocked?: () => boolean
  /** The reboot window's clock (tests). */
  now?:        () => number
}

// Sockets on /ws/updates, each opened by an admin (lib/updates/broadcast.ts).
let lockHook = false

/** Registered under /ws/updates (nginx proxies upgrades only below /ws). */
export const updatesWsRoutes: FastifyPluginAsync = async (fastify) => {
  if (!lockHook) {
    lockHook = true
    // A lock ends every session; the sockets those sessions opened go with them.
    onLock(() => closeAllSubscribers())
  }
  fastify.get('/', { websocket: true }, (socket: any, req: FastifyRequest) => {
    const s = req.session
    if (!s || !hasRole(s.role, 'admin')) {
      socket.send(JSON.stringify({ type: 'error', payload: { error: 'Updates need the admin role' }, ts: Date.now() }))
      socket.close()
      return
    }
    addSubscriber(socket)
    socket.on('close', () => removeSubscriber(socket))
    // Sign-out or the session ending closes it too, not only a lock (lib/session-sockets.ts).
    trackSocket(s, socket, 'updates')
  })
}

/** For tests: how many admin sockets are listening. */
export function updatesSubscriberCount(): number { return subscriberCount() }

async function adminOnly(req: FastifyRequest, reply: FastifyReply) {
  const s = req.session
  if (!s) return sendRefusal(reply, 401, 'unauthenticated', 'Authentication required')
  if (!hasRole(s.role, 'admin')) {
    return sendRefusal(reply, 403, 'forbidden', 'Updates need the admin role', { required: 'admin', role: s.role })
  }
}

/**
 * On a remote cluster every change, and on any cluster a run of chosen targets and a node reboot, is confirmed on the
 * page (lib/confirm.ts): a single-use confirmation bound to this exact request, which an API token never has.
 * False when the reply was sent (the confirmation to show, or a refusal) and the handler must stop.
 */
const confirmed = (req: FastifyRequest, reply: FastifyReply, summary?: string) => requireConfirm(req, reply, summary)

/** A selection from a request body: target ids, or null when it is not a list of them. */
function selectionFrom(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_SELECTION) return null
  return raw.every(x => typeof x === 'string' && parseTargetId(x)) ? [...new Set(raw as string[])] : null
}

const APP_PROVIDER = /^[a-z0-9][a-z0-9-]{0,40}$/
const EMPTY_SELECTION = 'Pick at least one machine, or run Check now first.'
const CHECK_BUSY = 'The daily updates check is reading machines right now. Try again when it has finished (its card on this page shows it); it never takes longer than a few minutes per cluster.'

/** An API token acts as a session whose id starts with "token:" (lib/gate.ts tokenSession). */
const isTokenSession = (req: FastifyRequest) => String(req.session?.sid ?? '').startsWith('token:')

function sendError(reply: FastifyReply, e: any) {
  if (e instanceof ActiveJobError) return sendRefusal(reply, 409, 'job_active', e.message, { runningJobId: e.runningJobId })
  if (e instanceof PolicyRequiredError) return sendRefusal(reply, 400, 'policy_required', e.message)
  if (e instanceof RebootSettingsError) return sendRefusal(reply, 400, 'invalid_request', e.message)
  if (e instanceof JobStateError) return /^No (job|node)/.test(e.message) ? sendRefusal(reply, 404, 'not_found', e.message) : sendRefusal(reply, 409, 'job_state', e.message)
  return sendFailure(reply.request, reply, e, undefined, { status: 503 })
}

/** Approval ids from a query string; null when any is malformed. */
function approvalsFrom(raw: string | undefined): string[] | null {
  const list = (raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return list.length <= 200 && list.every(a => APPROVAL_ID.test(a)) ? list : null
}

/** A runtime for routes built without one (tests): made from the deps, its sources installed, nothing started. */
function runtimeFromDeps(deps: UpdatesRouteDeps, fastify: { prisma?: unknown; log: Parameters<typeof jobLog>[0] }): UpdatesRuntime {
  const rt = new UpdatesRuntime({
    store: deps.store ?? new PrismaStore(fastify.prisma as any), exec: deps.exec, remoteExec: deps.remoteExec,
    loadPolicy: deps.loadPolicy, checkState: deps.checkState, inventorySnapshots: deps.inventorySnapshots, checkGapMs: deps.checkGapMs, connection: deps.connection,
    hostname: deps.hostname, timing: deps.timing, apps: deps.apps, publish: deps.publish, emit: broadcast,
    guards: deps.guards, log: jobLog(fastify.log),
    autoInstall: deps.autoInstall, rebootState: deps.rebootState, isUnlocked: deps.isUnlocked, now: deps.now,
  })
  rt.installSources()
  return rt
}

export function buildUpdatesRoutes(deps: UpdatesRouteDeps = {}): FastifyPluginAsync {
  return async (fastify) => {
    const rt = deps.runtime ? deps.runtime() : runtimeFromDeps(deps, fastify as any)
    const { store, services, checker, appProviders, loadPolicy } = rt
    deps.onRunner?.(rt.runner)
    deps.onServices?.(services, checker)
    /** The service for the cluster this request is about. */
    const svc = () => services.get(currentClusterId())
    // Reading every machine takes a minute or more. No request waits that long: it waits a moment, then is told 202
    // "still reading" (the work goes on in the background), and the page asks again with `join=1` until it is done.
    // Answering from the last read is immediate, so a page is quick even in the middle of a check.
    const readWait = deps.readWaitMs ?? 1500
    const STILL_READING = Symbol('reading')
    const inventoryWithin = async (s: ClusterUpdates, refresh: boolean, join: boolean, discover = false): Promise<Awaited<ReturnType<ClusterUpdates['inventory']>> | typeof STILL_READING> => {
      const p = s.inventory(refresh, discover, join)
      p.catch(() => undefined)
      let timer: ReturnType<typeof setTimeout> | undefined
      const r = await Promise.race([p, new Promise<typeof STILL_READING>(res => { timer = setTimeout(() => res(STILL_READING), readWait) })])
      if (timer) clearTimeout(timer)
      return r
    }
    const joined = (q: { join?: string }) => q.join === '1' || q.join === 'true'
    const stillReading = (reply: FastifyReply, progress?: ReadProgress | null) => reply.status(202).send({ reading: true, message: 'HyperProx is still reading the machines. This page asks again by itself.', ...(progress ? { progress } : {}) })
    // Reading a few guests' apps again ("Check now", the plan of an update) carries on in the background, whatever the
    // request does: the request answers within a moment, 202 with how far it is, and the page asks again with join=1.
    const freshReads = new ReadJobs<Awaited<ReturnType<ClusterUpdates['inventory']>>>()
    const freshInventory = async (key: string, refresh: boolean, join: boolean, base: Awaited<ReturnType<ClusterUpdates['inventory']>>, start: (progress: (p: ReadProgress) => void) => Promise<Awaited<ReturnType<ClusterUpdates['inventory']>>>) => {
      if (refresh) freshReads.start(key, start)
      if (!refresh && !join) return { inv: overlayFresh(base) }
      const r = await freshReads.wait(key, readWait)
      if (!r) return { inv: overlayFresh(base) }
      if (r.state === 'running') return { reading: r.progress ?? null }
      if (r.state === 'failed') throw r.error
      return { inv: r.value }
    }
    const guardsFor = (s: ClusterUpdates): Promise<GuardContext> => rt.guardsFor(s)
    // Plans and read-only pages use the plug-ins' answers from the last minute; only starting a run reads them live.
    const guardsRead = (s: ClusterUpdates): Promise<GuardContext> => rt.guardsForRead(s)
    const treeFor = (s: ClusterUpdates, inv: Parameters<UpdatesRuntime['treeFor']>[1], guards?: GuardContext) => rt.treeFor(s, inv, guards)

    fastify.addHook('preHandler', adminOnly)

    // --- The Policy editor: admin only, home only, every change confirmed on the page and audited. Never an API token. ---
    const editorRefusal = (reply: FastifyReply, e: unknown) => {
      if (!(e instanceof PolicyEditError)) return sendError(reply, e)
      if (e.code === 'stale') return sendRefusal(reply, 409, 'policy_changed', e.message)
      if (e.code === 'typed') return sendRefusal(reply, 400, 'typed_required', e.message)
      if (e.code === 'unreadable') return sendRefusal(reply, 409, 'policy_unreadable', e.message)
      return sendRefusal(reply, 400, 'invalid_request', e.message)
    }
    fastify.get('/policy/editor', async (req, reply) => {
      if (isTokenSession(req)) return sendRefusal(reply, 403, 'token_refused', 'An API token cannot open the policy editor. Sign in to edit the policy.')
      if (svc().remote) return sendRefusal(reply, 400, 'not_available', "A remote cluster's policy is edited in config/updates.yaml.")
      try { return editorView(deps.policyFile) } catch (e) { return editorRefusal(reply, e) }
    })
    fastify.put<{ Body: { op?: unknown; etag?: unknown; typed?: unknown } }>('/policy/editor', async (req, reply) => {
      const s = svc()
      if (isTokenSession(req)) return sendRefusal(reply, 403, 'token_refused', 'An API token cannot change the updates policy. Sign in to edit it.')
      if (s.remote) return sendRefusal(reply, 400, 'not_available', "A remote cluster's policy is edited in config/updates.yaml.")
      const { etag, typed } = req.body ?? {}
      if (typeof etag !== 'string' || !etag) return sendRefusal(reply, 400, 'invalid_request', 'etag is what the editor was showing')
      if (typed !== undefined && typeof typed !== 'string') return sendRefusal(reply, 400, 'invalid_request', 'typed is text')
      let op
      try {
        op = checkOp(req.body?.op)
        // Stale file and the typed confirmation are checked before the in-page confirmation is spent.
        precheck({ op, etag, typed, file: deps.policyFile })
      } catch (e) { return editorRefusal(reply, e) }
      if (!(await confirmed(req, reply))) return reply
      try {
        const r = await editPolicy({
          op, etag, typed, file: deps.policyFile, by: req.session?.email ?? 'an admin',
          audit: async i => { await s.store.audit('updates.policy.edit', s.ref.id, { ...i, ...auditBy(actorOf(req)) }) },
        })
        return r.view
      } catch (e) { return editorRefusal(reply, e) }
    })

    fastify.get('/policy', async () => {
      const s = svc()
      const auto = !s.remote && rt.autoInstall.load().enabled
      const status = policyStatus(s.remote ? s.loadPolicy() : withAutoInstall(s.loadPolicy(), rt.autoInstall.load()), new Date(), auto ? rt.reboots.settings(s.ref.id).timezone : undefined)
      const check = loadPolicy().policy.check
      const st = checker.status()
      const out = { ...status, cluster: { ...s.ref }, check: { enabled: check.enabled, cron: check.cron, nextRun: st.nextRun, reminderDays: check.reminderDays } }
      const file = loadPolicy()
      if (!s.remote) {
        const loose = unmatchedSections(file.policy, listClusters())
        if (loose.length) out.notes = [...(out.notes ?? []), `The policy names cluster section${loose.length > 1 ? 's' : ''} no cluster matches: ${loose.map(k => `clusters.${k}`).join(', ')}`]
      }
      // Which section applies to each cluster, so a name-keyed section attaching to the wrong server shows.
      return { ...out, sections: listClusters().map(c => ({ cluster: { id: c.id, name: c.name, kind: c.kind }, section: sectionKeyFor(file.loaded ? file.policy : null, c) })) }
    })

    // Read-only, refresh included: it re-reads what nodes and guests already know and never runs `apt update`.
    fastify.get<{ Querystring: { refresh?: string; join?: string } }>('/inventory', async (req, reply) => {
      try {
        const inv = await inventoryWithin(svc(), req.query.refresh === '1' || req.query.refresh === 'true', joined(req.query))
        return inv === STILL_READING ? stillReading(reply) : inv
      }
      catch (e) { return sendError(reply, e) }
    })

    // `approve` (comma separated approval ids) previews the plan a run with those approvals would get.
    fastify.get<{ Querystring: { scope?: string; approve?: string; join?: string } }>('/plan', async (req, reply) => {
      const approvals = approvalsFrom(req.query.approve)
      if (!approvals) return sendRefusal(reply, 400, 'invalid_request', 'approve must be a comma-separated list of approval ids from the inventory')
      try {
        const s = svc()
        const load = s.loadPolicy()
        const read = await inventoryWithin(s, false, joined(req.query))
        if (read === STILL_READING) return stillReading(reply)
        const inv = read
        const built = buildPlan(inv, load.policy, {
          approvals, appProviders: s.remote ? undefined : appProviders,
          scope: req.query.scope === 'guests' ? 'guests' : 'all',
          selfVmid: s.remote ? null : selfVmidOf(inv, load.policy, rt.hostname),
          remote: s.remote || undefined,
          policyNote: load.loaded ? undefined : `${load.error ?? 'No policy file'} — this plan uses the built-in safe defaults.`,
        })
        const plan = { ...built, cluster: { ...s.ref } }
        // Read-only: what each Ceph restart and node reboot would do, checked again when it runs. A remote plan
        // has no Ceph phase and never reboots on its own, so there is nothing to annotate.
        if (s.remote || !plan.steps.some(x => x.action === 'ceph' || x.action === 'node-reboot' || x.action === 'self')) return plan
        try { return await annotatePlanSafety(s.exec, plan, await s.exec.cephPresent()) }
        catch (e: any) { return { ...plan, warnings: [...plan.warnings, `Ceph safety not checked: ${e?.message ?? e}`] } }
      } catch (e) { return sendError(reply, e) }
    })

    // Everything that can be updated, as a tree, each row with its own count, preview and whether it can be chosen.
    // Read-only, like the inventory it is built from.
    fastify.get<{ Querystring: { refresh?: string; discover?: string; join?: string } }>('/targets', async (req, reply) => {
      // Looking in every guest runs commands in each of them: an admin's act, on its own route (below).
      if (req.query.discover !== undefined) return sendRefusal(reply, 400, 'invalid_request', 'Looking for compose projects in every guest is POST /api/updates/targets/discover (admin).')
      try {
        const s = svc()
        const read = await inventoryWithin(s, req.query.refresh === '1' || req.query.refresh === 'true', joined(req.query))
        if (read === STILL_READING) return stillReading(reply)
        const inv = read
        return { refreshedAt: inv.refreshedAt, cluster: { ...s.ref }, targets: treeFor(s, inv, await guardsRead(s)).targets }
      } catch (e) { return sendError(reply, e) }
    })

    // The tree again, after looking for compose projects in every guest (`docker compose ls` and registry reads in
    // each), not only where the policy turns docker on. Admin (lib/roles.ts: a POST is admin unless listed): it runs
    // commands inside every guest, which a viewer's read must never cause.
    fastify.post<{ Querystring: { join?: string } }>('/targets/discover', async (req, reply) => {
      if (!isAdmin(req)) return sendRefusal(reply, 403, 'forbidden', 'Looking inside every guest is for admins.')
      try {
        const s = svc()
        const read = await inventoryWithin(s, false, joined(req.query), !joined(req.query))
        if (read === STILL_READING) return stillReading(reply)
        const inv = read
        return { refreshedAt: inv.refreshedAt, cluster: { ...s.ref }, targets: treeFor(s, inv, await guardsRead(s)).targets }
      } catch (e) { return sendError(reply, e) }
    })

    // The ordered plan for a selection, from the inventory as last read: what would run, in what order, and what
    // would be refused and why. Read-only (a POST only because a selection can be long).
    fastify.post<{ Body: { select?: unknown; approve?: unknown }; Querystring: { join?: string } }>('/preview', async (req, reply) => {
      const select = selectionFrom(req.body?.select)
      if (Array.isArray(req.body?.select) && req.body.select.length === 0) return sendRefusal(reply, 400, 'invalid_request', EMPTY_SELECTION)
      if (!select) return sendRefusal(reply, 400, 'invalid_request', `select must be a list of 1 to ${MAX_SELECTION} target ids from /targets`)
      const approve = req.body?.approve ?? []
      if (!Array.isArray(approve) || approve.length > 200 || !approve.every(a => typeof a === 'string' && APPROVAL_ID.test(a))) {
        return sendRefusal(reply, 400, 'invalid_request', 'approve must be a list of approval ids from the inventory')
      }
      try {
        const s = svc()
        const read = await inventoryWithin(s, false, joined(req.query))
        if (read === STILL_READING) return stillReading(reply)
        const inv = read
        const { load, selfVmid, guards } = treeFor(s, inv, await guardsRead(s))
        const plan = buildSelectedPlan(inv, load.policy, {
          ...guards, selection: select, approvals: approve as string[], selfVmid, remote: s.remote || undefined,
          policyNote: load.loaded ? undefined : `${load.error ?? 'No policy file'} — runs are refused until the policy file loads.`,
        })
        const out = { ...plan, cluster: { ...s.ref } }
        // `planHash`: what Update now binds its one confirmation to (lib/updates/plan-hash.ts).
        if (s.remote || !plan.steps.some(x => x.action === 'ceph' || x.action === 'node-reboot' || x.action === 'self')) return { ...out, planHash: planHash(out) }
        try { const a = await annotatePlanSafety(s.exec, out, await s.exec.cephPresent()); return { ...a, planHash: planHash(a) } }
        catch (e: any) { return { ...out, warnings: [...out.warnings, `Ceph safety not checked: ${e?.message ?? e}`], planHash: planHash(out) } }
      } catch (e) { return sendError(reply, e) }
    })

    // --- One app: "Update <app> to <version>" ----------------------------------------------------------------
    // The apps the inventory found (optionally one guest's, or one provider's), each with the target id that selects it.
    // Read-only. `refresh=1` reads the guests again first.
    fastify.get<{ Querystring: { vmid?: string; provider?: string; refresh?: string; join?: string } }>('/apps', async (req, reply) => {
      const q = req.query
      if (q.vmid !== undefined && !/^\d{1,9}$/.test(q.vmid)) return sendRefusal(reply, 400, 'invalid_request', 'vmid is a guest id')
      if (q.provider !== undefined && !APP_PROVIDER.test(q.provider)) return sendRefusal(reply, 400, 'invalid_request', 'provider is an app id such as ollama')
      try {
        const s = svc()
        if (s.remote) return sendRefusal(reply, 400, 'not_available', 'Apps are updated on the home cluster only.')
        const read = await inventoryWithin(s, q.refresh === '1' || q.refresh === 'true', joined(q))
        if (read === STILL_READING) return stillReading(reply)
        const inv = read
        return { refreshedAt: inv.refreshedAt, cluster: { ...s.ref }, apps: listAppEntries(inv, { vmid: q.vmid === undefined ? undefined : Number(q.vmid), provider: q.provider }) }
      } catch (e) { return sendError(reply, e) }
    })

    // What "Update this app" would do, read-only: the planner's plan for that one app (and any config changes named in
    // `fix`), in words, with the selection and approvals to send to POST /jobs. Nothing is started here.
    fastify.get<{ Querystring: { vmid?: string; provider?: string; key?: string; fix?: string; refresh?: string; join?: string } }>('/apps/plan', async (req, reply) => {
      const q = req.query
      if (!/^\d{1,9}$/.test(q.vmid ?? '') || !APP_PROVIDER.test(q.provider ?? '')) return sendRefusal(reply, 400, 'invalid_request', 'vmid and provider are needed')
      if (q.key !== undefined && !/^[a-f0-9]{6,64}$/.test(q.key)) return sendRefusal(reply, 400, 'invalid_request', 'key is an app key from /apps')
      const fixes = approvalsFrom(q.fix)
      if (!fixes || !fixes.every(f => f.startsWith('fix:'))) return sendRefusal(reply, 400, 'invalid_request', 'fix is a comma-separated list of config-change ids from /apps')
      try {
        const s = svc()
        if (s.remote) return sendRefusal(reply, 400, 'not_available', 'Apps are updated on the home cluster only.')
        // Only this guest's apps are read again, not every guest (see lib/updates/fresh-apps.ts), in the background.
        const read = await inventoryWithin(s, false, joined(q))
        if (read === STILL_READING) return stillReading(reply)
        const fr = await freshInventory(`app:${q.vmid}`, (q.refresh === '1' || q.refresh === 'true') && !!rt.apps, joined(q), read,
          progress => withFreshApps(read, rt.apps!, s.exec, s.loadPolicy().policy, [Number(q.vmid)], { force: true, onProgress: progress }))
        if ('reading' in fr) return stillReading(reply, fr.reading)
        const inv = fr.inv
        const { entry, why } = pickEntry(listAppEntries(inv, { vmid: Number(q.vmid), provider: q.provider, key: q.key }))
        if (!entry) return sendRefusal(reply, 404, 'not_found', why ?? 'No such app')
        // Only config changes this app really offers.
        const offered = new Set(entry.app.issues.flatMap(i => (i.fix ? [i.fix.id] : [])))
        const fixIds = fixes.filter(f => offered.has(f))
        const select = [entry.targetId, ...fixIds.map(f => targetId.fix(entry.vmid, f))]
        const approve = [...(entry.app.approvalId ? [entry.app.approvalId] : []), ...fixIds]
        const { load, selfVmid, guards } = treeFor(s, inv, await guardsRead(s))
        const plan = buildSelectedPlan(inv, load.policy, {
          ...guards, selection: select, approvals: approve, selfVmid,
          policyNote: load.loaded ? undefined : `${load.error ?? 'No policy file'} — runs are refused until the policy file loads.`,
        })
        return { ...buildAppPlanView(entry, { ...plan, planHash: planHash(plan) }, approve, select), cluster: { ...s.ref } }
      } catch (e) { return e instanceof ReadTimeoutError ? sendRefusal(reply, 504, 'read_timeout', e.message) : sendError(reply, e) }
    })


    // "Roll back to <old version>": put one app back on the version HyperProx kept after its last update (the old compose file
    // and the old image), then prove it healthy. Admin, confirmed on the page (never an API token), audited before it runs.
    fastify.post<{ Body: { vmid?: unknown; provider?: unknown; key?: unknown } }>('/apps/rollback', async (req, reply) => {
      const b = req.body ?? {}
      if (typeof b.vmid !== 'number' || !Number.isInteger(b.vmid) || b.vmid < 100 || b.vmid > 999_999_999 || typeof b.provider !== 'string' || !APP_PROVIDER.test(b.provider) || typeof b.key !== 'string' || !/^[a-f0-9]{6,64}$/.test(b.key)) {
        return sendRefusal(reply, 400, 'invalid_request', 'vmid, provider and key of the app are needed')
      }
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'Apps are rolled back on the home cluster only.')
      if (isTokenSession(req)) return sendRefusal(reply, 403, 'token_refused', 'An API token cannot roll an app back. Sign in to do this.')
      if (!(await confirmed(req, reply, `Put ${b.provider.slice(0, 40)} in guest ${b.vmid} back on the version it had before HyperProx's last update? The service is recreated on the old image and checked.`))) return reply
      try {
        const r = await s.runner.restoreApp(b.vmid, b.provider, b.key, req.session?.email)
        if (!r.ok) return sendRefusal(reply, 409, 'rollback_failed', r.message, { output: r.output })
        return { ok: true, message: r.message, version: r.version ?? null }
      } catch (e) { return sendError(reply, e) }
    })

    // The Updates card of one plug-in: each program it can update (read from the guests, as the Updates page does) and
    // each it only shows, with versions, notes and the time the guests were read. `plan=1` adds the plan for "Update all in
    // this plug-in". Read-only; starting is POST /jobs with the plan's selection, approvals and hash.
    fastify.get<{ Querystring: { plugin?: string; plan?: string; refresh?: string; join?: string; only?: string } }>('/plugin-apps', async (req, reply) => {
      const q = req.query
      const regs = rt.apps?.providers ?? []
      const plugin = PLUGINS.find(p => p.manifest.id === q.plugin)
      const ids = providerIdsOf(regs, q.plugin ?? '')
      if (!plugin && !ids.length) return sendRefusal(reply, 404, 'not_found', 'No such plug-in')
      try {
        const s = svc()
        if (s.remote) return sendRefusal(reply, 400, 'not_available', 'Apps are updated on the home cluster only.')
        let shown: ShownUpdate[] = []
        if (plugin?.updateInfo) shown = await runPluginUpdateInfo(plugin).catch(() => [])
        if (!ids.length && !shown.length) return { cluster: { ...s.ref }, card: null }
        // The kept inventory, with only this plug-in's guests read again (a full read of every guest takes minutes). The
        // read runs in the background and answers 202 with progress; `only` retries just those apps (`provider:key`).
        const read = await inventoryWithin(s, false, joined(q))
        if (read === STILL_READING) return stillReading(reply)
        const only = (q.only ?? '').split(',').filter(Boolean)
        if (only.length > 20 || !only.every(o => /^[a-z0-9-]{1,41}:[a-f0-9]{6,64}$/.test(o))) return sendRefusal(reply, 400, 'invalid_request', 'only is a comma-separated list of provider:key from /apps')
        const mine = [...new Set(listAppEntries(read, {}).filter(e => ids.includes(e.app.provider) && (!only.length || only.includes(`${e.app.provider}:${e.app.key}`))).map(e => e.vmid))]
        // "Check now" and a retry read again; a plan reuses what was read in the last few minutes.
        const force = q.plan !== '1' || only.length > 0
        const fr = await freshInventory(`plugin:${q.plugin}${only.length ? `:${only.join(',')}` : ''}`, (q.refresh === '1' || q.refresh === 'true') && !!rt.apps, joined(q), read,
          progress => withFreshApps(read, rt.apps!, s.exec, s.loadPolicy().policy, mine, { force, only: only.length ? only : undefined, onProgress: progress }))
        if ('reading' in fr) return stillReading(reply, fr.reading)
        const inv = fr.inv
        const { load, selfVmid, guards } = treeFor(s, inv, await guardsRead(s))
        const entries: CardEntry[] = ids.flatMap(id => listAppEntries(inv, { provider: id }))
        // A guest the policy excludes is never planned, and a plan does not touch it. The card shows its programs (read-only,
        // so it can show the version and why there is no button) from a kept read that is renewed in the background.
        if (rt.apps && ids.length) {
          const env: AppEnv = { ...rt.apps, providers: regs.filter(r => r.pluginId === q.plugin) }
          for (const g of inv.guests) {
            if (g.unmanagedReason !== 'excluded' || !g.running) continue
            const apps = q.plan === '1' ? peekExcluded(`${q.plugin}:${g.vmid}`) : await excludedApps(`${q.plugin}:${g.vmid}`, async () => (await readGuestApps(env, s.exec, load.policy, { vmid: g.vmid, type: g.type, node: g.node, name: g.name }, g.snapshotCapable)).apps)
            if (apps.length) entries.push(...listAppEntries({ guests: [{ ...g, apps }] }).map(e => ({ ...e, excluded: true })))
          }
        }
        const card = buildCard(q.plugin!, entries, shown, inv.refreshedAt)
        if (q.plan !== '1') return { cluster: { ...s.ref }, card }
        const run = runnable(entries)
        const select = run.map(e => e.targetId)
        const approve = run.flatMap(e => (e.app.approvalId ? [e.app.approvalId] : []))
        const plan = !select.length ? ({ steps: [], refused: [], warnings: [] } as any) : buildSelectedPlan(inv, load.policy, { ...guards, selection: select, approvals: approve, selfVmid,
          policyNote: load.loaded ? undefined : `${load.error ?? 'No policy file'} — runs are refused until the policy file loads.` })
        return { cluster: { ...s.ref }, card, all: buildAllPlanView(q.plugin!, entries, { ...plan, planHash: planHash(plan) }, select, approve) }
      } catch (e) { return e instanceof ReadTimeoutError ? sendRefusal(reply, 504, 'read_timeout', e.message) : sendError(reply, e) }
    })

    fastify.post<{ Body: { mode?: string; scope?: string; approve?: unknown; select?: unknown; autoReboot?: unknown; planHash?: unknown } }>('/jobs', async (req, reply) => {
      const mode = req.body?.mode
      if (mode !== 'run' && mode !== 'dry-run') return sendRefusal(reply, 400, 'invalid_request', "mode must be 'run' or 'dry-run'")
      const scope = req.body?.scope ?? 'all'
      if (scope !== 'all' && scope !== 'guests') return sendRefusal(reply, 400, 'invalid_request', "scope must be 'all' or 'guests'")
      const approve = req.body?.approve ?? []
      if (!Array.isArray(approve) || approve.length > 200 || !approve.every(a => typeof a === 'string' && APPROVAL_ID.test(a))) {
        return sendRefusal(reply, 400, 'invalid_request', 'approve must be a list of approval ids from the inventory')
      }
      const select = req.body?.select === undefined ? undefined : selectionFrom(req.body.select)
      if (Array.isArray(req.body?.select) && req.body.select.length === 0) return sendRefusal(reply, 400, 'invalid_request', EMPTY_SELECTION)
      if (select === null) return sendRefusal(reply, 400, 'invalid_request', `select must be a list of 1 to ${MAX_SELECTION} target ids from /targets`)
      // "Reboot automatically in the next window": a run only, home only, and confirmed with the run it rides on.
      const autoReboot = req.body?.autoReboot
      if (autoReboot !== undefined && typeof autoReboot !== 'boolean') return sendRefusal(reply, 400, 'invalid_request', 'autoReboot is true or false')
      const hash = req.body?.planHash
      if (hash !== undefined && (typeof hash !== 'string' || !PLAN_HASH.test(hash) || mode !== 'run' || !select)) return sendRefusal(reply, 400, 'invalid_request', 'planHash is the hash /preview returned, for a run of chosen machines')
      const s = svc()
      // Pressing Update twice (or from two tabs) joins the job already running instead of queueing or refusing a second one.
      if (mode === 'run') {
        const active = await s.store.activeJob().catch(() => null)
        const same = (x: readonly string[] | undefined) => JSON.stringify([...(x ?? [])].sort())
        // The same ask (same chosen machines) joins; a different one is still refused, so nobody believes it was queued.
        const preparing = !active?.plan?.steps?.length   // a double-click lands before the first job has its plan
        if (active && (preparing || same(select) === same((active.plan as { selection?: string[] } | null)?.selection))) return reply.status(200).send({ job: jobView(active, await s.store.getSteps(active.id)), joined: true })
      }
      if (autoReboot && (mode !== 'run' || s.remote)) return sendRefusal(reply, 400, 'invalid_request', s.remote ? 'HyperProx does not reboot the nodes of a remote cluster on its own.' : 'Only a real run can ask for a reboot in the next window.')
      if (mode === 'run' && (s.remote || select || autoReboot) && !(await confirmed(req, reply))) return reply
      if (select) {
        // Refused before anything starts when nothing chosen could run (a held kernel package, unknown holds...).
        try {
          const inv = await s.inventory(false)
          const { load, selfVmid, guards } = treeFor(s, inv, await guardsFor(s))
          const pv = buildSelectedPlan(inv, load.policy, { ...guards, selection: select, approvals: approve as string[], selfVmid, remote: s.remote || undefined })
          if (!pv.steps.length) return sendRefusal(reply, 400, 'nothing_to_update', 'Nothing chosen can be updated', { refused: pv.refused ?? [] })
        } catch (e) { return sendError(reply, e) }
      }
      if (!(await yieldCheck(reply, appOnlyGuests(select)))) return reply
      try {
        // "Reboot automatically in the next window" is queued only once the run actually starts running (confirmed, or its
        // plan matched the one confirmed): a plan that is cancelled or expires never leaves a reboot waiting.
        const onRunning = autoReboot ? async (jobId: string) => {
          // Audited before it is saved: whatever this run leaves needing a reboot goes in the next window, once.
          await s.store.audit('updates.reboots.queued', jobId, { ...auditBy(actorOf(req)), ...(select ? { select } : {}) })
          // Only this run's own targets: a chosen run's nodes and guests (Ceph moves every node), or everything.
          const picked = select ? select.map(parseTargetId).filter((t): t is NonNullable<typeof t> => !!t) : null
          const only = picked && !picked.some(t => t.kind === 'ceph')
            ? { nodes: [...new Set(picked.flatMap(t => ('node' in t ? [t.node] : [])))], guests: [...new Set(picked.flatMap(t => ('vmid' in t ? [t.vmid] : [])))] }
            : null
          rt.reboots.queueNext(s.ref.id, req.session?.email ?? 'an admin', jobId, only)
        } : undefined
        const job = await s.runner.start(mode, 'manual', req.session?.email, scope, approve as string[], select, { planHash: hash as string | undefined, onRunning })
        return reply.status(201).send({ job: jobView(job, await s.store.getSteps(job.id)) })
      } catch (e) { return sendError(reply, e) }
    })

    fastify.get<{ Querystring: { limit?: string } }>('/jobs', async (req) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100)
      return { jobs: (await svc().store.listJobs(limit)).map(j => jobView(j)) }
    })

    fastify.get<{ Params: { id: string } }>('/jobs/:id', async (req, reply) => {
      const s = svc()
      const job = await s.store.getJob(req.params.id)
      if (!job) return sendRefusal(reply, 404, 'not_found', `No job ${req.params.id}`)
      return { job: jobView(job, await s.store.getSteps(job.id)) }
    })

    for (const op of ['confirm', 'resume', 'cancel'] as const) {
      fastify.post<{ Params: { id: string } }>(`/jobs/:id/${op}`, async (req, reply) => {
        const s = svc()
        if (op !== 'cancel') {
          // A run of chosen targets is confirmed and resumed on the page, like its start; so is any run on a remote cluster.
          const chosen = s.remote ? true : Array.isArray((await s.store.getJob(req.params.id).catch(() => null))?.plan?.items)
          if (chosen && !(await confirmed(req, reply))) return reply
        }
        if (op !== 'cancel' && !(await yieldCheck(reply))) return reply
        try {
          const job = await s.runner[op](req.params.id, req.session?.email)
          return { job: jobView(job, await s.store.getSteps(job.id)) }
        } catch (e) { return sendError(reply, e) }
      })
    }

    // Roll a guest back to the snapshot this job took, after one of its app steps failed. Paused jobs only.
    fastify.post<{ Params: { id: string }; Body: { target?: unknown } }>('/jobs/:id/rollback', async (req, reply) => {
      const target = req.body?.target
      if (typeof target !== 'string' || !/^\d{1,9}$/.test(target)) return sendRefusal(reply, 400, 'invalid_request', 'target must be a guest id')
      const s = svc()
      if (checker.running) return sendRefusal(reply, 409, 'check_busy', CHECK_BUSY)
      if (!(await s.store.getJob(req.params.id).catch(() => null))) return sendRefusal(reply, 404, 'not_found', `No job ${req.params.id}`)
      // Always confirmed on the page (never an API token): it restores a guest from a snapshot and drops what changed since.
      if (!(await confirmed(req, reply))) return reply
      try {
        const job = await s.runner.rollbackGuest(req.params.id, target, req.session?.email)
        return reply.status(202).send({ job: jobView(job, await s.store.getSteps(job.id)) })
      } catch (e) { return sendError(reply, e) }
    })

    // What a reboot would take down (a remote one-node server's guests), for the confirmation. Read-only.
    fastify.get<{ Params: { node: string } }>('/nodes/:node/reboot-preview', async (req, reply) => {
      try { return await svc().runner.rebootPreview(req.params.node) }
      catch (e) { return sendError(reply, e) }
    })

    fastify.post<{ Params: { node: string } }>('/nodes/:node/reboot', async (req, reply) => {
      const s = svc()
      // A reboot is always confirmed on the page: it takes the node and, for a moment, its guests down.
      const standalone = s.remote ? `Reboot ${req.params.node.slice(0, 60)}? Guests that are not in HA stop with it and start again when it is back, usually in about 5 minutes.` : undefined
      if (!(await confirmed(req, reply, standalone))) return reply
      if (checker.running) return sendRefusal(reply, 409, 'check_busy', CHECK_BUSY)
      try {
        const job = await s.runner.rebootNode(req.params.node, req.session?.email)
        return reply.status(202).send({ job: jobView(job, await s.store.getSteps(job.id)) })
      } catch (e) { return sendError(reply, e) }
    })

    // --- Automatic reboots ------------------------------------------------------------------------
    // The card: settings, the window, what waits for it, a run in progress and the last ten. Read-only.
    fastify.get('/reboots', async (_req, reply) => {
      try { return await rt.reboots.status(svc().ref.id) }
      catch (e) { return sendError(reply, e) }
    })

    // Change the settings: admin, confirmed on the page (never an API token), audited with before and after.
    fastify.put<{ Body: unknown }>('/reboots/settings', async (req, reply) => {
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'HyperProx does not reboot the nodes of a remote cluster on its own.')
      if (!(await confirmed(req, reply))) return reply
      try {
        const before = rt.reboots.settings(s.ref.id)
        const after = rt.reboots.checkSettings(s.ref.id, req.body)
        await s.store.audit('updates.reboots.settings', s.ref.id, { before, after, ...auditBy(actorOf(req)) })
        rt.reboots.saveSettings(s.ref.id, after)
        return { settings: after }
      } catch (e) { return sendError(reply, e) }
    })

    // "Install updates automatically": the home cluster's scheduled run, every morning, off by default. Admin, confirmed on
    // the page (never an API token), audited with before and after.
    fastify.get('/auto-install', async (_req, reply) => {
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'HyperProx does not install updates on its own on a remote cluster.')
      const st = rt.autoInstall.load()
      const eff = withAutoInstall(loadPolicy(), st).policy.schedule
      return { enabled: st.enabled, time: AUTO_INSTALL_TIME, scheduleOn: eff.enabled, cron: eff.cron }
    })
    fastify.put<{ Body: { enabled?: unknown } }>('/auto-install', async (req, reply) => {
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'HyperProx does not install updates on its own on a remote cluster.')
      const enabled = req.body?.enabled
      if (typeof enabled !== 'boolean') return sendRefusal(reply, 400, 'invalid_request', 'enabled is true or false')
      if (!(await confirmed(req, reply))) return reply
      try {
        const before = rt.autoInstall.load()
        const after = { enabled, by: req.session?.email ?? 'an admin', at: new Date().toISOString() }
        await s.store.audit('updates.auto-install', s.ref.id, { before: before.enabled, after: enabled, ...auditBy(actorOf(req)) })
        rt.autoInstall.save(after)
        return { enabled, time: AUTO_INSTALL_TIME }
      } catch (e) { return sendError(reply, e) }
    })

    // "Reboot now (rolling)": the same engine as the window, now. `all`: every node, not only those that need it.
    // `guest`: only that one guest, when it asks for a reboot (the card's "Reboot this guest").
    fastify.post<{ Body: { all?: unknown; guest?: unknown } }>('/reboots/now', async (req, reply) => {
      const all = req.body?.all
      if (all !== undefined && typeof all !== 'boolean') return sendRefusal(reply, 400, 'invalid_request', 'all is true or false')
      const guest = req.body?.guest
      if (guest !== undefined && !(typeof guest === 'number' && Number.isInteger(guest) && guest > 0 && guest < 1_000_000_000)) return sendRefusal(reply, 400, 'invalid_request', 'guest is a guest number')
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'HyperProx does not reboot the nodes of a remote cluster on its own.')
      if (!(await confirmed(req, reply))) return reply
      if (checker.running) return sendRefusal(reply, 409, 'check_busy', CHECK_BUSY)
      try {
        const job = await rt.reboots.rebootNow(s.ref.id, { all: all === true, actor: req.session?.email, ...(guest !== undefined ? { guest: guest as number } : {}) })
        return reply.status(202).send({ job: jobView(job, await s.store.getSteps(job.id)) })
      } catch (e) { return sendError(reply, e) }
    })

    // The one-tap fix after a stopped rolling reboot: HA maintenance off, noout off once every OSD is up.
    fastify.post('/reboots/make-safe', async (req, reply) => {
      const s = svc()
      if (s.remote) return sendRefusal(reply, 400, 'not_available', 'HyperProx does not reboot the nodes of a remote cluster on its own.')
      if (!(await confirmed(req, reply))) return reply
      try { return await s.runner.makeSafe(req.session?.email) }
      catch (e) { return sendError(reply, e) }
    })

    // A person's run, Go ahead or Resume takes precedence over a check that is reading: the check stops at the next
    // machine, keeping what it read (and is owed again afterwards). A run that only updates apps does not touch what the
    // check reads (package lists, pending packages) and need not stop it at all, unless the check is reading one of
    // those very guests right now. When the check still has not stopped within a minute, the answer is "queued": the page
    // waits and asks again by itself (retryMs), so nobody is told to come back later.
    const yieldCheck = async (reply: FastifyReply, onlyGuests?: number[] | null): Promise<boolean> => {
      if ((await yieldToCheck(checker, onlyGuests)) === 'go') return true
      sendRefusal(reply, 409, 'check_busy', 'Starting as soon as the daily check finishes (about a minute).', { queued: true, retryMs: 5_000 })
      return false
    }

    // The daily check: its last result for every cluster, and "Check now". Read-only on every machine.
    // Manual checks are at least `manualCheckGapMs` apart: each one runs apt update on every node and guest.
    const manualGap = deps.manualCheckGapMs ?? 15 * 60_000
    let lastManual = 0
    const manualAfter = () => (lastManual ? new Date(lastManual + manualGap).toISOString() : null)
    fastify.get('/check', async () => ({ ...checker.status(), manualAfter: manualAfter() }))
    // "Skip and finish without it": a machine that is taking too long is left out of this check (it is listed as not read).
    fastify.post<{ Body: { key?: string } }>('/check/skip', async (req, reply) => {
      if (isTokenSession(req)) return sendRefusal(reply, 403, 'token_refused', 'An API token cannot change a running check. Sign in to do this.')
      const key = typeof req.body?.key === 'string' ? req.body.key : ''
      if (!/^(node:[A-Za-z0-9._-]{1,64}|guest:\d{1,9})$/.test(key)) return sendRefusal(reply, 400, 'invalid_request', 'key must be node:<name> or guest:<id>')
      if (!checker.skip(key)) return sendRefusal(reply, 409, 'not_reading', 'That machine is not being read right now.')
      await store.audit('updates.check.skip', 'check', { ...auditBy(actorOf(req)), key })
      return reply.status(202).send({ ...checker.status(), manualAfter: manualAfter() })
    })
    fastify.post('/check', async (req, reply) => {
      if (isTokenSession(req)) return sendRefusal(reply, 403, 'token_refused', 'An API token cannot start the updates check. Sign in to start one.')
      if (checker.running) return sendRefusal(reply, 409, 'check_running', 'A check is already running.', { status: checker.status() })
      const wait = lastManual + manualGap - Date.now()
      if (lastManual && wait > 0) {
        return sendRefusal(reply, 429, 'too_soon', `A check was started less than ${Math.round(manualGap / 60_000)} minutes ago. The next one can start in ${Math.ceil(wait / 60_000)} minute${Math.ceil(wait / 60_000) === 1 ? '' : 's'}.`, { manualAfter: manualAfter() })
      }
      lastManual = Date.now()
      await store.audit('updates.check.start', 'check', { ...auditBy(actorOf(req)), clusters: 'all' })
      checker.run('manual').catch(e => fastify.log.error(`[updates] check failed: ${e.message}`))
      return reply.status(202).send({ ...checker.status(), manualAfter: manualAfter() })
    })
  }
}

export const updatesRoutes: FastifyPluginAsync = buildUpdatesRoutes({ runtime: updatesRuntime })
