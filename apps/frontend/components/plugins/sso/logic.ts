// =============================================================================
//  HyperProx — the directory plug-in pages (LLDAP, Authelia, Authentik): the pure parts, tested on their own
// =============================================================================

export interface Problem {
  id: string; severity: 'bad' | 'warn'; title: string; detail: string
  fix: { action: string; label: string; confirm: string; input?: 'email' | 'username'; target?: string; client?: 'connect-signin' } | null
}

/** Two letters for a person's avatar ring. */
export function initials(name: string): string {
  const parts = name.replace(/[@._-]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[1][0]).toUpperCase()
}

/** A hue from a name, so the same person always has the same ring colour. */
export function hueOf(name: string): number {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3 h ago" from an ISO time, or "never". */
export function ago(iso: string | null | undefined, now: number): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return 'never'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} d ago`
}

/** Bars for groups, widest first, each as a share of the biggest. */
export function groupBars<T extends { name: string; members: number }>(groups: T[]): Array<T & { share: number }> {
  const max = Math.max(1, ...groups.map(g => g.members))
  return [...groups].sort((a, b) => b.members - a.members || a.name.localeCompare(b.name)).map(g => ({ ...g, share: g.members / max }))
}

/** The success share of a day's sign-ins, 0..1 (1 when there were none). */
export const successShare = (ok: number, bad: number) => (ok + bad === 0 ? 1 : ok / (ok + bad))

export type ConnectMode = 'owner' | 'other' | 'unknown'
/** Who may press "Use as HyperProx's sign-in": the owner, with the master password. */
export const connectMode = (role: string | undefined): ConnectMode => (role === 'owner' ? 'owner' : role ? 'other' : 'unknown')

export const CONNECT_NOTE_OTHER = 'Only the owner can do this, signed in with the vault (email, master password and 2FA code). It changes who can sign in to HyperProx, so it asks for the master password.'
export const CONNECT_NOTE_SSO = 'A single sign-on session can never do this, even for an owner: sign in with the vault first.'

export const PERSON_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/
export const EMAIL_OK = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,200}\.[A-Za-z]{2,24}$/

export interface PersonForm { username: string; email: string; displayName: string; group: string }
/** What is wrong with the add-person form, in words, or null. */
export function personProblem(f: PersonForm): string | null {
  if (!PERSON_NAME.test(f.username.trim())) return 'Enter a user name of letters, digits, dots, dashes and underscores.'
  if (!EMAIL_OK.test(f.email.trim())) return 'Enter a full email address such as sam@example.com.'
  return null
}
