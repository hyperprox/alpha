// =============================================================================
//  HyperProx — accepted warnings
//
//  A warning the owner has looked at and chosen to live with (a Ceph pool kept
//  at one copy on purpose, say). It stays visible, greyed and named "accepted by
//  <person>", and no longer counts as something that needs attention. Nothing is
//  accepted unless someone says so: a size-1 pool is a real risk on most clusters.
//  Kept in the catalogue's small settings table, like other single-row settings.
// =============================================================================

import { wizardStore, type WizardStore } from './catalogue-store'

const ROW = 'accepted-warnings'
/** A Ceph health check code (POOL_NO_REDUNDANCY, OSD_NEARFULL...): upper case, digits and underscores. */
export const WARNING_CODE = /^[A-Z][A-Z0-9_]{2,63}$/

export interface AcceptedWarning { by: string; at: string }
export type AcceptedWarnings = Record<string, AcceptedWarning>

export class AcceptedWarningsRefusal extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}

export async function listAccepted(store: WizardStore = wizardStore()): Promise<AcceptedWarnings> {
  const r = await store.get(ROW)
  const d = r && r.kind === 'setting' ? r.data as any : null
  const out: AcceptedWarnings = {}
  if (d && typeof d === 'object') for (const [k, v] of Object.entries(d as Record<string, any>)) {
    if (WARNING_CODE.test(k) && v && typeof v.by === 'string' && typeof v.at === 'string') out[k] = { by: v.by, at: v.at }
  }
  return out
}

const save = (store: WizardStore, by: string, all: AcceptedWarnings) => store.put({ id: ROW, kind: 'setting', owner: by, data: all, expiresAt: null })

export async function acceptWarning(code: string, by: string, store: WizardStore = wizardStore(), now = new Date()): Promise<AcceptedWarnings> {
  if (!WARNING_CODE.test(code)) throw new AcceptedWarningsRefusal(400, 'bad_input', 'That is not a warning code.')
  const all = await listAccepted(store)
  all[code] = { by: by.slice(0, 120), at: now.toISOString() }
  await save(store, by, all)
  return all
}

export async function unacceptWarning(code: string, by: string, store: WizardStore = wizardStore()): Promise<AcceptedWarnings> {
  if (!WARNING_CODE.test(code)) throw new AcceptedWarningsRefusal(400, 'bad_input', 'That is not a warning code.')
  const all = await listAccepted(store)
  delete all[code]
  await save(store, by, all)
  return all
}
