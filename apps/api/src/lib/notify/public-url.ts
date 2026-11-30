// =============================================================================
//  HyperProx: the address messages link to
//
//  A notification can carry a one-tap link to HyperProx only if it knows the address people open it at. That used
//  to be an environment variable (HYPERPROX_PUBLIC_URL) and nothing else. It is now also a saved setting
//  (Settings, Notifications), suggested from the address the admin is using at that moment. The environment
//  variable still wins when it is set, so an install that already has one is unchanged.
//
//  The saved value is read once at start-up and on every save, so building a message never waits on the database.
// =============================================================================

import { wizardStore, type WizardStore } from '../catalogue-store'

const ROW = 'notify-public-url'

let saved: string | undefined

/** An address as stored: http or https, a host, no credentials, no path or query, no trailing slash. Null when it is not one. */
export function normalisePublicUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  if (!v || v.length > 300) return null
  let u: URL
  try { u = new URL(v) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password || !u.hostname) return null
  return u.origin
}

/** The saved address, as last read or saved. */
export function savedPublicUrl(): string | undefined { return saved }

/** Tests: forget the cached value. */
export function resetSavedPublicUrl(): void { saved = undefined }

export async function loadSavedPublicUrl(store: WizardStore = wizardStore()): Promise<string | undefined> {
  const r = await store.get(ROW)
  const d = r && r.kind === 'setting' ? (r.data as any) : null
  saved = normalisePublicUrl(d?.url) ?? undefined
  return saved
}

/** Save an address, or clear it with an empty one. Returns what is now saved. */
export async function savePublicUrl(url: string, by: string, store: WizardStore = wizardStore()): Promise<string | undefined> {
  const clean = url.trim() === '' ? null : normalisePublicUrl(url)
  if (url.trim() !== '' && !clean) throw new Error('bad_url')
  await store.put({ id: ROW, kind: 'setting', owner: by.slice(0, 120), data: { url: clean, by: by.slice(0, 120), at: new Date().toISOString() }, expiresAt: null })
  saved = clean ?? undefined
  return saved
}
