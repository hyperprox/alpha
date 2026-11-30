// =============================================================================
//  HyperProx — the Catalogue standard: making a point hold
//
//  One function per point. Each is audited before it writes (when the audit trail is down, nothing is written), does
//  one change, and is read back with the same check the page shows: a fix that did not make the point hold fails
//  with that check's own words instead of reporting success. Used by the "Set this up" buttons (confirmed on the
//  page, never by an API token) and by the install's optional steps.
// =============================================================================

import type { CatalogueRecipe } from '../catalogue'
import { applyBackup, planBackup, type PveLike } from './backup'
import { checkStandard, type GuestRef, type StandardDeps } from './check'
import { addCheck, checkFor, RULES_FILE, RULES_YAML } from './monitor'
import { POINT_LABEL, type PointId, type PointResult } from './points'

export const FIXABLE: ReadonlySet<PointId> = new Set<PointId>(['address', 'backup', 'monitoring', 'updates', 'plugin'])

export interface FixDeps extends StandardDeps {
  by: string
  audit(action: string, resource: string, details: Record<string, unknown>): Promise<void>
  /** The update policy: add this guest (and its compose folder) under it. Returns the summary line. */
  policyFix(g: GuestRef, recipe: CatalogueRecipe, by: string): Promise<string>
  /** Run the plug-ins' auto-connect pass now. */
  connectPlugins(): Promise<void>
  /** Make sure Prometheus has the default alert rule, and ask it to reload. */
  ensureRules(): Promise<string>
  /** Make the public name (DNS record, proxy host, certificate) for the guest; throws with the step's words. */
  publish(g: GuestRef, recipe: CatalogueRecipe, input: { zone: string; name: string; instanceId: string }, by: string): Promise<string>
}

export class FixRefusal extends Error {}

/** What a fix would do, in words, without doing it (the confirm text on the page). */
export async function describeFix(point: PointId, g: GuestRef, recipe: CatalogueRecipe, d: Pick<FixDeps, 'pve'>): Promise<string> {
  switch (point) {
    case 'backup': {
      const p = await planBackup(d.pve, g.vmid, g.type, g.node)
      if (p.errors.length) throw new FixRefusal(p.errors.join(' '))
      return p.summary
    }
    case 'monitoring': return `Check ${recipe.name} (${g.ip ?? 'no address'}) every minute and alert through your notification channels when it stops answering for five minutes.`
    case 'updates': return `Put guest ${g.vmid} under the update policy${recipe.needsDocker ? ', with its compose folder' : ''}.`
    case 'plugin': return `Connect the ${recipe.info?.plugin ?? 'plug-in'} plug-in to guest ${g.vmid}, with its credentials from the vault.`
    case 'address': return `Make a DNS record, a proxy host and a certificate for ${recipe.name} on guest ${g.vmid}.`
    default: throw new FixRefusal(`${POINT_LABEL[point]} is not something HyperProx can set up by itself here.`)
  }
}

/** Apply one fix, then read it back. Returns what was done. */
export async function fixPoint(
  point: PointId, g: GuestRef, recipe: CatalogueRecipe, d: FixDeps,
  input?: { zone?: string; name?: string; instanceId?: string },
): Promise<string> {
  if (!FIXABLE.has(point)) throw new FixRefusal(`${POINT_LABEL[point]} is not something HyperProx can set up by itself here.`)
  const before = (await checkStandard(recipe, g, d, [point])).find(r => r.id === point)
  if (!before || before.state === 'na') throw new FixRefusal(`${POINT_LABEL[point]} does not apply to ${recipe.name}: ${before?.detail ?? ''}`)
  if (before.state === 'ok') return `${POINT_LABEL[point]} already holds.`
  if (!before.fix) throw new FixRefusal(before.detail)
  await d.audit(`catalogue.standard.${point}`, `${g.type === 'lxc' ? 'ct' : 'vm'}/${g.vmid}`, { recipe: recipe.id, by: d.by, node: g.node })
  let done: string
  switch (point) {
    case 'backup': done = await applyBackup(d.pve, g.vmid, g.type, g.node); break
    case 'monitoring': {
      if (!g.ip) throw new FixRefusal('It has no address yet, so there is nothing to check.')
      await addCheck(checkFor(recipe, { vmid: g.vmid, ip: g.ip, hostname: g.hostname }, d.by))
      done = `${await d.ensureRules()} ${recipe.name} is now checked every minute.`
      break
    }
    case 'updates': done = await d.policyFix(g, recipe, d.by); break
    case 'plugin': await d.connectPlugins(); done = `Asked the plug-ins to connect to guest ${g.vmid}.`; break
    case 'address': {
      if (!input?.zone || !input.instanceId) throw new FixRefusal('Pick a domain, a name and a proxy first.')
      done = await d.publish(g, recipe, { zone: input.zone, name: input.name ?? '', instanceId: input.instanceId }, d.by)
      break
    }
    default: throw new FixRefusal('Not something HyperProx can set up by itself here.')
  }
  const after = (await checkStandard(recipe, g, d, [point])).find(r => r.id === point) as PointResult
  if (after.state !== 'ok') throw new FixRefusal(`${done} But reading it back: ${after.detail}`)
  return done
}

export { RULES_FILE, RULES_YAML }
