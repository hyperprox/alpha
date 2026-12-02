// =============================================================================
//  HyperProx — Updates: planner
//
//  A pure function: inventory + policy in, ordered steps out. It executes
//  nothing and reads nothing, so the plan a person confirms is exactly the plan
//  that runs, and every ordering rule can be tested on a fixed inventory.
//
//  Order: guests, then Ceph (only when Ceph packages are pending), then nodes
//  one at a time, then HyperProx itself. A step's `detail` starts with a
//  keyword the runner keys on (see DETAIL below); the rest is for people.
// =============================================================================

import type { UpdatesGuest, UpdatesInventory, UpdatesNode, UpdatesPlan, UpdatesStep } from './types'
import { type Policy, guestPolicy, nodePolicy, unknownAppProviders } from './policy'
import { isCephPackage } from './commands'
import { leftOutNodeNotes } from './behind'
import { appStepDetail } from './apps'
import { selfMayUpdate } from './self-apps'
import { compareVersions, isVersion } from '../app-updates/versions'

export type PlanStep = Omit<UpdatesStep, 'id' | 'status'>

export const DETAIL = {
  snapshotNone:  'not possible',
  cephInstall:   'install',
  cephRestart:   'restart',
  rebootManual:  'manual',
  rebootAuto:    'auto',
  rebootStandalone: 'standalone',
  selfGuest:     'guest-apt',
  selfReboot:    'node-reboot',
  stoppedApt:    'while-stopped',
} as const

/** The first word of a step's detail. */
export function detailKey(step: { detail?: string | null }): string {
  return (step.detail ?? '').split(/[\s—]/)[0]
}

export interface PlanContext {
  selfVmid?: number | null
  /** Shown first when the plan was built without a usable policy file. */
  policyNote?: string
  /** `guests`: plan the guests and nothing else. Default `all`. */
  scope?: 'all' | 'guests'
  /** App updates and config fixes a person approved for this run, by approval id. */
  approvals?: Iterable<string>
  /** Ids of the app providers installed, so a policy naming another one is reported. */
  appProviders?: string[]
  /**
   * A remote cluster. A guest that cannot be snapshotted is planned only when its `nosnap:<vmid>` approval is
   * given; Ceph has no phase of its own (daemons are restarted in order only at home); and every node upgrade
   * says what apt's simulation found (removals, kernel, firmware, held packages).
   */
  remote?: boolean
}

type AppPlanStep = { action: 'app' | 'app-config'; detail: string }

/**
 * App steps for one guest: approved config fixes first, then updates that are `auto` or
 * approved and have no unresolved blocking issue. Everything else becomes a warning, so an
 * update waiting on a person — a security one above all — is never silent.
 */
function planApps(g: UpdatesGuest, approvals: Set<string>, used: Set<string>, warnings: string[]): AppPlanStep[] {
  const out: AppPlanStep[] = []
  for (const a of g.apps ?? []) {
    const label = `${g.vmid} (${g.name}): ${a.name}`
    const sec = a.isSecurity ? ' — SECURITY UPDATE' : ''
    for (const i of a.issues) {
      if (!i.fix || !approvals.has(i.fix.id)) continue
      used.add(i.fix.id)
      out.push({ action: 'app-config', detail: appStepDetail(a.provider, i.fix.id.split(':').pop()!, a.key, i.fix.description) })
    }
    const newer = isVersion(a.latest) && isVersion(a.installed) && compareVersions(a.latest, a.installed) > 0
    if (!newer) continue
    if (a.mode === 'off') { warnings.push(`${label} ${a.installed} → ${a.latest}${sec} is available; not planned (apps.${a.provider}: off)`); continue }
    if (!a.approvalId) continue
    const approved = approvals.has(a.approvalId)
    if (approved) used.add(a.approvalId)
    if (a.mode !== 'auto' && !approved) { warnings.push(`${label} ${a.installed} → ${a.latest}${sec} waits for approval (manual)`); continue }
    const open = a.issues.filter(i => i.blocking && !(i.fix && approvals.has(i.fix.id)))
    if (open.length) {
      warnings.push(`${label} ${a.installed} → ${a.latest}${sec} not planned: ${open.map(i => i.message + (i.fix ? ' (approve the offered config change, or fix it by hand)' : '')).join('; ')}`)
      continue
    }
    out.push({ action: 'app', detail: appStepDetail(a.provider, a.latest!, a.key, `${a.name} ${a.installed} → ${a.latest}${a.isSecurity ? ' (security)' : ''}`) })
  }
  return out
}

