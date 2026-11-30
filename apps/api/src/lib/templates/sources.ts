// =============================================================================
//  HyperProx — Catalogue sources: which collections the Catalogue's base systems come from
//  Kept in the same small table as the other settings, so it survives an API restart.
// =============================================================================

import { wizardStore } from '../catalogue-store'
import { normalizeSources, type CatalogueSources } from './model'

const ROW = 'templates-sources'

export async function readSources(): Promise<CatalogueSources> {
  const r = await wizardStore().get(ROW).catch(() => null)
  return normalizeSources(r?.data)
}

export async function saveSources(change: Partial<CatalogueSources>, by: string): Promise<CatalogueSources> {
  const next = normalizeSources({ ...(await readSources()), ...change })
  await wizardStore().put({ id: ROW, kind: 'setting', owner: by.slice(0, 120), data: next, expiresAt: null })
  return next
}
