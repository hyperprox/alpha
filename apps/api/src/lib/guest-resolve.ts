// =============================================================================
//  HyperProx — which guest runs a plug-in's service
//
//  One resolver for every plug-in that has to enter the machine its app runs in (Ollama, Authelia, Authentik, LLDAP,
//  the Arr Stack's VPN). It starts from the address the plug-in is configured with and looks, in this order:
//
//    1. the guest a person picked for this plug-in (remembered; a pick always wins);
//    2. a loopback address (127.0.0.1, localhost): the app runs beside HyperProx, in HyperProx's own guest;
//    3. the address in a guest's saved network config, then the address a running guest reports (a container's
//       interfaces, a VM's guest agent): this finds DHCP guests and Docker-in-LXC alike, since Docker publishes
//       the port on the container's own address;
//    4. a host name: its DNS answer (then step 3), then a guest of that name;
//    5. when the home cluster has no such guest, the remote clusters HyperProx manages, the same way.
//
//  Two guests with one address are never guessed between: nothing is returned, the choices are, and the plug-in asks.
//  Everything here is read-only. The remembered pick is the only thing written (by `rememberGuest`).
// =============================================================================

import os from 'node:os'
import { lookup } from 'node:dns/promises'
import { homePve, remotePve } from './pve-env'
import { listGuests, type ClusterGuest } from './pve/guests'
import { configAddresses, liveAddresses } from './wizard-placement'
import { guestIdentity, localIdentity } from './remote/self'
import { wizardStore } from './catalogue-store'
import { getCluster, listClusters, HOME_ID } from './clusters/registry'

export type FoundHow = 'picked' | 'self' | 'config' | 'live' | 'name'

export interface GuestChoice { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; running: boolean; cluster: string | null }
export interface Resolution {
  guest: ClusterGuest | null
  /** The remote cluster the guest is in; null for the home cluster. */
  cluster: string | null
  how: FoundHow | null
  /** Why nothing was found, in words a person can read. */
  why: string | null
}

export interface ClusterAccess {
  id: string
  guests(): Promise<ClusterGuest[]>
  config(g: ClusterGuest): Promise<Record<string, unknown> | null>
  live(g: ClusterGuest): Promise<unknown>
}

export interface ResolveDeps {
  clusters(): ClusterAccess[]
  dns(host: string): Promise<string | null>
  /** The pick remembered for this plug-in: guest id and the cluster it is in. */
  picked(plugin: string): Promise<{ vmid: number; cluster: string | null } | null>
  /** HyperProx's own guest, or null when it cannot be told. */
  self(c: ClusterAccess): Promise<number | null>
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
export const isLoopback = (h: string) => h === 'localhost' || h === '::1' || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h)
const PICK = (plugin: string) => `guest-pick:${plugin}`
const TTL_MS = 5 * 60_000

const choiceOf = (g: ClusterGuest, cluster: string | null): GuestChoice => ({ vmid: g.vmid, name: g.name, node: g.node, type: g.type, running: g.running, cluster })

// --- Production access ---------------------------------------------------------------------------------------------

const enc = encodeURIComponent
function access(id: string, pve: Pick<ReturnType<typeof homePve>, 'fetchStrict' | 'getVMConfig'>): ClusterAccess {
  return {
    id,
    guests: () => listGuests(pve as any),
    config: g => pve.getVMConfig(g.node, g.vmid, g.type).then(c => c as Record<string, unknown>).catch(() => null),
    live: g => pve.fetchStrict<unknown>(g.type === 'lxc' ? `/nodes/${enc(g.node)}/lxc/${g.vmid}/interfaces` : `/nodes/${enc(g.node)}/qemu/${g.vmid}/agent/network-get-interfaces`, 'GET', undefined, 8000).catch(() => null),
  }
}

