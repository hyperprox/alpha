// =============================================================================
//  HyperProx — "Which container runs it?": the pure parts of the picker (tested on their own)
// =============================================================================

export interface GuestChoice { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; running: boolean; cluster: string | null }
export interface FoundGuest { vmid: number; name: string; node: string; type: 'lxc' | 'qemu'; cluster: string | null; how: 'picked' | 'self' | 'config' | 'live' | 'name' | null }
export interface GuestView { found: FoundGuest | null; why: string | null; choices: GuestChoice[] }

export const PICK_PLUGINS = ['ollama', 'authelia', 'arrstack'] as const
export type PickPlugin = typeof PICK_PLUGINS[number]

/** One option's text: "700 arrstack (container, titan7)". Another cluster's guests say so. */
export function choiceLabel(c: GuestChoice, clusterName?: (id: string) => string): string {
  const kind = c.type === 'lxc' ? 'container' : 'VM'
  const where = c.cluster ? `${clusterName ? clusterName(c.cluster) : c.cluster}, ${c.node}` : c.node
  return `${c.vmid} ${c.name} (${kind}, ${where}${c.running ? '' : ', stopped'})`
}

/** The select's value for a choice, and back: "vmid" for the home cluster, "cluster/vmid" for another. */
export const choiceValue = (c: Pick<GuestChoice, 'vmid' | 'cluster'>): string => (c.cluster ? `${c.cluster}/${c.vmid}` : String(c.vmid))
export function parseChoice(v: string): { vmid: number; cluster: string | null } | null {
  const m = /^(?:([a-z0-9][a-z0-9-]{0,40})\/)?(\d{1,9})$/.exec(v)
  return m ? { vmid: Number(m[2]), cluster: m[1] ?? null } : null
}

/** How it was found, in words (shown beside the container's name). */
export function howWords(how: FoundGuest['how']): string {
  switch (how) {
    case 'picked': return 'you picked it'
    case 'self': return 'it runs beside HyperProx'
    case 'config': return 'found by its address'
    case 'live': return 'found by the address it reports'
    case 'name': return 'found by its name'
    default: return ''
  }
}

/** Running guests first, stopped ones after, each in id order. */
export const orderedChoices = (cs: GuestChoice[]): GuestChoice[] => [...cs].sort((a, b) => Number(!!a.cluster) - Number(!!b.cluster) || Number(b.running) - Number(a.running) || a.vmid - b.vmid)
