// =============================================================================
//  HyperProx — the Catalogue standard as steps of an install
//
//  After an install has finished and answered, the optional points the person left on run as steps of the same job:
//  the update policy, monitoring, a backup, then the plug-in. A step that fails says why and leaves the install
//  standing (a finished install is never undone because a backup job could not be made); the app's Catalogue page
//  shows the point as missing with its "Set this up" button.
// =============================================================================

import type { CatalogueRecipe } from '../catalogue'
import { applicability } from './points'
import { fixPoint, type FixDeps } from './fix'
import type { GuestRef } from './check'
import { OPTIONAL_STEPS, type OptionalStep, type StandardChoices } from './plan'

export interface StepLike { id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; detail?: string }

const ORDER: OptionalStep[] = ['updates', 'monitoring', 'backup', 'plugin']
const LABEL: Record<OptionalStep, string> = {
  updates: 'Put it under the update policy', monitoring: 'Monitor it and alert if it stops', backup: 'Add it to a backup job', plugin: 'Connect its plug-in',
}

/** The steps the plan promises, for the job's list (pending until they run). */
export function standardSteps(recipe: CatalogueRecipe, choices: StandardChoices): StepLike[] {
  const app = applicability(recipe, recipe.info?.plugin ?? null)
  return ORDER.filter(k => choices[k] && app[k].applies).map(k => ({ id: `std-${k}`, label: LABEL[k], status: 'pending' as const }))
}

export async function runStandardSteps(
  recipe: CatalogueRecipe, g: GuestRef, choices: StandardChoices, steps: StepLike[], d: FixDeps, onChange: () => void = () => {},
): Promise<void> {
  const app = applicability(recipe, recipe.info?.plugin ?? null)
  for (const k of ORDER) {
    if (!(OPTIONAL_STEPS as readonly string[]).includes(k)) continue
    let s = steps.find(x => x.id === `std-${k}`)
    if (!choices[k] || !app[k].applies) { if (s) { s.status = 'skipped'; s.detail = app[k].applies ? 'Switched off in the plan.' : app[k].reason } continue }
    if (!s) { s = { id: `std-${k}`, label: LABEL[k], status: 'pending' }; steps.push(s) }
    s.status = 'running'; onChange()
    try { s.detail = await fixPoint(k, g, recipe, d); s.status = 'done' }
    catch (e: any) { s.status = 'failed'; s.detail = `${e?.message ?? e} It can be set up later from the app's Catalogue page.` }
    onChange()
  }
}
