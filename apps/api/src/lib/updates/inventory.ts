// =============================================================================
//  HyperProx — Updates: inventory
//
//  What is pending, everywhere, and whether HyperProx may touch it. Read-only by
//  construction: nodes are read through the Proxmox API (the pending list the
//  node's last `apt update` produced) and one shell round trip of read-only
//  facts; guests through `apt list --upgradable`. Nothing here runs
//  `apt update` — that is the run's `refresh` step, never a page load.
// =============================================================================

import { nodeRebootNeeded } from './reboots'
import os from 'node:os'
import type { UpdatesGuest, UpdatesInventory, UpdatesNode } from './types'
import type { UpdatesExecutor, GuestListing } from './executor'
import { type Policy, guestPolicy, nodePolicy, nodePolicyView, effectiveUpgrade } from './policy'
import {
  GUEST_PENDING_SCRIPT, NODE_FACTS_COMMAND, guestDockerImagesScript, isCephPackage, isKernelPackage,
  parseDockerImages, parseGuestPending, parseNodeFacts, nodeSimulateCommand, parseAptSimulation, summariseNodeChanges,
  COMPOSE_LS_SCRIPT, parseComposeLs, composeImagesScript, parseComposeImages, composeKey, type ComposeProject,
  type NodeFacts, isGuardedKernelPackage,
} from './commands'
import { splitHeld } from './behind'
import { type AppEnv, readGuestApps } from './apps'
import { IGNORE_TAG, hasIgnoreTag } from '../guest-guard'
import { EXCLUSIONS_UNKNOWN_NOTICE, lookInsideList, lookInsideReason } from './look-inside'

export interface InventoryOptions {
  /** Nodes whose reboot an earlier run deferred. */
  rebootPending?: Set<string>
  /** How HyperProx recognises its own guest when the policy does not say. */
  hostname?: string
  /** Longest one node or one guest may take before its row reports it and the read moves on. */
  itemDeadlineMs?: number
  /** App-update providers. Without it, no app is looked for. */
  apps?: AppEnv
  /** HyperProx's own guest cannot be on this cluster (a remote): nothing is recognised as HyperProx. */
  noSelf?: boolean
  /**
   * Where a node's pending list comes from. `pve-api` (default, home): the list the node's last `apt update`
   * produced. `apt-simulation` (remote clusters and the daily check): apt's own simulation of the upgrade the
   * node's policy allows, with removals, kernel, firmware and Proxmox changes, and security fixes marked.
   */
  nodePreview?: 'pve-api' | 'apt-simulation'
  /** Machines read at once: nodes (default all) and guests (default 6). The daily check reads one at a time. */
  nodeBatch?: number
  guestBatch?: number
  /** Awaited between one machine and the next (the daily check's stagger). */
  gap?: () => Promise<void>
  /** Mark each guest with the newest backup task on the cluster (remote previews). */
  backups?: boolean
  /** A guest that cannot be snapshotted gets an id a person must approve to update it anyway (remote clusters). */
  noSnapshotAck?: boolean
  /** Read only these guests and the nodes they run on: a run that updates one app does not read the whole cluster. */
  onlyGuests?: Set<number>
  /** Read the nodes only; no guest is looked inside (the daily check without a policy file). */
  noGuests?: boolean
  /**
   * Asked before each machine (the daily check): a reason to stop, or null. Once it gives a reason, that machine
   * and every one after it are reported "not checked: <reason>" and nothing more is read.
   */
  stopCheck?: () => Promise<string | null>
  /** Live progress (the daily check): a machine started being read, or finished with what it found. */
  onItem?: (e: { key: string; state: 'reading' | 'done' | 'failed' | 'skipped'; packages?: number; security?: boolean; reason?: string }) => void
  /** Resolves when a person chose to finish without this machine (`node:<name>` / `guest:<vmid>`). */
  skipSignal?: (key: string) => Promise<void>
  /**
   * Compose projects as projects (`docker compose ls`, read-only: name, every config file, images), so each can be
   * chosen on its own. `policy`: only guests whose policy turns docker on. `all`: every guest, because a person asked
   * for it. A set of VMIDs: the policy's guests and these (a run re-reading the guests it was asked to update).
   * A guest whose policy says `docker: none` by its VMID is never looked at. Absent: the policy's directories only.
   */
  discoverCompose?: 'policy' | 'all' | Set<number>
}

