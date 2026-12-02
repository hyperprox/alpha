// =============================================================================
//  HyperProx — Updates: "Update <app> to <version>"
//
//  One app, one button, wherever the button is (a plug-in's problem card, a guest's app row, the Catalogue's detail
//  drawer). Nothing here is a second way to update: it finds the app in the inventory the Updates page already has,
//  asks the planner for the plan of that one app (snapshot, then the provider's update and check, lib/updates/apps.ts),
//  and says in words what the plan will do. Starting it is the Updates page's own POST /api/updates/jobs with the
//  selection and approvals returned here, so it has the same gates: admin, an in-page confirmation bound to the exact
//  request, never an API token, audited, one job at a time. A failed app step pauses the job and offers a rollback to
//  the snapshot the job took (POST /api/updates/jobs/:id/rollback, confirmed).
// =============================================================================

import type { UpdatesApp, UpdatesAppEntry, UpdatesAppPlan, UpdatesGuest, UpdatesInventory, UpdatesPlan } from './types'
import { compareVersions, isVersion } from '../app-updates/versions'
import { targetId } from './targets'

export interface AppFilter { vmid?: number; provider?: string; key?: string }

export type AppEntry = UpdatesAppEntry

/** Whether the provider's newest version is newer than the installed one. Unreadable versions are never newer. */
export function isNewer(a: Pick<UpdatesApp, 'installed' | 'latest'>): boolean {
  return !!a.latest && isVersion(a.latest) && isVersion(a.installed) && compareVersions(a.latest, a.installed) > 0
}

/** Every app the inventory found, matching the filter. */
export function listAppEntries(inv: Pick<UpdatesInventory, 'guests'>, f: AppFilter = {}): AppEntry[] {
  const out: AppEntry[] = []
  for (const g of inv.guests as UpdatesGuest[]) {
    if (f.vmid !== undefined && g.vmid !== f.vmid) continue
    for (const a of g.apps ?? []) {
      if (f.provider && a.provider !== f.provider) continue
      if (f.key && a.key !== f.key) continue
      out.push({ vmid: g.vmid, guestName: g.name, node: g.node, guestType: g.type, snapshotCapable: g.snapshotCapable, app: a, targetId: targetId.app(g.vmid, a.key), updateAvailable: isNewer(a) })
    }
  }
  return out.sort((x, y) => x.vmid - y.vmid || x.app.name.localeCompare(y.app.name))
}

/** The one entry a request names; null when none, or when it is ambiguous (several installs and no key). */
export function pickEntry(entries: AppEntry[]): { entry: AppEntry | null; why: string | null } {
  if (!entries.length) return { entry: null, why: 'That app is not found in that guest (read the inventory again).' }
  if (entries.length > 1) return { entry: null, why: 'More than one install matches; name the one you mean.' }
  return { entry: entries[0], why: null }
}

/** The confirmation sentence: what is changed, what is taken first, what happens on failure. */
export function confirmWords(e: Pick<AppEntry, 'vmid' | 'guestName'> & { app: Pick<AppEntry['app'], 'name' | 'installed' | 'autoRestore'> }, to: string, snapshot: boolean): string {
  return `Update ${e.app.name} in ${e.vmid} (${e.guestName}) from ${e.app.installed} to ${to}? `
    + (snapshot ? 'A snapshot of the guest is taken first. ' : e.app.autoRestore ? 'No snapshot can be taken of this guest (bind-mounted storage), so HyperProx keeps the previous version instead. ' : 'No snapshot can be taken of this guest (bind-mounted storage), so there is no automatic way back. ')
    + `The service stops while it is replaced, then the version and its health are checked. ${e.app.autoRestore ? `If the check fails, HyperProx puts ${e.app.installed} back by itself. A Roll back button stays afterwards.` : snapshot ? 'If the check fails you are offered a roll back to the snapshot.' : 'If the check fails, the job stops and says how to undo it by hand.'}`
}

/** Words for one planned step of this guest. */
function stepWords(action: string, detail: string | undefined, e: AppEntry): string {
  if (action === 'snapshot') return e.snapshotCapable ? `Snapshot ${e.vmid} (${e.guestName}) so the update can be undone` : `No snapshot (${detail ?? 'not possible here'})`
  if (action === 'app-config') return `Change its configuration first: ${(detail ?? '').replace(/^\S+ \S+ \S+ — /, '')}`
  if (action === 'app') return `Update ${e.app.name} ${e.app.installed} to ${e.app.latest} and check it afterwards (version reported, service steady, health)`
  if (action === 'check') return 'Check the guest is healthy again'
  return detail ?? action
}

/**
 * The view of the plan for one app. `plan` is the planner's answer to selecting `[entry.targetId]` (plus any chosen
 * config changes); a plan with nothing planned, or with anything refused, cannot be started.
 */
export function buildAppPlanView(e: AppEntry, plan: UpdatesPlan & { planHash?: string }, approve: string[], select: string[]): UpdatesAppPlan {
  const mine = plan.steps.filter(s => s.target === String(e.vmid))
  const snap = mine.find(s => s.action === 'snapshot')
  const snapshotTaken = !!snap && e.snapshotCapable
  const has = mine.some(s => s.action === 'app')
  const refused = plan.refused ?? []
  const blocked = refused.length ? refused.map(r => r.reason).join('; ')
    : !e.updateAvailable ? `${e.app.name} is already at the newest version`
    : e.app.mode === 'off' ? `apps.${e.app.provider} is off in the update policy`
    : !has ? 'Nothing is planned for this app.'
    : null
  const to = e.app.latest ?? '?'
  return {
    app: { provider: e.app.provider, name: e.app.name, key: e.app.key, installed: e.app.installed, latest: e.app.latest, isSecurity: e.app.isSecurity, mode: e.app.mode },
    guest: { vmid: e.vmid, name: e.guestName, node: e.node, type: e.guestType },
    select, approve, ...(plan.planHash ? { planHash: plan.planHash } : {}),
    steps: mine.map(s => ({ action: s.action, words: stepWords(s.action, s.detail, e) })),
    snapshot: { taken: snapshotTaken, words: snapshotTaken ? 'A snapshot of the guest is taken first.' : e.app.autoRestore ? 'No snapshot can be taken of this guest (bind-mounted storage). HyperProx keeps the previous version and puts it back automatically if the check fails; a Roll back button stays afterwards.' : 'No snapshot can be taken of this guest (bind-mounted storage). The update runs without one and the job says how to undo it by hand.' },
    issues: e.app.issues.map(i => ({ message: i.message, blocking: i.blocking, ...(i.busy ? { busy: true } : {}), ...(i.idleOnly ? { idleOnly: true } : {}), ...(i.fix ? { fix: i.fix } : {}) })),
    notes: e.app.notes.slice(0, 15),
    ...(e.app.notesUrl ? { notesUrl: e.app.notesUrl } : {}),
    ...(e.app.notesMissing ? { notesMissing: true } : {}),
    rollback: e.app.rollback,
    rollbackWords: e.app.autoRestore
      ? `If the check fails, HyperProx puts ${e.app.installed} back by itself and checks that it works. A Roll back button stays afterwards.`
      : (snapshotTaken ? 'If the check fails, the job stops and you can roll the guest back to the snapshot taken first.' : 'If the check fails, the job stops and says how to undo it by hand.'),
    ...(e.app.autoRestore ? { autoRestore: true } : {}),
    ...(e.app.previous ? { previous: e.app.previous } : {}),
    confirm: confirmWords(e, to, snapshotTaken),
    canStart: blocked === null,
    blocked,
  }
}
