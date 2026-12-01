// =============================================================================
//  HyperProx — the guest a plug-in runs in: its address, and the view the page shows
//
//  Shared by the plug-ins that enter a machine (Ollama, Authelia, the Arr Stack's VPN) and by the route that lets a
//  person pick one (routes/plugin-guest.ts). The finding itself is lib/guest-resolve.ts.
// =============================================================================

import { getSettings } from './plugin-host'
import { guestChoices, resolveGuest, type GuestChoice, type Resolution } from './guest-resolve'
import { ollamaAddress } from './ollama'

export const GUEST_PLUGINS = ['ollama', 'authelia', 'arrstack'] as const
export type GuestPlugin = typeof GUEST_PLUGINS[number]

/** The address a plug-in is configured with, as a web address; null when it has none. */
export async function addressOf(plugin: GuestPlugin): Promise<string | null> {
  if (plugin === 'ollama') return ollamaAddress()
  const s = await getSettings(plugin).catch(() => ({} as Record<string, string>))
  const raw = plugin === 'authelia' ? (s.host ? `http://${s.host.trim()}` : s.url) : (s.qbit_url || s.sonarr_url)
  if (!raw) return null
  const u = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `http://${raw.trim()}`
  try { new URL(u); return u } catch { return null }
}

export interface GuestViewBody { found: { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; cluster: string | null; how: Resolution['how'] } | null; why: string | null; choices: GuestChoice[] }

export async function guestViewOf(plugin: GuestPlugin): Promise<GuestViewBody> {
  const addr = await addressOf(plugin)
  const r = addr ? await resolveGuest(addr, plugin).catch(() => null) : null
  const found = r?.guest ? { vmid: r.guest.vmid, name: r.guest.name, node: r.guest.node, type: r.guest.type, cluster: r.cluster, how: r.how } : null
  return { found, why: found ? null : (r?.why ?? (addr ? null : 'No address is set up for it yet.')), choices: await guestChoices().catch(() => []) }
}