/** The Proxmox tag that keeps HyperProx out of a guest: it is never read or updated (lib/guest-guard.ts). */
export { IGNORE_TAG }

/** The approval that says "update this guest even though it cannot be snapshotted first". */
export const noSnapshotAckId = (vmid: number) => `nosnap:${vmid}`

const ITEM_DEADLINE_MS = 4 * 60_000

/** The read's own answer, or `late` once the deadline passes, so one stuck machine cannot hold the page. */
function withDeadline<R>(work: Promise<R>, ms: number, late: () => R): Promise<R> {
  let timer: NodeJS.Timeout
  const deadline = new Promise<R>(resolve => { timer = setTimeout(() => resolve(late()), ms) })
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer))
}

/** Facts from the node shell, kept beside the inventory for the gates. */
export type NodeFactsMap = Record<string, NodeFacts | null>

export interface InventoryResult { inventory: UpdatesInventory; facts: NodeFactsMap }

/** Bind-mounted (host path) mount points cannot be snapshotted. */
export function lxcSnapshotCapable(config: Record<string, any>): boolean {
  return !Object.entries(config).some(([k, v]) => /^mp\d+$/.test(k) && typeof v === 'string' && v.startsWith('/'))
}

/** HyperProx's own guest: the policy says, or exactly one running container carries this host's name. */
export function findSelfGuest(guests: GuestListing[], policy: Policy, hostname = os.hostname()): GuestListing | null {
  if (policy.selfVmid) return guests.find(g => g.vmid === policy.selfVmid) ?? null
  const named = guests.filter(g => g.type === 'lxc' && g.running && g.name === hostname)
  return named.length === 1 ? named[0] : null
}

