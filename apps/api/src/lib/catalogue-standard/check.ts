// =============================================================================
//  HyperProx — the Catalogue standard: does each point hold for one installed guest?
//
//  Read-only. Every answer comes from the cluster as it is now (the guest's config, Proxmox's backup coverage, the
//  vault, the policy file, the plug-in's settings), never from what the install said it did. A thing that cannot be
//  read says "unknown", not "ok".
// =============================================================================

import type { CatalogueRecipe } from '../catalogue'
import { isBackedUp, modeFor, type PveLike } from './backup'
import { applicability, GPU_USE, OPTIONAL_POINTS, POINT_LABEL, POINTS, type FixOffer, type PointId, type PointResult } from './points'

export interface GuestRef { vmid: number; node: string; type: 'lxc' | 'qemu'; ip: string | null; hostname?: string }

export interface StandardDeps {
  pve: PveLike
  /** The public name(s) that reach this guest's app, or null when none; undefined when it could not be read. */
  address(g: GuestRef, recipe: CatalogueRecipe): Promise<{ domains: string[]; url: string | null } | null | undefined>
  /** Is a login for this guest kept in the vault? null when the vault cannot be read (locked). */
  vault(recipe: CatalogueRecipe, g: GuestRef): Promise<boolean | null>
  monitored(vmid: number): Promise<boolean>
  /** The update policy's answer for this guest. */
  policy(g: GuestRef, recipe: CatalogueRecipe): { state: 'ok' | 'missing' | 'unreadable'; detail: string; canFix: boolean }
  /** Is the plug-in connected to this guest? null when that cannot be told. */
  pluginConnected(pluginId: string, g: GuestRef): Promise<boolean | null>
}

const ok = (id: PointId, detail: string): PointResult => ({ id, label: POINT_LABEL[id], state: 'ok', detail })
const na = (id: PointId, detail: string): PointResult => ({ id, label: POINT_LABEL[id], state: 'na', detail })
const unknown = (id: PointId, detail: string): PointResult => ({ id, label: POINT_LABEL[id], state: 'unknown', detail })
const missing = (id: PointId, detail: string, fix?: FixOffer): PointResult => ({ id, label: POINT_LABEL[id], state: 'missing', detail, ...(fix ? { fix } : {}), ...(OPTIONAL_POINTS.has(id) ? { optional: true } : {}) })
const ACTION: FixOffer = { label: 'Set this up', kind: 'action' }

export const pluginOf = (recipe: CatalogueRecipe): string | null => recipe.info?.plugin ?? null

/** The graphics or accelerator devices a guest's config passes through (a container's /dev/dri and /dev/nvidia lines, a VM's PCI devices). */
export function acceleratorDevices(cfg: Record<string, any>): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(cfg)) {
    if (/^dev\d+$/.test(k) && typeof v === 'string' && /\/dev\/(dri|nvidia|kfd)/.test(v)) out.push(v.split(',')[0])
    else if (/^hostpci\d+$/.test(k)) out.push(String(v).split(',')[0])
  }
  return out
}

/** A container's bind mounts that look like a library (anything that is a host path, not a storage volume). */
export function libraryMounts(cfg: Record<string, any>): string[] {
  return Object.keys(cfg).filter(k => /^mp\d+$/.test(k) && typeof cfg[k] === 'string' && cfg[k].startsWith('/'))
    .map(k => String(cfg[k]).split(',').find(p => p.startsWith('mp='))?.slice(3) ?? '').filter(Boolean)
}

