// =============================================================================
//  HyperProx — Jellyfin: the chores after the install
//
//  A fresh Jellyfin shows a first-run wizard to whoever opens it first. The install finishes that wizard itself over the
//  container's own address, with an administrator it generated (already in the vault), creates one library per media
//  folder the person chose (by type: Movies, TV, Music, Photos, Other), makes an API key for HyperProx, keeps it in the
//  vault as the Jellyfin plug-in's setting, and proves the key by using it. The sign-in token is used for those
//  requests only and is never kept. Every request goes to one address through an injected http, so tests stand in
//  for Jellyfin.
// =============================================================================

import type { Http, StepRef } from '../arr/setup'
import type { AppLibrary } from '../media-folders/logic'
import { vaapiEncoding } from '../accelerators/jf-accel'

export const JELLYFIN_PORT = 8096
export const jellyfinUrl = (ip: string) => `http://${ip}:${JELLYFIN_PORT}`

export const JELLYFIN_SETUP_STEPS = [
  { id: 'jellyfin-ready', label: 'Wait for Jellyfin to answer' },
  { id: 'jellyfin-admin', label: 'Finish its first-run setup with a generated administrator' },
  { id: 'jellyfin-libraries', label: 'Create the libraries for your media folders' },
  { id: 'jellyfin-accel', label: 'Turn on hardware transcoding' },
  { id: 'jellyfin-key', label: 'Make HyperProx\'s API key and connect the Jellyfin plug-in' },
] as const

export interface JellyfinSetupInput {
  ip: string
  admin: { user: string; password: string }
  /** From the checked plan, never from a request. Paths are inside the container. */
  libraries: AppLibrary[]
  /** Passed through to the container by the install: Jellyfin is told to use it (VAAPI), and the setting is read back. */
  accel?: { device: string }
  vault: { category: string; provider: string }
  /** `node:container-id`, kept as the plug-in's "Where it runs" so a fix can restart it. */
  guest?: string
}

export interface JellyfinSetupDeps {
  http: Http
  wait(ms: number): Promise<unknown>
  saveSecrets(category: string, provider: string, values: Record<string, string>): Promise<void>
  savePluginSettings(id: string, values: Record<string, string>): Promise<void>
  pluginSettings(id: string): Promise<Record<string, string>>
}

const j = (body: string): any => { try { return JSON.parse(body) } catch { return null } }
const CLIENT = 'MediaBrowser Client="HyperProx", Device="HyperProx", DeviceId="hyperprox-setup", Version="1"'
export const tokenHeader = (token: string) => ({ authorization: `${CLIENT}, Token="${token}"` })

/** Jellyfin's collection type for a library, or undefined for "mixed" (Jellyfin takes none for that). */
export const collectionType = (t: string): string | undefined => (t === 'mixed' ? undefined : t)

export async function waitForJellyfin(ip: string, d: Pick<JellyfinSetupDeps, 'http' | 'wait'>, tries = 60): Promise<{ wizardDone: boolean } | null> {
  for (let n = 0; n < tries; n++) {
    const r = await d.http({ method: 'GET', url: `${jellyfinUrl(ip)}/System/Info/Public`, timeoutMs: 5000 }).catch(() => null)
    const info = r?.status === 200 ? j(r.body) : null
    if (info && /jellyfin/i.test(String(info.ProductName ?? 'jellyfin'))) return { wizardDone: info.StartupWizardCompleted === true }
    await d.wait(5000)
  }
  return null
}