async function readNode(exec: UpdatesExecutor, policy: Policy, node: { name: string; online: boolean },
                        selfNode: string | null, rebootPending: Set<string>, simulate = false): Promise<{ node: UpdatesNode; facts: NodeFacts | null }> {
  const pol = nodePolicy(policy, node.name)
  const out: UpdatesNode = {
    node: node.name, online: node.online, pending: [], cephPending: false, kernelPending: false,
    rebootRequired: false, rebootPending: rebootPending.has(node.name),
    policy: nodePolicyView(policy, node.name),
    holdsOk: pol.requireHolds.length ? false : null,
    pinOk: pol.requirePin ? false : null,
    isSelf: node.name === selfNode,
  }
  if (!node.online) { out.error = 'node is offline'; return { node: out, facts: null } }

  const errors: string[] = []
  let facts: NodeFacts | null = null
  let factsRead = false
  let simKept: string[] = []
  const readFacts = async () => {
    factsRead = true
    try {
      const r = await exec.nodeExec(node.name, NODE_FACTS_COMMAND, undefined, 60_000)
      // A non-zero exit, or output without both marker pairs, is unknown (factsUnknown), never "none".
      facts = r.code === 0 ? parseNodeFacts(r.output) : null
      if (!facts) errors.push(`node facts: ${r.code === 0 ? 'the answer was incomplete' : `the command exited ${r.code}`}; holds and pin unknown`)
    } catch (e: any) {
      // Unknown is not OK: a node whose holds could not be read must not look safe.
      errors.push(`node shell: ${e.message}`)
    }
  }
  if (simulate) {
    // The verb comes from the policy AND what is on the node: holds or a pinned kernel mean `upgrade`.
    await readFacts()
    const choice = effectiveUpgrade(policy, node.name, facts)
    out.policy = { ...out.policy, upgrade: choice.verb }
    if (choice.note) out.upgradeNote = choice.note
    // apt's own simulation of exactly the upgrade a run would do. Read-only: `apt-get -s`, no lock taken.
    try {
      const r = await exec.nodeExec(node.name, nodeSimulateCommand(choice.verb), undefined, 10 * 60_000)
      const parsed = r.code === 0 ? parseAptSimulation(r.output) : { changes: null, error: `the command exited ${r.code}` }
      if (!parsed.changes) {
        out.preview = { source: 'apt-simulation', verb: choice.verb, removals: [], kernel: false, firmware: false, proxmoxVe: false, rebootAfter: false, error: parsed.error }
        errors.push(`apt simulation: ${parsed.error}`)
      } else {
        out.pending = parsed.changes.filter(c => c.action !== 'remove' && c.to)
          .map(c => ({ name: c.name, from: c.from, to: c.to as string, ...(c.security ? { security: true } : {}) }))
          .sort((a, b) => a.name.localeCompare(b.name))
        simKept = parsed.keptBack
        const sum = summariseNodeChanges(parsed.changes)
        out.cephPending = out.pending.some(p => isCephPackage(p.name))
        out.kernelPending = sum.kernel
        out.preview = { source: 'apt-simulation', verb: choice.verb, removals: sum.removals, kernel: sum.kernel, firmware: sum.firmware, proxmoxVe: sum.proxmoxVe, rebootAfter: sum.rebootAfter }
      }
    } catch (e: any) { errors.push(`apt simulation: ${e.message}`) }
  } else {
    try {
      out.pending = await exec.nodeAptPending(node.name)
      out.cephPending = out.pending.some(p => isCephPackage(p.name))
      out.kernelPending = out.pending.some(p => isKernelPackage(p.name))
    } catch (e: any) { errors.push(`pending list: ${e.message}`) }
  }

  if (!factsRead) await readFacts()
  const f = facts as NodeFacts | null
  if (!f) out.factsUnknown = true
  if (f) {
    // The node says so, or the kernel it would boot (its pinned one, else the newest installed) is not the one running.
    out.rebootRequired = nodeRebootNeeded(f)
    if (f.holds.length) out.held = [...f.holds].sort()
    out.pinned = f.pinned
    if (pol.requireHolds.length) out.holdsOk = pol.requireHolds.every(h => f.holds.includes(h))
    if (pol.requirePin) out.pinOk = f.pinned === pol.requirePin
    // Held by policy (held, required held, a kernel package on a node that keeps its kernel) is not "behind".
    const guarded = Boolean(pol.requireHolds.length || pol.requirePin || f.pinned || f.holds.some(isGuardedKernelPackage))
    const opts = { held: f.holds, requireHolds: pol.requireHolds, guarded }
    const p = splitHeld(out.pending.map(x => x.name), opts)
    const k = splitHeld(simKept, opts)
    const held = [...new Set([...p.heldByPolicy, ...k.heldByPolicy])].sort()
    if (held.length) out.heldPending = held
    if (k.behind.length) out.keptBack = k.behind
  }
  if (!simulate) {
    const choice = effectiveUpgrade(policy, node.name, f)
    out.policy = { ...out.policy, upgrade: choice.verb }
    if (choice.note) out.upgradeNote = choice.note
  }
  if (errors.length) out.error = errors.join('; ')
  return { node: out, facts }
}

async function readApps(apps: AppEnv | undefined, exec: UpdatesExecutor, policy: Policy, g: GuestListing, out: UpdatesGuest): Promise<void> {
  if (!apps || !apps.providers.length || !policy.apps.enabled || !guestPolicy(policy, g.vmid).apps) return
  try {
    const r = await readGuestApps(apps, exec, policy, g, out.snapshotCapable)
    if (r.apps.length) out.apps = r.apps
    if (r.errors.length) out.error = [out.error, `apps: ${r.errors.join('; ')}`].filter(Boolean).join('; ')
  } catch (e: any) { out.error = [out.error, `apps: ${e.message}`].filter(Boolean).join('; ') }
}

