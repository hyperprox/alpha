// =============================================================================
//  HyperProx — Proxmox Backup Server: scheduled restore tests
//
//  Off by default. When on, one guest's newest backup is restored to a throwaway (network disconnected), boot-checked
//  and removed, every N days at a chosen hour; each run takes the guest tested longest ago (or never), so the whole
//  fleet is covered over time. It is the same job as the "Test this backup" button, with the same cleanup rules.
// =============================================================================

import type { PbsGroup } from '../parse'
import type { JobRec } from './jobstore'

export interface TestSchedule { enabled: boolean; clusterId: string; node: string; storage: string; everyDays: number; hour: number; lastRunAt: string | null }
export const EMPTY_SCHEDULE: TestSchedule = { enabled: false, clusterId: '', node: '', storage: '', everyDays: 7, hour: 4, lastRunAt: null }

export function cleanSchedule(raw: unknown, prev: TestSchedule = EMPTY_SCHEDULE): { s?: TestSchedule; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const errors: string[] = []
  const enabled = b.enabled === true
  const every = Number(b.everyDays ?? prev.everyDays), hour = Number(b.hour ?? prev.hour)
  if (!Number.isInteger(every) || every < 1 || every > 60) errors.push('Every how many days: 1 to 60.')
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) errors.push('The hour is 0 to 23 (the server\'s time).')
  const clusterId = String(b.clusterId ?? prev.clusterId), node = String(b.node ?? prev.node), storage = String(b.storage ?? prev.storage)
  if (enabled && (!clusterId || !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(node) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(storage))) errors.push('Choose the cluster, node and storage the throwaway goes on.')
  return errors.length ? { errors } : { errors, s: { enabled, clusterId, node, storage, everyDays: every, hour, lastRunAt: prev.lastRunAt } }
}

export function due(s: TestSchedule, now: Date): boolean {
  if (!s.enabled) return false
  if (now.getHours() !== s.hour && s.lastRunAt) { /* only start in the chosen hour, or when a whole period has passed */ }
  const last = s.lastRunAt ? new Date(s.lastRunAt).getTime() : 0
  const elapsed = now.getTime() - last
  if (elapsed < s.everyDays * 24 * 3600_000 - 3600_000) return false
  return now.getHours() === s.hour || elapsed > (s.everyDays + 1) * 24 * 3600_000
}

/** The group to test next: one with a backup, tested longest ago (never first). `tested` maps `ct/100` to the epoch ms of its last passed test. */
export function nextToTest(groups: PbsGroup[], places: Array<{ store: string; ns: string }>, tested: Map<string, number>): PbsGroup | null {
  const mine = groups.filter(g => (g.type === 'ct' || g.type === 'vm') && /^\d+$/.test(g.id) && g.newest && places.some(p => p.store === g.store && p.ns === g.ns))
  return mine.sort((a, b) => (tested.get(`${a.type}/${a.id}`) ?? 0) - (tested.get(`${b.type}/${b.id}`) ?? 0) || Number(a.id) - Number(b.id))[0] ?? null
}

export function testedMap(jobs: JobRec[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const j of jobs) {
    if (j.action !== 'restore.test' || j.state !== 'done') continue
    const src = String((j.result as any)?.source ?? '')
    if (src) m.set(src, Math.max(m.get(src) ?? 0, Date.parse(j.endedAt ?? j.startedAt)))
  }
  return m
}

/** What the page shows for a guest: its last test, passed or failed. */
export function lastTests(jobs: JobRec[]): Record<string, { at: string; ok: boolean; words: string }> {
  const out: Record<string, { at: string; ok: boolean; words: string }> = {}
  for (const j of [...jobs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    if (j.action !== 'restore.test' || j.state === 'running') continue
    const m = /Test the backup of ((?:ct|vm)\/\d+)/.exec(j.title)
    if (!m) continue
    out[m[1]] = { at: j.endedAt ?? j.startedAt, ok: j.state === 'done', words: j.state === 'done' ? `Booted: ${((j.result as any)?.checks ?? []).join('; ')}` : String(j.error ?? 'failed').slice(0, 200) }
  }
  return out
}
