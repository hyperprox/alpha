// The Catalogue sync, bound to the real cluster, store and notifications. See catalogue-sync.ts.

import { ProxmoxClient } from '../proxmox-client'
import { wizardStore } from '../catalogue-store'
import { publish as notifyPublish } from '../notify'
import { productionExecutor } from '../updates/executor'
import { requestsCache } from '../plugin-requests'
import { EMPTY_STATE, startSchedule, type SyncDeps, type SyncState } from './catalogue-sync'

const ROW = 'templates-catalogue-sync'

const pve = () => new ProxmoxClient(process.env.PROXMOX_HOST!, Number(process.env.PROXMOX_PORT ?? 8006), `${process.env.PROXMOX_USER}!${process.env.PROXMOX_TOKEN_ID}`, process.env.PROXMOX_TOKEN_SECRET!)

export async function loadState(): Promise<SyncState> {
  const r = await wizardStore().get(ROW).catch(() => null)
  return r?.data && typeof r.data === 'object' ? { ...EMPTY_STATE, ...r.data } : { ...EMPTY_STATE }
}

async function firstOnline(): Promise<string> {
  const n = ((await pve().fetchStrict<any[]>('/nodes')) ?? []).find(x => x?.status === 'online')
  if (!n?.node) throw new Error('no node is online')
  return String(n.node)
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
    log,
  }
}

export const startCatalogueSync = (log?: SyncDeps['log']) => startSchedule(productionSyncDeps(log))