/** Compose projects (the policy's directories, and the projects Docker lists) and their images. Read-only. */
async function readCompose(exec: UpdatesExecutor, policy: Policy, g: GuestListing, out: UpdatesGuest): Promise<void> {
  const pol = guestPolicy(policy, g.vmid)
  const fromPolicy = pol.docker !== 'none' ? pol.composeDirs : []
  const projects: ComposeProject[] = []
  try {
    const ls = parseComposeLs((await exec.guestExec(g, COMPOSE_LS_SCRIPT, undefined, 60_000)).output)
    if (ls.noDocker && !fromPolicy.length) return
    projects.push(...ls.projects)
    if (ls.error) out.error = [out.error, `compose: ${ls.error}`].filter(Boolean).join('; ')
  } catch (e: any) { out.error = [out.error, `compose: ${e.message}`].filter(Boolean).join('; ') }
  // A policy directory Docker does not list (stopped, say) is still offered, by its directory.
  const listedDirs = new Set(projects.map(p => p.dir))
  const extra = fromPolicy.filter(d => !listedDirs.has(d)).map(dir => ({ dir }))
  const all: (ComposeProject | { dir: string })[] = [...projects, ...extra]
  if (!all.length) return
  try {
    const r = await exec.guestExec(g, composeImagesScript(all), undefined, 180_000)
    const read = new Map(parseComposeImages(r.output).map(x => [x.key, x.images]))
    out.compose = all.map(p => {
      const key = composeKey(p)
      const source = fromPolicy.includes(p.dir) ? 'policy' as const : 'found' as const
      return { ...p, source, images: read.get(key) ?? [], ...(read.has(key) ? {} : { error: 'its images could not be read' }) }
    })
    if (fromPolicy.length) out.dockerImages = out.compose.filter(c => c.source === 'policy').flatMap(c => c.images)
  } catch (e: any) { out.error = [out.error, `docker images: ${e.message}`].filter(Boolean).join('; ') }
}

/** Whether compose projects are read in this guest, under `mode`. */
function composeWanted(policy: Policy, vmid: number, mode: InventoryOptions['discoverCompose']): boolean {
  if (!mode || policy.guests[String(vmid)]?.docker === 'none') return false
  if (mode === 'all' || (mode instanceof Set && mode.has(vmid))) return true
  return guestPolicy(policy, vmid).docker !== 'none'
}

async function readGuest(exec: UpdatesExecutor, policy: Policy, g: GuestListing, haSids: Set<string>, apps?: AppEnv,
                         discover?: InventoryOptions['discoverCompose'], lookInside?: string[] | null): Promise<UpdatesGuest> {
  const pol = guestPolicy(policy, g.vmid)
  const out: UpdatesGuest = {
    vmid: g.vmid, type: g.type, name: g.name, node: g.node, running: g.running,
    managed: false, pending: [], rebootRequired: false,
    haManaged: haSids.has(`${g.type === 'lxc' ? 'ct' : 'vm'}:${g.vmid}`),
    snapshotCapable: false, docker: pol.docker,
  }
  if (pol.neverStart) out.neverStart = true
  if (pol.note) out.policyNote = pol.note
  if (pol.excluded) { out.unmanagedReason = 'excluded'; return out }
  if (hasIgnoreTag(g.tags)) { out.unmanagedReason = 'ignored'; return out }
  // Remote access's "never look inside" list (home), read once per inventory; unreadable: no guest is looked inside.
  const off = lookInsideReason(lookInside, g)
  if (off) { out.unmanagedReason = off; return out }
  if (!g.running) {
    out.unmanagedReason = 'not-running'
    // A stopped VM's config still says whether it is Windows (which HyperProx never manages), and a guest the policy
    // lets a run start needs its agent (VM) and snapshot ability worked out now.
    let cfg: Record<string, any> | null = null
    if (g.type === 'qemu' || pol.updateWhileStopped) { try { cfg = await exec.guestConfig(g) } catch { cfg = null } }
    if (g.type === 'qemu' && cfg && /^(win|w2k|wxp|wvista)/.test(String(cfg.ostype ?? ''))) { out.unmanagedReason = 'windows'; return out }
    const agentOk = g.type !== 'qemu' || /^(1|enabled=1)/.test(String(cfg?.agent ?? ''))
    if (pol.updateWhileStopped && !pol.neverStart && cfg && agentOk && !policy.remote) {
      out.stoppedUpdate = true
      out.snapshotCapable = g.type === 'qemu' ? true : lxcSnapshotCapable(cfg)
    }
    return out
  }

  let config: Record<string, any> = {}
  // Without its config there is no telling whether it can be snapshotted or has an agent: leave it alone.
  try { config = await exec.guestConfig(g) } catch (e: any) { out.error = `config could not be read: ${e.message}`; return out }

  if (g.type === 'qemu') {
    if (/^(win|w2k|wxp|wvista)/.test(String(config.ostype ?? ''))) { out.unmanagedReason = 'windows'; return out }
    if (!/^(1|enabled=1)/.test(String(config.agent ?? ''))) { out.unmanagedReason = 'no-agent'; return out }
    out.snapshotCapable = true
  } else {
    out.snapshotCapable = lxcSnapshotCapable(config)
  }

  try {
    const r = await exec.guestExec(g, GUEST_PENDING_SCRIPT, undefined, 120_000)
    if (r.code !== 0 && g.type === 'qemu') { out.unmanagedReason = 'no-agent'; out.error = r.output.slice(0, 300); return out }
    const parsed = parseGuestPending(r.output)
    // No apt, but an app a provider manages may still be there.
    if (parsed.noApt) { out.unmanagedReason = 'no-apt'; await readApps(apps, exec, policy, g, out); return out }
    out.pending = parsed.pending
    if (parsed.keptBack.length) out.keptBack = parsed.keptBack
    if (parsed.phased.length) out.phased = parsed.phased.filter(p => parsed.keptBack.includes(p))
    out.rebootRequired = parsed.rebootRequired
    out.managed = true
  } catch (e: any) {
    out.error = `apt list: ${e.message}`
    return out
  }

  if (discover) { if (composeWanted(policy, g.vmid, discover)) await readCompose(exec, policy, g, out) }
  else if (pol.docker !== 'none' && pol.composeDirs.length) {
    try {
      const r = await exec.guestExec(g, guestDockerImagesScript(pol.composeDirs), undefined, 180_000)
      out.dockerImages = parseDockerImages(r.output)
    } catch (e: any) { out.error = `docker images: ${e.message}` }
  }
  await readApps(apps, exec, policy, g, out)
  return out
}