export async function checkStandard(recipe: CatalogueRecipe, g: GuestRef, d: StandardDeps, only?: PointId[]): Promise<PointResult[]> {
  const plugin = pluginOf(recipe)
  const app = applicability(recipe, plugin)
  const out: PointResult[] = []
  const cfg = await d.pve.fetchStrict<Record<string, any>>(`/nodes/${encodeURIComponent(g.node)}/${g.type}/${g.vmid}/config`).catch(() => null)
  for (const id of POINTS) {
    if (only && !only.includes(id)) continue
    const a = app[id]
    if (!a.applies) { out.push(na(id, a.reason!)); continue }
    try {
      switch (id) {
        case 'address': {
          const r = await d.address(g, recipe)
          if (r === undefined) out.push(unknown(id, 'The proxy hosts could not be read.'))
          else if (r) out.push(ok(id, r.url ? `Reachable at ${r.url}.` : `Named ${r.domains.join(', ')}.`))
          else out.push(missing(id, 'No proxy host points at it, so it is reachable on your network only.', { label: 'Set this up', kind: 'action', needs: 'name' }))
          break
        }
        case 'vault': {
          const v = await d.vault(recipe, g)
          if (v === null) out.push(unknown(id, 'The vault is locked, so it cannot be checked.'))
          else if (v) out.push(ok(id, 'Its login is in the vault.'))
          else out.push(missing(id, recipe.firstRun.kind === 'setup-url'
            ? 'The first account was made by a person on first open, so HyperProx never saw it. Save it in the vault so it is not kept only in a head.'
            : 'No login for it is in the vault.', recipe.firstRun.kind === 'setup-url' || recipe.firstRun.kind === 'none'
            ? { label: 'Set this up', kind: 'action', needs: 'login' } : { label: 'Set this up', kind: 'link', href: '/settings/secrets' }))
          break
        }
        case 'backup': {
          const b = await isBackedUp(d.pve, g.vmid)
          if (b === null) out.push(unknown(id, 'Proxmox\'s backup coverage could not be read.'))
          else if (b) out.push(ok(id, 'A backup job covers it.'))
          else {
            const m = cfg ? modeFor(g.type, cfg) : null
            out.push(missing(id, `No backup job covers it${m ? `; ${m.mode} mode fits because ${m.why}` : ''}.`, ACTION))
          }
          break
        }
        case 'monitoring':
          out.push(await d.monitored(g.vmid) ? ok(id, 'It is checked every minute, and CatalogueAppDown alerts when it stops answering.') : missing(id, 'Nothing checks that it is answering, so nothing alerts when it stops.', ACTION))
          break
        case 'updates': {
          const p = d.policy(g, recipe)
          if (p.state === 'ok') out.push(ok(id, p.detail))
          else if (p.state === 'unreadable') out.push(unknown(id, p.detail))
          else out.push(missing(id, p.detail, p.canFix ? ACTION : undefined))
          break
        }
        case 'plugin': {
          const c = await d.pluginConnected(plugin!, g)
          if (c === null) out.push(unknown(id, 'The plug-in\'s settings could not be read.'))
          else if (c) out.push(ok(id, `The ${plugin} plug-in is connected to it.`))
          else out.push(missing(id, `The ${plugin} plug-in exists but is not connected to this guest.`, ACTION))
          break
        }
        case 'accelerator': {
          if (!cfg) { out.push(unknown(id, 'The guest\'s config could not be read.')); break }
          const dev = acceleratorDevices(cfg)
          const use = (GPU_USE[recipe.id] ?? []).join(' and ')
          out.push(dev.length ? ok(id, `A graphics device is attached (${dev.join(', ')}) for ${use}.`)
            : missing(id, `None attached, which is the default. It could use one for ${use}; adding one shares that card with every other guest using it.`, { label: 'Set this up', kind: 'link', href: '/infrastructure' }))
          break
        }
        case 'media': {
          if (!cfg) { out.push(unknown(id, 'The guest\'s config could not be read.')); break }
          const m = libraryMounts(cfg)
          if (m.length) out.push(ok(id, `Media folder${m.length > 1 ? 's' : ''} mounted: ${m.join(', ')}.`))
          else out.push(missing(id, 'No media folder is mounted into it, so it has no library to read.', { label: 'Set this up', kind: 'link', href: `/infrastructure` }))
          break
        }
      }
    } catch (e: any) { out.push(unknown(id, `Could not be checked: ${e?.message ?? e}`)) }
  }
  return out
}

/** The one-line count for a list: how many points hold of those that apply. */
export function summarise(rows: PointResult[]): { ok: number; applies: number; missing: number; unknown: number } {
  const applies = rows.filter(r => r.state !== 'na' && !r.optional && !OPTIONAL_POINTS.has(r.id))
  return { ok: applies.filter(r => r.state === 'ok').length, applies: applies.length, missing: applies.filter(r => r.state === 'missing').length, unknown: applies.filter(r => r.state === 'unknown').length }
}
