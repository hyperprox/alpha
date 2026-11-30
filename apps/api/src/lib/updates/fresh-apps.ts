// =============================================================================
//  HyperProx — Updates: read the apps of a few guests again
//
//  "Update <app>" and "Update all" want fresh versions, but not a fresh read of every guest: that is the whole inventory
//  (apt in every node and guest) and took minutes. The apps of the one or two guests involved are read in seconds, so only
//  those are read, from the inventory already kept, and the answer is the same inventory with those guests' apps replaced.
//  A read that does not finish in time stops with a plain message instead of leaving the page waiting.
// =============================================================================

import type { UpdatesGuest, UpdatesInventory } from './types'
import type { AppEnv } from './apps'
import { readGuestApps } from './apps'
import type { UpdatesExecutor } from './executor'
import type { Policy } from './policy'

export const FRESH_READ_MS = 45_000

export class ReadTimeoutError extends Error {
  readonly code = 'read_timeout'
  constructor(ms: number) { super(`Reading the guest took longer than ${Math.round(ms / 1000)} seconds, so nothing was planned and nothing was changed. Try again in a minute.`) }
}

export async function withFreshApps(
  inv: UpdatesInventory, env: AppEnv, exec: UpdatesExecutor, policy: Policy, vmids: number[],
  opts: { timeoutMs?: number; now?: () => Date } = {},
): Promise<UpdatesInventory> {
  const ms = opts.timeoutMs ?? FRESH_READ_MS
  const wanted = new Set(vmids)
  const todo = inv.guests.filter(g => wanted.has(g.vmid) && g.running && g.unmanagedReason !== 'excluded')
  if (!todo.length) return inv
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadTimeoutError(ms)), ms) })
  try {
    const read = await Promise.race([
      Promise.all(todo.map(async g => {
        const r = await readGuestApps(env, exec, policy, { vmid: g.vmid, type: g.type, node: g.node, name: g.name }, g.snapshotCapable)
        return [g.vmid, r.apps] as const
      })),
      deadline,
    ])
    const fresh = new Map(read)
    return { ...inv, refreshedAt: (opts.now ?? (() => new Date()))().toISOString(), guests: inv.guests.map((g): UpdatesGuest => (fresh.has(g.vmid) ? { ...g, apps: fresh.get(g.vmid) } : g)) }
  } finally { clearTimeout(timer) }
}