// Rows for a machine that did not answer in time: unmanaged and flagged, never "nothing pending".
function unansweredNode(policy: Policy, node: { name: string; online: boolean }, selfNode: string | null,
                        rebootPending: Set<string>, error: string): UpdatesNode {
  const pol = nodePolicy(policy, node.name)
  return {
    node: node.name, online: node.online, pending: [], cephPending: false, kernelPending: false,
    rebootRequired: false, rebootPending: rebootPending.has(node.name),
    policy: nodePolicyView(policy, node.name),
    holdsOk: pol.requireHolds.length ? false : null,
    pinOk: pol.requirePin ? false : null,
    isSelf: node.name === selfNode, error,
  }
}

function unansweredGuest(policy: Policy, g: GuestListing, haSids: Set<string>, error: string): UpdatesGuest {
  return {
    vmid: g.vmid, type: g.type, name: g.name, node: g.node, running: g.running,
    managed: false, pending: [], rebootRequired: false,
    haManaged: haSids.has(`${g.type === 'lxc' ? 'ct' : 'vm'}:${g.vmid}`),
    snapshotCapable: false, docker: guestPolicy(policy, g.vmid).docker, error,
  }
}

async function inBatches<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>, gap?: () => Promise<void>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) {
    if (i && gap) await gap()
    out.push(...await Promise.all(items.slice(i, i + size).map(fn)))
  }
  return out
}

