// =============================================================================
//  HyperProx — Updates: the last inventory read, kept on disk
//
//  The inventory (every node and guest's pending packages) takes minutes to read. It is kept in memory per cluster,
//  but a restart used to empty that, so the first page after a restart waited for a whole new read. The last read is
//  also saved here, so a page opens on it at once (stamped with when it was read) while a new read runs behind it.
//  A JSON file only the API user can read, written atomically.
// =============================================================================

import fs from 'node:fs'
import path from 'node:path'
import type { UpdatesInventory } from './types'

export interface InventorySnapshots {
  load(clusterId: string): UpdatesInventory | null
  save(clusterId: string, inv: UpdatesInventory): void
}

/** Older than this, a saved read is not offered at all (the page waits for a new one, as before). */
export const SNAPSHOT_MAX_AGE_MS = 7 * 86_400_000

export class FileInventorySnapshots implements InventorySnapshots {
  constructor(private dir = process.env.UPDATES_INVENTORY_DIR || '/opt/hyperprox/data') {}
  private file(id: string) { return path.join(this.dir, `updates-inventory-${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`) }
  load(clusterId: string): UpdatesInventory | null {
    try {
      const j = JSON.parse(fs.readFileSync(this.file(clusterId), 'utf8')) as UpdatesInventory
      const at = Date.parse(j?.refreshedAt)
      if (!Array.isArray(j?.nodes) || !Array.isArray(j?.guests) || !Number.isFinite(at) || Date.now() - at > SNAPSHOT_MAX_AGE_MS) return null
      return j
    } catch { return null }
  }
  save(clusterId: string, inv: UpdatesInventory): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      const f = this.file(clusterId), tmp = `${f}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(inv), { mode: 0o600 })
      fs.renameSync(tmp, f)
    } catch { /* a copy that could not be kept only costs the next start a wait */ }
  }
}

export class MemoryInventorySnapshots implements InventorySnapshots {
  byId = new Map<string, UpdatesInventory>()
  load(id: string) { return this.byId.get(id) ?? null }
  save(id: string, inv: UpdatesInventory) { this.byId.set(id, inv) }
}