export async function runJellyfinSetup(i: JellyfinSetupInput, step: (id: string) => StepRef, d: JellyfinSetupDeps): Promise<{ url: string; libraries: number; connected: boolean }> {
  const base = jellyfinUrl(i.ip)
  const s1 = step('jellyfin-ready')
  const ready = await waitForJellyfin(i.ip, d)
  if (!ready) throw new Error('Jellyfin did not answer within five minutes. Check its container from the console (docker compose ps).')
  s1.status = 'done'; s1.detail = 'Jellyfin answers.'

  // The first-run wizard. Refused once it has been completed, so this can never replace an existing administrator.
  const s2 = step('jellyfin-admin')
  if (ready.wizardDone) throw new Error('Jellyfin\'s first-run setup was already completed, so HyperProx did not make an administrator. Something opened it before the install finished: sign in to it, or remove this install and start again.')
  const post = async (path: string, json: unknown) => d.http({ method: 'POST', url: `${base}${path}`, json, timeoutMs: 30_000 })
  // Jellyfin creates its default user when the wizard's user page is first read.
  await d.http({ method: 'GET', url: `${base}/Startup/User`, timeoutMs: 15_000 })
  for (const [path, body] of [
    ['/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' }],
    ['/Startup/User', { Name: i.admin.user, Password: i.admin.password }],
    ['/Startup/RemoteAccess', { EnableRemoteAccess: true, EnableAutomaticPortMapping: false }],
    ['/Startup/Complete', {}],
  ] as const) {
    const r = await post(path, body)
    if (r.status !== 200 && r.status !== 204) throw new Error(`Jellyfin refused its first-run step ${path} (it answered ${r.status}).`)
  }
  const login = await d.http({ method: 'POST', url: `${base}/Users/AuthenticateByName`, headers: { authorization: CLIENT }, json: { Username: i.admin.user, Pw: i.admin.password }, timeoutMs: 30_000 })
  const token = login.status === 200 ? j(login.body)?.AccessToken : null
  if (typeof token !== 'string' || !token) throw new Error(`The new administrator could not sign in (Jellyfin answered ${login.status}).`)
  s2.status = 'done'; s2.detail = `${i.admin.user} is the administrator. Its password is in the vault.`
  const auth = tokenHeader(token)

  // One library per chosen folder. Read back from Jellyfin, not trusted from the 204.
  const s3 = step('jellyfin-libraries')
  if (!i.libraries.length) { s3.status = 'skipped'; s3.detail = 'No media folders were chosen. Add libraries in Jellyfin under Dashboard, Libraries.' }
  else {
    for (const lib of i.libraries) {
      const q = new URLSearchParams({ name: lib.name, refreshLibrary: 'false' })
      const ct = collectionType(lib.type); if (ct) q.set('collectionType', ct)
      const r = await d.http({ method: 'POST', url: `${base}/Library/VirtualFolders?${q}`, headers: auth, json: { LibraryOptions: { PathInfos: [{ Path: lib.path }] } }, timeoutMs: 30_000 })
      if (r.status !== 200 && r.status !== 204) throw new Error(`Jellyfin would not make the library "${lib.name}" (it answered ${r.status}).`)
    }
    const back = await d.http({ method: 'GET', url: `${base}/Library/VirtualFolders`, headers: auth, timeoutMs: 20_000 })
    const have = new Set((Array.isArray(j(back.body)) ? j(back.body) : []).map((v: any) => String(v?.Name)))
    const missing = i.libraries.filter(l => !have.has(l.name)).map(l => l.name)
    if (missing.length) throw new Error(`Jellyfin did not keep these libraries: ${missing.join(', ')}.`)
    // The first scan, started once all are in place.
    await d.http({ method: 'POST', url: `${base}/Library/Refresh`, headers: auth, timeoutMs: 20_000 }).catch(() => null)
    s3.status = 'done'; s3.detail = `${i.libraries.map(l => `${l.name} (${l.path})`).join(', ')}. Scanning has started.`
  }

  const s3b = step('jellyfin-accel')
  if (!i.accel) { s3b.status = 'skipped'; s3b.detail = 'None chosen: Jellyfin transcodes on the CPU.' }
  else {
    const cur = await d.http({ method: 'GET', url: `${base}/System/Configuration/encoding`, headers: auth, timeoutMs: 20_000 })
    const cfg = cur.status === 200 ? j(cur.body) : null
    if (!cfg || typeof cfg !== 'object') throw new Error(`Jellyfin's encoding settings could not be read (it answered ${cur.status}).`)
    const put = await d.http({ method: 'POST', url: `${base}/System/Configuration/encoding`, headers: auth, json: vaapiEncoding(cfg, i.accel.device), timeoutMs: 30_000 })
    if (put.status !== 200 && put.status !== 204) throw new Error(`Jellyfin refused the hardware transcoding settings (it answered ${put.status}).`)
    const back = j((await d.http({ method: 'GET', url: `${base}/System/Configuration/encoding`, headers: auth, timeoutMs: 20_000 })).body)
    if (back?.HardwareAccelerationType !== 'vaapi' || back?.VaapiDevice !== i.accel.device) throw new Error('Jellyfin did not keep the hardware transcoding settings: they read back as something else.')
    s3b.status = 'done'; s3b.detail = `Hardware transcoding uses ${i.accel.device} (VAAPI).`
  }

  const s4 = step('jellyfin-key')
  const made = await d.http({ method: 'POST', url: `${base}/Auth/Keys?app=HyperProx`, headers: auth, timeoutMs: 30_000 })
  if (made.status !== 200 && made.status !== 204) throw new Error(`Jellyfin would not make HyperProx's API key (it answered ${made.status}).`)
  const keys = await d.http({ method: 'GET', url: `${base}/Auth/Keys`, headers: auth, timeoutMs: 20_000 })
  const key = (j(keys.body)?.Items ?? []).find((k: any) => k?.AppName === 'HyperProx')?.AccessToken
  if (typeof key !== 'string' || !key) throw new Error('Jellyfin made the key but did not list it.')
  // Kept first: a key that exists only in this request is lost.
  await d.saveSecrets(i.vault.category, i.vault.provider, { api_key: key })
  const mine = !(await d.pluginSettings('jellyfin').catch(() => ({} as Record<string, string>))).jellyfin_url
  if (mine) await d.savePluginSettings('jellyfin', { jellyfin_url: base, jellyfin_key: key, jellyfin_user: i.admin.user, jellyfin_password: i.admin.password, ...(i.guest ? { jellyfin_guest: i.guest } : {}) })
  const proof = await d.http({ method: 'GET', url: `${base}/System/Info`, headers: tokenHeader(key), timeoutMs: 20_000 })
  if (proof.status !== 200) throw new Error(`HyperProx's new key was refused when it was used (Jellyfin answered ${proof.status}). It is in the vault as api_key.`)
  s4.status = 'done'
  s4.detail = mine ? 'The key is in the vault and the Jellyfin plug-in is connected.' : 'The key is in the vault as api_key. The Jellyfin plug-in already follows another Jellyfin, so it was left as it is.'
  return { url: base, libraries: i.libraries.length, connected: mine }
}