/** Node order: `first` nodes, then the rest, then `last` nodes, each alphabetical; HyperProx's node at the very end. */
export function orderNodes(nodes: UpdatesNode[], policy: Policy): UpdatesNode[] {
  const rank = (n: UpdatesNode) => {
    if (n.isSelf) return 3
    const o = nodePolicy(policy, n.node).order
    return o === 'first' ? 0 : o === 'last' ? 2 : 1
  }
  return [...nodes].sort((a, b) => rank(a) - rank(b) || a.node.localeCompare(b.node))
}

/** The one Ceph version every node should land on, or the conflicting versions. */
export function cephTarget(nodes: UpdatesNode[]): { version: string | null; conflict: string[] } {
  const versions = new Set<string>()
  for (const n of nodes) for (const p of n.pending) if (isCephPackage(p.name)) versions.add(p.to)
  const list = [...versions].sort()
  return list.length === 1 ? { version: list[0], conflict: [] } : { version: null, conflict: list }
}

/** One sentence about the newest backup HyperProx can see, for a guest updated without a snapshot. */
function backupWords(g: UpdatesGuest): string {
  const b = g.lastBackup
  if (!b) return 'No backup task was found on this cluster.'
  const when = b.at.slice(0, 16).replace('T', ' ')
  if (b.thisGuest) return `Its newest backup is from ${when} UTC${b.ok ? '' : ' and did NOT finish cleanly'}.`
  return `The newest backup task on this cluster is from ${when} UTC${b.ok ? '' : ' and did NOT finish cleanly'}; check that it includes this guest.`
}

