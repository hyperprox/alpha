// =============================================================================
//  HyperProx — Jellyfin hardware transcoding (Intel and AMD graphics, VAAPI)
//
//  Opt-in: the default is none. Picking it makes the preview read the node's graphics, say that the card is shared with
//  every guest already using it and that Jellyfin will run on this node, and fixes what the compose file needs (the
//  device folder and the render group). After the container exists, the node's render device is passed through with the
//  same device lines and read-back the transcoders use; only the NEW container is ever changed. Then Jellyfin's own
//  encoding settings are switched to VAAPI (lib/jellyfin/setup.ts), read back. NVIDIA is not offered for Jellyfin yet:
//  its container needs matching user-space libraries, which only the transcoders' installer makes.
// =============================================================================

import { HARDWARE_SCRIPT, deviceSettings, groupAdd, parseHardware, resolveAccel } from '../transcode/hardware'
import { prepareNoLibraryScript } from '../transcode/media'

export interface JfAccelDeps {
  nodeRun(node: string, script: string, timeoutMs: number): Promise<{ code: number; output: string }>
  fetchConfig(node: string, vmid: number): Promise<Record<string, unknown>>
}

export const JF_NONE = { JF_DRI: '/dev/null', JF_RENDER_GID: '2004', JF_RENDER_DEV: '' }

export async function jellyfinAccelPreview(values: Record<string, string>, node: string, d: Pick<JfAccelDeps, 'nodeRun'>): Promise<{ errors: string[]; warnings: string[]; checks: string[]; options: Record<string, string> }> {
  const out = { errors: [] as string[], warnings: [] as string[], checks: [] as string[], options: { ...values, ...JF_NONE } as Record<string, string> }
  if ((values.JF_ACCEL ?? 'none') !== 'vaapi') { out.options.JF_ACCEL = 'none'; return out }
  const r = await d.nodeRun(node, HARDWARE_SCRIPT, 60_000).catch(() => ({ code: -1, output: '' }))
  if (!r.output) { out.errors.push(`HyperProx could not look at the graphics on ${node}.`); return out }
  const v = resolveAccel('vaapi', parseHardware(node, r.output), node)
  out.errors.push(...v.errors); out.checks.push(...v.checks)
  if (v.errors.length) return out
  const hw = parseHardware(node, r.output)
  out.options.JF_DRI = '/dev/dri'
  out.options.JF_RENDER_GID = String(groupAdd('vaapi', hw)[0])
  out.options.JF_RENDER_DEV = hw.vaapi!.renderNodes[0]
  out.warnings.push(`Jellyfin will run on ${node}, where this card is. The card is shared: every guest already using it, and Jellyfin's transcodes, draw on the same chip.`)
  return out
}

/** Pass the render device to a container that was just made, and read the lines back. Throws with the reason. */
export async function jellyfinAccelPrepare(plan: { node: string; vmid: number }, d: JfAccelDeps): Promise<string> {
  const r = await d.nodeRun(plan.node, HARDWARE_SCRIPT, 60_000)
  const hw = parseHardware(plan.node, r.output)
  const v = resolveAccel('vaapi', hw, plan.node)
  if (v.errors.length) throw new Error(`${plan.node} changed since the preview: ${v.errors.join(' ')}`)
  const extra = deviceSettings('vaapi', hw)
  const run = await d.nodeRun(plan.node, prepareNoLibraryScript({ vmid: plan.vmid, extra }), 5 * 60_000)
  if (run.code !== 0 || !/@@arr prepared/.test(run.output)) throw new Error(`The container could not be given the graphics device on ${plan.node} (exit ${run.code}).`)
  const cfg = await d.fetchConfig(plan.node, plan.vmid)
  const bad = extra.filter(([flag, value]) => String(cfg[flag.replace(/^--/, '')] ?? '').split(',')[0] !== value.split(',')[0]).map(([flag]) => flag.replace(/^--/, ''))
  if (bad.length) throw new Error(`CT ${plan.vmid}'s graphics settings did not read back: ${bad.join(', ')}.`)
  return `graphics device ${hw.vaapi!.renderNodes.join(', ')} passed through (render group ${hw.vaapi!.renderGid})`
}

/** Jellyfin's encoding settings for VAAPI, changing only the fields it needs. */
export function vaapiEncoding(current: Record<string, any>, device: string): Record<string, any> {
  return {
    ...current, HardwareAccelerationType: 'vaapi', VaapiDevice: device, EnableHardwareEncoding: true,
    EnableDecodingColorDepth10Hevc: true, EnableDecodingColorDepth10Vp9: true,
    HardwareDecodingCodecs: ['h264', 'hevc', 'mpeg2video', 'vc1', 'vp9'],
  }
}