function productionClusters(): ClusterAccess[] {
  const out: ClusterAccess[] = [access(HOME_ID, homePve())]
  for (const c of listClusters()) {
    if (c.kind !== 'remote' || !c.cert.fingerprint) continue
    try { out.push(access(c.id, remotePve({ id: c.id, name: c.name, address: c.address, port: c.port, certFingerprint: c.cert.fingerprint }))) } catch { /* locked or no token: that cluster is not searched */ }
  }
  return out
}

/** This guest: the one running container named like this machine, else the one whose MAC or fixed address is this machine's. */
export async function ownGuest(c: ClusterAccess, hostname = os.hostname(), local = localIdentity()): Promise<number | null> {
  const guests = (await c.guests()).filter(g => g.running && !g.template)
  const named = guests.filter(g => g.type === 'lxc' && g.name === hostname)
  if (named.length === 1) return named[0].vmid
  const ids = await Promise.all(guests.map(async g => ({ g, id: guestIdentity((await c.config(g)) ?? {}) })))
  const macs = new Set(local.macs.map(m => m.toLowerCase()))
  const byMac = ids.filter(x => x.id.macs.some(m => macs.has(m)))
  if (byMac.length) return byMac.length === 1 ? byMac[0].g.vmid : null
  const ips = new Set(local.ips)
  const byIp = ids.filter(x => x.id.ips.some(i => ips.has(i)))
  return byIp.length === 1 ? byIp[0].g.vmid : null
}

const productionDeps: ResolveDeps = {
  clusters: productionClusters,
  dns: async host => (await lookup(host, { family: 4 }).catch(() => null))?.address ?? null,
  async picked(plugin) {
    const r = await wizardStore().get(PICK(plugin)).catch(() => null)
    const d = r && r.kind === 'setting' ? r.data as { vmid?: unknown; cluster?: unknown } : null
    return d && Number.isInteger(d.vmid) ? { vmid: d.vmid as number, cluster: typeof d.cluster === 'string' ? d.cluster : null } : null
  },
  self: ownGuest,
}

// --- The resolver --------------------------------------------------------------------------------------------------

const cache = new Map<string, { at: number; r: Resolution }>()
export function forgetGuestResolution(): void { cache.clear() }

/** Remember (or, with null, forget) the guest a person picked for a plug-in. */
export async function rememberGuest(plugin: string, pick: { vmid: number; cluster: string | null } | null): Promise<void> {
  if (pick) await wizardStore().put({ id: PICK(plugin), kind: 'setting', owner: 'system', data: { vmid: pick.vmid, cluster: pick.cluster }, expiresAt: null })
  else await wizardStore().delete(PICK(plugin))
  forgetGuestResolution()
}

/** The running guests of one cluster that have `ip`: by saved config first, and only when none, by what they report. */
async function byAddress(c: ClusterAccess, ip: string): Promise<{ hits: ClusterGuest[]; how: 'config' | 'live' }> {
  const guests = (await c.guests()).filter(g => g.running && !g.template)
  const all = await Promise.all(guests.map(async g => ({ g, a: await c.config(g).then(cfg => configAddresses(cfg)) })))
  const cfgHits = all.filter(x => x.a.includes(ip)).map(x => x.g)
  if (cfgHits.length) return { hits: cfgHits, how: 'config' }
  // A container answers through its interfaces, a VM through its guest agent (none: it reports nothing).
  const live = await Promise.all(guests.map(async g => ({ g, a: liveAddresses(await c.live(g)) })))
  return { hits: live.filter(x => x.a.includes(ip)).map(x => x.g), how: 'live' }
}

export async function resolveGuest(addr: string, plugin: string, deps: ResolveDeps = productionDeps, now = Date.now()): Promise<Resolution> {
  const key = `${plugin}|${addr}`
  const hit = cache.get(key)
  if (deps === productionDeps && hit && now - hit.at < TTL_MS) return hit.r
  const r = await resolveUncached(addr, plugin, deps)
  if (deps === productionDeps && r.guest) cache.set(key, { at: now, r })
  return r
}