export async function readInventory(exec: UpdatesExecutor, policy: Policy, opts: InventoryOptions = {}): Promise<InventoryResult> {
  const [status, listing, haSids] = await Promise.all([
    exec.clusterStatus(),
    exec.listGuests(),
    exec.haResources(),
  ])
  const guests = opts.noGuests ? [] : listing.filter(g => !g.template && (!opts.onlyGuests || opts.onlyGuests.has(g.vmid)))
  const scopedNodes = opts.onlyGuests ? new Set(guests.map(g => g.node)) : null
  let stopped: string | null = null
  const stop = async (): Promise<string | null> => {
    if (stopped || !opts.stopCheck) return stopped
    stopped = await opts.stopCheck()
    return stopped
  }
  const self = opts.noSelf ? null : findSelfGuest(guests, policy, opts.hostname)
  const simulate = opts.nodePreview === 'apt-simulation'
  const haSet = new Set(haSids)

  const limit = opts.itemDeadlineMs ?? ITEM_DEADLINE_MS
  const lateNote = `no answer within ${Math.round(limit / 1000)} s`
  const pendingSet = opts.rebootPending ?? new Set<string>()
  const SKIPPED = 'skipped by you'
  const tracked = async <R>(key: string, work: () => Promise<R>, skipped: () => R, sum: (r: R) => { packages: number; security: boolean; error?: string }): Promise<R> => {
    opts.onItem?.({ key, state: 'reading' })
    const sk = opts.skipSignal?.(key)
    const r = await (sk ? Promise.race([work(), sk.then(skipped)]) : work())
    const s = sum(r)
    opts.onItem?.({ key, state: s.error === SKIPPED ? 'skipped' : s.error ? 'failed' : 'done', packages: s.packages, security: s.security, ...(s.error ? { reason: s.error } : {}) })
    return r
  }
  const nodeRows = await inBatches(scopedNodes ? status.nodes.filter(n => scopedNodes.has(n.name)) : status.nodes, opts.nodeBatch ?? Math.max(1, status.nodes.length), async n => {
    const why = await stop()
    if (why) return { node: unansweredNode(policy, n, self?.node ?? null, pendingSet, `not checked: ${why}`), facts: null }
    return tracked(`node:${n.name}`, () => withDeadline(
      readNode(exec, policy, n, self?.node ?? null, pendingSet, simulate), limit,
      () => ({ node: unansweredNode(policy, n, self?.node ?? null, pendingSet, lateNote), facts: null }),
    ), () => ({ node: unansweredNode(policy, n, self?.node ?? null, pendingSet, SKIPPED), facts: null }),
    r => ({ packages: r.node.pending.length, security: r.node.pending.some(p => p.security), error: r.node.error }))
  }, opts.gap)
  if (status.standalone) for (const r of nodeRows) r.node.standalone = true
  if (opts.gap && guests.length) await opts.gap()
  const onlineNodes = new Set(status.nodes.filter(n => n.online).map(n => n.name))
  const lookInside = guests.length ? await lookInsideList(exec) : undefined
  const guestRows = await inBatches(guests.sort((a, b) => a.vmid - b.vmid), opts.guestBatch ?? 6, async g => {
    const why = await stop()
    if (why) return unansweredGuest(policy, g, haSet, `not checked: ${why}`)
    if (!onlineNodes.has(g.node)) {
      const row = await readGuest(exec, policy, { ...g, running: false }, haSet, opts.apps, opts.discoverCompose, lookInside)
      return { ...row, error: 'its node is offline' }
    }
    return tracked(`guest:${g.vmid}`, () => withDeadline(readGuest(exec, policy, g, haSet, opts.apps, opts.discoverCompose, lookInside), limit, () => unansweredGuest(policy, g, haSet, lateNote)),
      () => unansweredGuest(policy, g, haSet, SKIPPED),
      r => ({ packages: r.pending.length, security: r.pending.some(p => p.security), error: r.error }))
  }, opts.gap)

  if (opts.noSnapshotAck) {
    for (const g of guestRows) if (g.managed && !g.snapshotCapable) g.noSnapshotAckId = noSnapshotAckId(g.vmid)
  }
  if (opts.backups && exec.backupTasks) {
    const tasks = await exec.backupTasks().catch(() => [])
    const done = tasks.filter(t => t.ok !== null)
    const newest = done[0]
    for (const g of guestRows) {
      const own = done.find(t => t.vmid === g.vmid)
      const t = own ?? newest
      g.lastBackup = t ? { at: new Date(t.at).toISOString(), ok: !!t.ok, thisGuest: !!own } : null
    }
  }

  return {
    inventory: {
      refreshedAt: new Date(exec.now()).toISOString(),
      nodes: nodeRows.map(r => r.node).sort((a, b) => a.node.localeCompare(b.node)),
      guests: guestRows,
      ...(lookInside === null ? { notice: EXCLUSIONS_UNKNOWN_NOTICE } : {}),
    },
    facts: Object.fromEntries(nodeRows.map(r => [r.node.node, r.facts])),
  }
}

export function selfVmidOf(inv: UpdatesInventory, policy: Policy, hostname?: string): number | null {
  const listing: GuestListing[] = inv.guests.map(g => ({ vmid: g.vmid, type: g.type, node: g.node, name: g.name, running: g.running, template: false }))
  return findSelfGuest(listing, policy, hostname)?.vmid ?? null
}