export function buildPlan(inv: UpdatesInventory, policy: Policy, ctx: PlanContext = {}): UpdatesPlan {
  const steps: PlanStep[] = []
  const warnings: string[] = []
  if (ctx.policyNote) warnings.push(ctx.policyNote)
  const add = (target: string, action: PlanStep['action'], detail: string) =>
    steps.push({ seq: steps.length + 1, target, action, detail })

  // --- Guests ---------------------------------------------------------------------
  const approvals = new Set(ctx.approvals ?? [])
  const usedApprovals = new Set<string>()
  if (ctx.appProviders) {
    const unknown = unknownAppProviders(policy, ctx.appProviders)
    if (unknown.length) warnings.push(`The policy names app${unknown.length > 1 ? 's' : ''} no plug-in provides: ${unknown.map(u => `apps.${u}`).join(', ')}`)
  }
  let selfGuestWork = 0
  for (const g of [...inv.guests].sort((a, b) => a.vmid - b.vmid)) {
    // A guest without apt can still hold an app a provider updates.
    const appOnly = !g.managed && g.unmanagedReason === 'no-apt' && Boolean(g.apps?.length)
    // Stopped, and the policy says "update while stopped": started, upgraded and shut down again by the run. What is
    // pending is unknown until it is up, so the step says so.
    if (g.stoppedUpdate && !g.managed && !ctx.remote && !g.neverStart && guestPolicy(policy, g.vmid).updateWhileStopped) {
      const st = String(g.vmid)
      add(st, 'snapshot', g.snapshotCapable ? 'before updating' : `${DETAIL.snapshotNone} — bind-mounted storage`)
      add(st, 'apt', `${DETAIL.stoppedApt} — start it, apt-get upgrade (whatever is pending), shut it down again`)
      continue
    }
    if (!g.managed && !appOnly) {
      if (g.error && g.unmanagedReason !== 'excluded') warnings.push(`${g.vmid} (${g.name}): not read — ${g.error}`)
      continue
    }
    const pol = guestPolicy(policy, g.vmid)
    for (const w of keptBackWarnings(g)) warnings.push(w)
    // HyperProx's own container: only the apps that cannot take HyperProx down are planned (lib/updates/self-apps.ts).
    const isSelfGuest = g.vmid === ctx.selfVmid
    const appSteps = isSelfGuest ? planApps({ ...g, apps: (g.apps ?? []).filter(a => selfMayUpdate(a.provider)) }, approvals, usedApprovals, warnings) : planApps(g, approvals, usedApprovals, warnings)
    if (isSelfGuest && g.apps?.some(a => a.approvalId && !selfMayUpdate(a.provider))) warnings.push(`${g.vmid} is HyperProx's container: apps inside it are not updated by a run`)
    const aptWork = g.managed && pol.apt && g.pending.length > 0
    const dockerWork = pol.docker === 'auto' && pol.composeDirs.length > 0
    if (pol.docker === 'manual') {
      const stale = (g.dockerImages ?? []).filter(i => i.latest && i.latest !== i.current)
      if (stale.length) warnings.push(`${g.vmid} (${g.name}): new images available, not pulled (docker: manual): ${stale.map(i => i.image).join(', ')}`)
    }
    if (!aptWork && !dockerWork && !appSteps.length) continue

    const t = String(g.vmid)
    if (g.vmid === ctx.selfVmid) {
      // An app of its own (Ollama) is planned like any guest's, with its snapshot, unless the container's own packages
      // are also being upgraded: that goes through the handoff and the app waits for another run.
      if (appSteps.length && !aptWork) {
        add(t, 'snapshot', g.snapshotCapable ? 'before updating' : `${DETAIL.snapshotNone} — bind-mounted storage`)
        for (const a of appSteps) add(t, a.action, a.detail)
        if (pol.check) add(t, 'check', pol.check)
        if (dockerWork) warnings.push(`${g.vmid} is HyperProx's container: HyperProx's own application is updated from the HyperProx card, not by this run`)
        continue
      }
      if (appSteps.length) warnings.push(`${g.vmid} is HyperProx's container: its packages are upgraded through the handoff, so the app update waits for the next run`)
      // HyperProx's own guest: an apt run here can restart the API mid-step, so it goes through the handoff, last.
      if (aptWork) {
        selfGuestWork = g.pending.length
        // Taken in the guest phase, so the rollback point exists before the handoff upgrades it.
        if (g.snapshotCapable) add(t, 'snapshot', 'before updating the HyperProx container')
      }
      if (dockerWork) warnings.push(`${g.vmid} is HyperProx's container: HyperProx's own application is updated from the HyperProx card, not by this run`)
      continue
    }
    if (ctx.remote && !g.snapshotCapable) {
      const ack = g.noSnapshotAckId ?? `nosnap:${g.vmid}`
      const backup = backupWords(g)
      if (!approvals.has(ack)) {
        warnings.push(`${g.vmid} (${g.name}) cannot be snapshotted (bind-mounted storage), so it is not planned. ${backup} To update it anyway, approve "update without a snapshot" for it (${ack}).`)
        continue
      }
      usedApprovals.add(ack)
      add(t, 'snapshot', `${DETAIL.snapshotNone} — bind-mounted storage; updating without a snapshot was approved. ${backup}`)
    }
    else add(t, 'snapshot', g.snapshotCapable ? 'before updating' : `${DETAIL.snapshotNone} — bind-mounted storage`)
    if (aptWork) {
      const reboot = g.type === 'qemu' && pol.reboot === 'if-required' ? ', then reboot if the guest asks for one' : ''
      add(t, 'apt', `apt-get upgrade (${g.pending.length} package${g.pending.length === 1 ? '' : 's'})${reboot}`)
    }
    if (dockerWork) add(t, 'docker', `compose pull + up in ${pol.composeDirs.join(', ')}`)
    for (const a of appSteps) add(t, a.action, a.detail)
    if (pol.check) add(t, 'check', pol.check)
  }
  for (const id of approvals) {
    if (!usedApprovals.has(id)) warnings.push(`Approval ${id} matches nothing planned now: the version, the install or the config it named has changed. Approve again from the current inventory.`)
  }

  // --- Nodes: what can be planned at all -----------------------------------------------
  const ordered = orderNodes(inv.nodes, policy)
  const guestsOnly = ctx.scope === 'guests'
  let nodePhase = !guestsOnly
  for (const n of ordered) {
    if (!n.online) { warnings.push(`${n.node} is offline — the run's preflight will stop`); nodePhase = false }
    else if (n.error) warnings.push(`${n.node}: ${n.error}`)
    if (n.online && n.factsUnknown) warnings.push(`${n.node}: its package holds and kernel pin could not be read (add a node login), so it is not upgraded in this plan`)
    if (n.holdsOk === false && !n.factsUnknown) warnings.push(`${n.node}: required package holds are missing — the run stops before touching it`)
    if (n.pinOk === false) warnings.push(`${n.node}: the required kernel pin is not in place — the run stops before touching it`)
    if (n.upgradeNote) warnings.push(n.upgradeNote)
    if (ctx.remote) {
      if (n.held?.length) warnings.push(`${n.node}: held, not offered (never installed or unheld): ${n.held.join(', ')}`)
      const pv = n.preview
      if (pv?.removals.length) warnings.push(`${n.node}: apt-get ${pv.verb} would REMOVE ${pv.removals.join(', ')} — read this before confirming`)
      if (pv?.kernel) warnings.push(`${n.node}: a new kernel is included; it runs only after a reboot, which HyperProx never does on its own here — use Reboot afterwards`)
      if (pv?.firmware && !pv.kernel) warnings.push(`${n.node}: firmware changes are included; they load only after a reboot`)
      if (pv?.proxmoxVe) warnings.push(`${n.node}: core Proxmox packages change (Proxmox VE itself)`)
      if (n.standalone) warnings.push(`${n.node} is a one-node server: there is no quorum or HA to check, so those gates are skipped`)
    }
  }

  const ceph = cephTarget(inv.nodes)
  if (ceph.conflict.length > 1) {
    warnings.push(`Ceph candidate versions differ between nodes (${ceph.conflict.join(', ')}). The Ceph and node phases are not planned; align the repositories first.`)
    nodePhase = false
  }

  if (ctx.remote && inv.nodes.some(n => n.cephPending)) {
    warnings.push('Ceph packages are part of a node upgrade here. On a remote cluster HyperProx has no Ceph phase: the node upgrade goes ahead only if Ceph is not running on this cluster (client libraries only), and refuses otherwise.')
  }

  // --- Ceph -------------------------------------------------------------------------
  if (nodePhase && ceph.version && !ctx.remote) {
    // A node whose holds and pin are unknown takes no part in the Ceph phase either.
    const cephNodes = ordered.filter(n => n.cephPending && !n.factsUnknown)
    for (const n of cephNodes) add(n.node, 'ceph', `${DETAIL.cephInstall} ${ceph.version}`)
    for (const d of ['mon', 'mgr', 'osd'] as const) {
      for (const n of cephNodes) add(n.node, 'ceph', `${DETAIL.cephRestart} ${d}`)
    }
  }

  // --- Nodes, one at a time -----------------------------------------------------------
  let selfNodeReboot: string | null = null
  if (nodePhase) {
    for (const n of ordered) {
      const pol = nodePolicy(policy, n.node)
      // The verb the inventory settled on from the policy and the node's holds and pin (the runner decides again).
      const verb = n.policy.upgrade
      // A node whose holds and pin are unknown is never proposed for an upgrade: unknown is not safe.
      if (n.factsUnknown) continue
      // Held by policy is never installed, so it never makes a node upgrade step.
      const nonCeph = (ctx.remote ? n.pending : n.pending.filter(p => !isCephPackage(p.name))).filter(p => !n.heldPending?.includes(p.name))
      if (nonCeph.length) add(n.node, 'node-upgrade', `apt-get ${verb} (${nonCeph.length} package${nonCeph.length === 1 ? '' : 's'})`)
      if (n.kernelPending || n.rebootRequired || n.preview?.rebootAfter) {
        if (pol.reboot === 'manual') add(n.node, 'node-reboot', `${DETAIL.rebootManual} — left pending for a person`)
        else if (n.isSelf) selfNodeReboot = n.node
        else add(n.node, 'node-reboot', `${DETAIL.rebootAuto} — if a new kernel or library needs it`)
      }
      if (n.kernelPending) add(n.node, 'kernel-cleanup', 'keep the running kernel, the pinned one and one fallback; apt clean')
    }
  }

  // A node never disappears from a plan silently: every online node without a step says why.
  if (nodePhase) {
    const planned = new Set(steps.map(s => s.target))
    warnings.push(...leftOutNodeNotes(ordered, planned, node => {
      const n = ordered.find(x => x.node === node)!
      return n.factsUnknown ? 'its package holds and kernel pin could not be read'
        : n.holdsOk === false ? 'required package holds are missing'
        : n.pinOk === false ? 'the required kernel pin is not in place' : null
    }))
  }

  // --- HyperProx itself, last ---------------------------------------------------------
  if (selfGuestWork && ctx.selfVmid) {
    add(String(ctx.selfVmid), 'self', `${DETAIL.selfGuest} (${selfGuestWork} package${selfGuestWork === 1 ? '' : 's'}) — through a handoff, the API may restart`)
  }
  if (selfNodeReboot) add(selfNodeReboot, 'self', `${DETAIL.selfReboot} — HyperProx's own node, through a handoff from another node`)

  if (guestsOnly) warnings.push('Guests only: nodes and Ceph are left exactly as they are.')
  if (!steps.length) warnings.push('Nothing to do: every managed machine is current.')
  const plan: UpdatesPlan = { steps, warnings, scope: guestsOnly ? 'guests' : 'all' }
  if (usedApprovals.size) plan.approved = [...usedApprovals].sort()
  return plan
}

/**
 * Why a guest's listed updates will not be installed by a run, in plain words. The run and this plan use the same
 * command (`apt-get upgrade --with-new-pkgs`); what it leaves out is either a staged rollout (Ubuntu "phasing": the
 * update exists but this machine's turn has not come, and it arrives by itself) or a real hold / dependency conflict.
 */
export function keptBackWarnings(g: { vmid: number; name: string; keptBack?: string[]; phased?: string[] }): string[] {
  const kept = g.keptBack ?? []
  if (!kept.length) return []
  const phased = kept.filter(p => g.phased?.includes(p))
  const other = kept.filter(p => !phased.includes(p))
  const out: string[] = []
  const who = `${g.vmid} (${g.name})`
  if (phased.length) out.push(`${who}: ${phased.join(', ')} ${phased.length === 1 ? 'is' : 'are'} being rolled out in stages by the distribution, and this machine's turn has not come yet. A run leaves ${phased.length === 1 ? 'it' : 'them'} for now; ${phased.length === 1 ? 'it arrives' : 'they arrive'} by itself within a few days.`)
  if (other.length) out.push(`${who}: a run will not install ${other.join(', ')}. It is held (apt-mark hold), or apt would have to remove or replace other packages to install it.`)
  return out
}
