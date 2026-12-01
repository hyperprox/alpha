// =============================================================================
//  HyperProx — the Catalogue standard in the install plan
//
//  Before anything is made, the plan lists the seven points with what the install will do about each, and which the
//  person can switch off. Pure: the same words are shown on the review screen and checked by the API.
// =============================================================================

import type { CatalogueRecipe } from '../catalogue'
import { applicability, POINTS, POINT_LABEL, type PointId } from './points'
import { MEDIA_RECIPES } from './points'

/** The steps the person may switch off; everything else is made by the install itself or cannot be. */
export const OPTIONAL_STEPS = ['backup', 'monitoring', 'updates', 'plugin'] as const
export type OptionalStep = typeof OPTIONAL_STEPS[number]
export type StandardChoices = Record<OptionalStep, boolean>

export const DEFAULT_CHOICES: StandardChoices = { backup: true, monitoring: true, updates: true, plugin: true }

/** Checked from a request: anything but an object of booleans is the defaults. */
export function checkChoices(raw: unknown): StandardChoices {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...DEFAULT_CHOICES }
  for (const k of OPTIONAL_STEPS) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean
  return out
}

export type PlanState = 'will' | 'later' | 'na'
export interface PlanItem { id: PointId; label: string; state: PlanState; detail: string }

/** Recipes whose install makes a login and keeps it in the vault. */
const MAKES_LOGIN = (r: CatalogueRecipe) => r.firstRun.kind === 'env-admin' || r.stack === 'arr' || r.registersProxy !== undefined
  || ['pbs', 'ghost', 'haproxy', 'k3s', 'immich', 'openwebui', 'ssoapp', 'fwdproxy', 'jellyfin'].includes(r.setup ?? '')

/** The recipes whose own install already mounts a library (their own step, not the standard's). */
const OWN_LIBRARY = (r: CatalogueRecipe) => r.stack === 'arr' || r.stack === 'transcode' || r.setup === 'immich'

export function planStandard(recipe: CatalogueRecipe, plan: { publish: boolean; mediaFolders: boolean; bindMounts?: boolean; accelerator?: boolean }, choices: StandardChoices): PlanItem[] {
  const app = applicability(recipe, recipe.info?.plugin ?? null)
  const item = (id: PointId, state: PlanState, detail: string): PlanItem => ({ id, label: POINT_LABEL[id], state, detail })
  const later = 'Not part of this install: set it up from the Catalogue after.'
  return POINTS.map((id): PlanItem => {
    const a = app[id]
    if (!a.applies) return item(id, 'na', a.reason!)
    switch (id) {
      case 'address': return plan.publish ? item(id, 'will', 'The DNS record, proxy host and certificate are made, and the public address is checked.') : item(id, 'later', `${later} (Pick a name above to do it now.)`)
      case 'vault': return MAKES_LOGIN(recipe) ? item(id, 'will', 'A generated login is kept in the vault before the install runs.') : item(id, 'later', 'The first account is made by you on first open. Save it in the vault afterwards.')
      case 'backup': return choices.backup ? item(id, 'will', `Added to a backup job${plan.bindMounts || OWN_LIBRARY(recipe) || plan.mediaFolders ? ' that pauses it briefly (it has a bind mount, which cannot be snapshotted)' : ''}.`) : item(id, 'later', later)
      case 'monitoring': return choices.monitoring ? item(id, 'will', 'Checked every minute, with the CatalogueAppDown alert.') : item(id, 'later', later)
      case 'updates': return choices.updates ? item(id, 'will', 'Put under the update policy.') : item(id, 'later', later)
      case 'plugin': return choices.plugin ? item(id, 'will', 'The plug-in is connected with credentials from the vault.') : item(id, 'later', later)
      case 'accelerator': return plan.accelerator ? item(id, 'will', 'The graphics card is passed to the guest as you chose; it is shared with the guests already using it.') : item(id, 'later', 'Optional, and none by default. Add a graphics card from the guest\'s GPU settings after the install; it is shared with the guests already using it.')
      case 'media': return OWN_LIBRARY(recipe) ? item(id, 'will', 'Its own library step mounts your media.') : plan.mediaFolders ? item(id, 'will', 'The folders you picked are mounted and become its libraries.') : MEDIA_RECIPES.has(recipe.id) ? item(id, 'later', 'Pick media folders in the wizard, or add a mount afterwards.') : item(id, 'na', 'Not a media app.')
    }
  })
}
