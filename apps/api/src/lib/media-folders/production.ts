import { wizardStore } from '../catalogue-store'
import { auditCredentialUse } from '../audit'
import { pbsSetupNodeRunner } from '../pbs/setup-deps'
import { SETTING_ID } from './logic'
import type { MediaDeps } from './service'

export function realMediaDeps(): MediaDeps {
  return {
    nodeRun: pbsSetupNodeRunner,
    nodes: async () => {
      const { pveFromEnv } = await import('../pve-env')
      const st = await pveFromEnv().fetchStrict<any[]>('/cluster/status')
      return (st ?? []).filter((r: any) => r?.type === 'node' && r.name).map((r: any) => String(r.name))
    },
    load: async () => (await wizardStore().get(SETTING_ID))?.data ?? null,
    save: async (data, who) => wizardStore().put({ id: SETTING_ID, kind: 'setting', owner: who, data, expiresAt: null }),
    audit: (action, resource, details) => auditCredentialUse(action, resource, details),
    now: () => new Date(),
  }
}
