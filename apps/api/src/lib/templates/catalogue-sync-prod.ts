// The Catalogue sync, bound to the real cluster, store and notifications. See catalogue-sync.ts.

import { ProxmoxClient } from '../proxmox-client'
import { wizardStore } from '../catalogue-store'
import { publish as notifyPublish } from '../notify'
import { productionExecutor } from '../updates/executor'
import { isUnlocked, onUnlock } from '../vault/state'
import { requestsCache } from '../plugin-requests'
import { EMPTY_STATE, runSync, startSchedule, type SyncDeps, type SyncState } from './catalogue-sync'

const ROW = 'templates-catalogue-sync'

const pve = () => new ProxmoxClient(process.env.PROXMOX_HOST!, Number(process.env.PROXMOX_PORT ?? 8006), `${process.env.PROXMOX_USER}!${process.env.PROXMOX_TOKEN_ID}`, process.env.PROXMOX_TOKEN_SECRET!)

export async function loadState(): Promise<SyncState> {
  const r = await wizardStore().get(ROW).catch(() => null)
  return r?.data && typeof r.data === 'object' ? { ...EMPTY_STATE, ...r.data } : { ...EMPTY_STATE }
}

let lastNode: string | null = null

async function firstOnline(): Promise<string> {
  // getNodes rejects with ProxmoxAuthError for a refused token, which the sync words for the person.
  const n = ((await pve().getNodes()) ?? []).find(x => x?.status === 'online')
  if (!n?.node) throw new Error('no node is online')
  return lastNode = String(n.node)
}

export function productionSyncDeps(log?: SyncDeps['log']): SyncDeps {
  return {
    load: loadState,
    save: async s => { await wizardStore().put({ id: ROW, kind: 'setting', owner: 'system', data: s, expiresAt: null }) },
    refresh: async () => {
      const r = await productionExecutor().nodeExec(await firstOnline(), 'pveam update', undefined, 120_000)
      if (r.code !== 0) throw new Error(`exit ${r.code}`)
    },
    sources: () => [{ id: 'proxmox', read: async () => (await pve().fetchStrict<any[]>(`/nodes/${encodeURIComponent(await firstOnline())}/aplinfo`)) ?? [] }],
    votes: async () => new Map((await requestsCache.get()).requests.filter(r => r.catalogueId).map(r => [r.catalogueId, r.votes] as [string, number])),
    publish: e => notifyPublish({ ...e }),
    now: () => new Date(),
    unlocked: () => isUnlocked(),
    node: () => lastNode,
    log,
  }
}

/** One run at a time, whether the timer, an unlock or the Check now button asks. */
let running: ReturnType<typeof runSync> | null = null
export function checkNow(log?: SyncDeps['log']): ReturnType<typeof runSync> {
  if (!running) running = runSync(productionSyncDeps(log)).finally(() => { running = null })
  return running
}

export function startCatalogueSync(log?: SyncDeps['log']) {
  const sched = startSchedule({ ...productionSyncDeps(log) })
  // A check that came due while locked runs right after sign-in (a moment later, so the Proxmox token is back in place first).
  onUnlock(() => { const t = setTimeout(() => void sched.tick().catch(() => undefined), 3000); t.unref?.() })
  return sched
}