async function resolveUncached(addr: string, plugin: string, deps: ResolveDeps): Promise<Resolution> {
  const none = (why: string): Resolution => ({ guest: null, cluster: null, how: null, why })
  const clusters = deps.clusters()
  const home = clusters.find(c => c.id === HOME_ID) ?? clusters[0]
  const found = (guest: ClusterGuest, c: ClusterAccess, how: FoundHow): Resolution => ({ guest, cluster: c.id === HOME_ID ? null : c.id, how, why: null })

  // 1. A person's pick, while the guest it names still exists.
  const pick = await deps.picked(plugin).catch(() => null)
  if (pick) {
    const c = clusters.find(x => x.id === (pick.cluster ?? HOME_ID))
    const g = c ? (await c.guests().catch(() => [])).find(x => x.vmid === pick.vmid && !x.template) : undefined
    if (c && g) return found(g, c, 'picked')
  }

  let host = ''
  try { host = new URL(addr).hostname.toLowerCase() } catch { return none('The address is not a web address.') }

  // 2. Beside HyperProx.
  if (isLoopback(host)) {
    const id = home ? await deps.self(home).catch(() => null) : null
    const g = id != null && home ? (await home.guests()).find(x => x.vmid === id) : undefined
    return g && home ? found(g, home, 'self') : none('The address points at this machine, but HyperProx could not tell which guest it runs in.')
  }

  // 3. and 4. An address, or a name that has one.
  const ip = IPV4.test(host) ? host : await deps.dns(host).catch(() => null)
  const order = [home, ...clusters.filter(c => c !== home)].filter(Boolean) as ClusterAccess[]
  if (ip) {
    for (const c of order) {
      const { hits, how } = await byAddress(c, ip).catch(() => ({ hits: [] as ClusterGuest[], how: 'config' as const }))
      if (hits.length === 1) return found(hits[0], c, how)
      if (hits.length > 1) return none(`${hits.length} running guests have the address ${ip} (${hits.map(h => h.name).join(', ')}), so HyperProx will not guess between them.`)
    }
  }
  if (!IPV4.test(host)) {
    const label = host.split('.')[0]
    for (const c of order) {
      const named = (await c.guests().catch(() => [])).filter(g => g.running && !g.template && g.name.toLowerCase() === label)
      if (named.length === 1) return found(named[0], c, 'name')
    }
  }
  return none(ip ? `No running guest has the address ${ip}.` : `The name ${host} did not resolve to an address.`)
}

/** Every guest a person may pick from, running ones first. Home cluster first, then the remotes. */
export async function guestChoices(deps: ResolveDeps = productionDeps): Promise<GuestChoice[]> {
  const out: GuestChoice[] = []
  for (const c of deps.clusters()) {
    for (const g of await c.guests().catch(() => [])) if (!g.template) out.push(choiceOf(g, c.id === HOME_ID ? null : c.id))
  }
  return out.sort((a, b) => Number(!!a.cluster) - Number(!!b.cluster) || Number(b.running) - Number(a.running) || a.vmid - b.vmid)
}

/** Check a pick names a real guest before it is remembered. */
export async function validatePick(vmid: unknown, cluster: unknown, deps: ResolveDeps = productionDeps): Promise<{ vmid: number; cluster: string | null; name: string } | null> {
  if (!Number.isInteger(vmid)) return null
  const id = typeof cluster === 'string' && cluster && cluster !== HOME_ID ? cluster : HOME_ID
  if (id !== HOME_ID && !getCluster(id) && deps === productionDeps) return null
  const c = deps.clusters().find(x => x.id === id)
  const g = c ? (await c.guests().catch(() => [])).find(x => x.vmid === vmid && !x.template) : undefined
  return g ? { vmid: g.vmid, cluster: id === HOME_ID ? null : id, name: g.name } : null
}
