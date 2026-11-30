// The containers a Catalogue detect result found running one kind of proxy, for the Add a proxy picker.

export interface DetectedGuest { node: string; vmid: number; name: string; url?: string }
/** The containers (not VMs) a detect result found for one kind of app, once each, with the address it answered on. */
export function detectedGuests(list: Array<{ guest: { vmid: number; name: string; node: string; type: string } | null; target: string; publicUrl: string | null; url?: string }>): DetectedGuest[] {
  const seen = new Map<string, DetectedGuest>()
  for (const r of list) {
    if (!r.guest || r.guest.type !== 'lxc') continue
    const k = `${r.guest.node}/${r.guest.vmid}`
    if (!seen.has(k)) seen.set(k, { node: r.guest.node, vmid: r.guest.vmid, name: r.guest.name, url: r.url ?? r.publicUrl ?? undefined })
  }
  return [...seen.values()]
}
