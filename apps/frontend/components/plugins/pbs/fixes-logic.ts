// What the backup server page's fix buttons decide before they ask: where a backup can start from, and the task log link.

export interface Coverage {
  clusterId: string; cluster: string; storages: Array<{ storage: string; datastore: string; ns: string }>
  noGroup: Array<{ vmid: number; name: string; type: 'vm' | 'ct' }>; notInJob: Array<{ vmid: number; name: string; type: 'vm' | 'ct' }> | null
  nodes?: Record<string, string>; jobs?: Array<{ id: string; storage: string; comment: string }>; error?: string
}

/** Where a backup of this guest can be started from here: the cluster that stores to this datastore and knows the guest. */
export function backupTarget(cov: Coverage[] | undefined, type: string, vmid: number | string, store?: string, ns = ''): { cluster: Coverage; node: string; storage: string } | null {
  const kind = type === 'qemu' ? 'vm' : type === 'lxc' ? 'ct' : type
  for (const c of cov ?? []) {
    const node = c.nodes?.[`${kind}/${Number(vmid)}`]
    const st = c.storages.find(s => (!store || s.datastore === store) && (store === undefined || s.ns === ns))
    if (node && st) return { cluster: c, node, storage: st.storage }
  }
  return null
}

/** The task's own page on the backup server (a failed job or task). Only a person who may see the address gets it. */
export function taskLogUrl(serverUrl: string | undefined): string | null {
  return serverUrl ? `${serverUrl.replace(/\/+$/, '')}/#pbsServerAdministration:tasks` : null
}

