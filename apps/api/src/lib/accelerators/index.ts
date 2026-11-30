// =============================================================================
//  HyperProx — Graphics and accelerators in the Catalogue
//
//  A node's graphics, read the way the transcoders already read them (lib/transcode/hardware.ts), with what already uses
//  each one: the containers whose config passes its device files through. Nothing here changes a guest. A new install
//  that picks a card is placed on that card's node by the person (the preview says so), gets the device lines of the
//  same mechanism the transcoders use, and the app is configured to use it. Sharing a card is said out loud: every other
//  guest using it feels the load.
// =============================================================================

import { HARDWARE_SCRIPT, parseHardware, type NodeHardware } from '../transcode/hardware'

export type GpuUse = 'transcoding' | 'inference' | 'detection'

export interface Accelerator {
  id: string
  kind: 'vaapi' | 'nvidia'
  names: string[]
  /** The loaded driver (NVIDIA): a container's libraries must equal it exactly. */
  driver?: string
  /** The device files a container would be given. */
  devices: string[]
  sharableByLxc: boolean
  /** Guests whose config already passes one of these device files through. */
  usedBy: Array<{ vmid: number; name: string }>
  /** Per use, what the person should know before choosing this card for it. */
  notes: string[]
}

export interface NodeAccelerators { node: string; accelerators: Accelerator[]; error?: string }

export interface GuestConfigLike { vmid: number; name: string; config: Record<string, any> }

/** Which of a card's device files this guest config passes through. */
export function usesDevice(config: Record<string, any>, devices: string[]): boolean {
  return Object.entries(config).some(([k, v]) => /^dev\d+$/.test(k) && typeof v === 'string' && devices.includes(v.split(',')[0]))
}

export function describe(h: NodeHardware, guests: GuestConfigLike[], use?: GpuUse): Accelerator[] {
  const out: Accelerator[] = []
  if (h.vaapi) {
    const devices = h.vaapi.renderNodes
    out.push({
      id: 'vaapi', kind: 'vaapi', names: h.vaapi.names, devices, sharableByLxc: true,
      usedBy: guests.filter(g => usesDevice(g.config, devices)).map(g => ({ vmid: g.vmid, name: g.name })),
      notes: [
        ...(use === 'transcoding' || !use ? ['Intel and AMD graphics encode and decode H.264 and, on newer chips, HEVC. The newest codecs (AV1) depend on the chip generation.'] : []),
        ...(use === 'inference' ? ['Integrated graphics are not used for AI models here: they run on the CPU.'] : []),
      ],
    })
  }
  if (h.nvidia) {
    const first = h.nvidia.nodes.find(p => /^\/dev\/nvidia\d{1,2}$/.test(p))
    const devices = ['/dev/nvidiactl', '/dev/nvidia-uvm', ...(first ? [first] : [])].filter(p => h.nvidia!.nodes.includes(p))
    out.push({
      id: 'nvidia', kind: 'nvidia', names: h.nvidia.names, driver: h.nvidia.driver, devices, sharableByLxc: true,
      usedBy: guests.filter(g => usesDevice(g.config, devices)).map(g => ({ vmid: g.vmid, name: g.name })),
      notes: [
        `The container gets NVIDIA's user-space libraries at exactly the node's driver, ${h.nvidia.driver}. If that driver changes, the container's copy must be updated to match.`,
        'Free video memory is not read here; check nvidia-smi on the node before loading a large model.',
      ],
    })
  }
  return out
}

export interface AccelDeps {
  nodeRun(node: string, script: string, timeoutMs: number): Promise<{ code: number; output: string }>
  nodes(): Promise<string[]>
  /** Every guest's config on a node (read-only), to see what already uses a card. */
  guests(node: string): Promise<GuestConfigLike[]>
}

/** Every node's graphics, one node at a time. A node that cannot be read says so and offers nothing. */
export async function listAccelerators(d: AccelDeps, use?: GpuUse): Promise<NodeAccelerators[]> {
  const out: NodeAccelerators[] = []
  for (const node of await d.nodes()) {
    try {
      const r = await d.nodeRun(node, HARDWARE_SCRIPT, 60_000)
      if (!r.output) throw new Error('the probe gave no answer')
      out.push({ node, accelerators: describe(parseHardware(node, r.output), await d.guests(node).catch(() => []), use) })
    } catch (e: any) { out.push({ node, accelerators: [], error: `Could not look at ${node}: ${e?.message ?? e}` }) }
  }
  return out
}
