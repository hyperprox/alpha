// =============================================================================
//  HyperProx — Updates: the card inside a plug-in
//
//  Every public plug-in whose software HyperProx can update, or at least show the version of, has an Updates card: each
//  program with the installed version, the newest, "Up to date" or "Update available", and when the guests were last
//  read. This file turns the inventory's app entries (and, for programs that are only shown, the plug-in's own reading)
//  into that card, and into the plan for "Update all in this plug-in": every program with an update waiting, one at a
//  time, stopping at the first failure (the Updates job already pauses on a failed app step).
//
//  Nothing here starts anything: starting is the Updates page's own POST /api/updates/jobs, with its own gates.
// =============================================================================

import type { ShownUpdate } from '../plugin-host'
import type { UpdatesAllPlan, UpdatesCard, UpdatesCardProgram, UpdatesPlan } from './types'
import type { AppEntry } from './app-update'
import { isNewer } from './app-update'

/** An app entry, and whether its guest is excluded by the update policy (read for the card, never planned). */
export type CardEntry = AppEntry & { excluded?: boolean }
export const EXCLUDED_WORDS = 'Excluded by your update policy'

/** The provider ids a plug-in declares. */
export function providerIdsOf(regs: Array<{ pluginId: string; provider: { id: string } }>, pluginId: string): string[] {
  return regs.filter(r => r.pluginId === pluginId).map(r => r.provider.id)
}

/** The first thing that keeps this app from being updated from here, in words; null when nothing does. */
export function blockedWhy(e: CardEntry): string | null {
  if (e.excluded) return EXCLUDED_WORDS
  if (e.app.mode === 'off') return `apps.${e.app.provider} is off in the update policy`
  const b = e.app.issues.find(i => i.blocking)
  return b ? b.message : null
}

export function programOf(e: CardEntry): UpdatesCardProgram {
  return {
    kind: 'update', name: e.app.name, where: `${e.guestName} (${e.guestType === 'lxc' ? 'ct' : 'vm'} ${e.vmid})`,
    installed: e.app.installed, latest: e.app.latest, updateAvailable: e.updateAvailable, notes: e.app.notes, notesUrl: e.app.notesUrl ?? null,
    ref: { vmid: e.vmid, provider: e.app.provider, key: e.app.key }, blocked: e.updateAvailable ? blockedWhy(e) : null,
    ...(e.excluded ? { excluded: true } : {}),
    ...(e.app.error ? { error: e.app.error } : {}),
  }
}

export function shownOf(s: ShownUpdate): UpdatesCardProgram {
  return {
    kind: 'show', name: s.name, installed: s.installed, latest: s.latest, updateAvailable: s.updateAvailable, notes: s.notes, notesUrl: s.notesUrl,
    blocked: null, updateWhere: s.where, why: s.why, updateUrl: s.updateUrl, updateLabel: s.updateLabel, ...(s.unknown ? { unknown: s.unknown } : {}),
  }
}

/** Entries that "Update all" would run: an update is waiting, the policy allows it, and nothing blocks it. */
export function runnable(entries: CardEntry[]): CardEntry[] {
  return entries.filter(e => e.updateAvailable && !blockedWhy(e) && e.app.approvalId)
}

export function buildCard(plugin: string, entries: CardEntry[], shown: ShownUpdate[], checkedAt: string | null): UpdatesCard {
  const programs = [...entries.map(programOf), ...shown.map(shownOf)]
  const n = runnable(entries).length
  return { plugin, checkedAt, programs, updatable: n, updateAll: n > 1 }
}

export function buildAllPlanView(plugin: string, entries: CardEntry[], plan: UpdatesPlan & { planHash?: string }, select: string[], approve: string[]): UpdatesAllPlan {
  const run = runnable(entries)
  const skipped = entries.filter(e => e.updateAvailable && !run.includes(e)).map(e => ({ name: e.app.name, why: blockedWhy(e) ?? 'No approval is available for it.' }))
  const guests = [...new Map(run.map(e => [e.vmid, e])).values()]
  const snap = guests.filter(g => g.snapshotCapable).map(g => `${g.vmid} (${g.guestName})`)
  const noSnap = guests.filter(g => !g.snapshotCapable).map(g => `${g.vmid} (${g.guestName})`)
  const snapshots = [
    snap.length ? `A snapshot is taken first of ${snap.join(', ')}.` : '',
    noSnap.length ? `No snapshot can be taken of ${noSnap.join(', ')} (bind-mounted storage), so there is no automatic way back there.` : '',
  ].filter(Boolean).join(' ')
  const refused = plan.refused ?? []
  const blocked = !run.length ? 'Nothing here can be updated right now.' : refused.length ? refused.map(r => r.reason).join('; ') : !plan.steps.length ? 'Nothing is planned.' : null
  // Apps that could not be read in time (or at all): named, each with the `provider:key` to retry just that one.
  const problems = entries.filter(e => e.app.error || e.app.issues.some(i => /pre-flight could not run/.test(i.message)))
    .map(e => ({ name: e.app.name, guest: `${e.guestName} (${e.vmid})`, why: e.app.error ?? e.app.issues.find(i => /pre-flight could not run/.test(i.message))!.message, retry: `${e.app.provider}:${e.app.key}` }))
  return {
    plugin,
    ...(problems.length ? { problems } : {}),
    programs: run.map(e => ({ name: e.app.name, guest: `${e.guestName} (${e.vmid})`, installed: e.app.installed, latest: e.app.latest ?? '?', notes: e.app.notes, ...(e.app.notesUrl ? { notesUrl: e.app.notesUrl } : {}) })),
    skipped, select, approve, ...(plan.planHash ? { planHash: plan.planHash } : {}), snapshots,
    confirm: `Update ${run.map(e => e.app.name).join(', ')}, one at a time, in the order listed? ${snapshots} Each service stops while it is replaced, then its version and health are checked. If one fails the run stops there and the rest are left as they are.`,
    canStart: blocked === null, blocked,
  }
}

export { isNewer }
