// =============================================================================
//  HyperProx: how long the vault stays unlocked with nobody signed in (the saved setting)
//
//  Settings, About shows it and an owner changes it. Saved in the catalogue's small settings table, read once at
//  start-up and on every save (config.ts keeps the number, so the idle timer never waits on the database). It
//  applies to the very next activity: the timer is set again each time someone does something. The environment
//  variable VAULT_IDLE_LOCK_MINUTES is the fallback until a value is saved.
// =============================================================================

import { wizardStore, type WizardStore } from '../catalogue-store'
import { IDLE_LOCK_MAX, IDLE_LOCK_MIN, setSavedIdleLockMinutes } from './config'

const ROW = 'vault-idle-lock'

/** Whole minutes in range, or null. */
export function parseIdleMinutes(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= IDLE_LOCK_MIN && n <= IDLE_LOCK_MAX ? n : null
}

export async function loadIdleLock(store: WizardStore = wizardStore()): Promise<number | undefined> {
  const r = await store.get(ROW)
  const d = r && r.kind === 'setting' ? (r.data as any) : null
  const n = parseIdleMinutes(d?.minutes) ?? undefined
  setSavedIdleLockMinutes(n)
  return n
}

export async function saveIdleLock(minutes: number, by: string, store: WizardStore = wizardStore()): Promise<void> {
  await store.put({ id: ROW, kind: 'setting', owner: by.slice(0, 120), data: { minutes, by: by.slice(0, 120), at: new Date().toISOString() }, expiresAt: null })
  setSavedIdleLockMinutes(minutes)
}
