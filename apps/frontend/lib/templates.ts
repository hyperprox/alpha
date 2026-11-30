// Templates page: types and the small pure helpers the components share.

export interface Target { node: string; storage: string; content: string[]; shared: boolean; freeGb: number; totalGb: number; active: boolean }
export interface Volume { volid: string; storage: string; node: string; name: string; size: number; ctime: number; shared: boolean; usedBy: string[]; usageKnown: boolean }
export interface Tile {
  template: string; name: string; family: string; version: string; section: 'system' | 'turnkey' | 'mail'; category: string
  headline: string; description: string; arch: string; infopage?: string; initials: string; hue: number
  downloadedOn: Array<{ storage: string; node: string; size: number }>
  /** TurnKey only: the HyperProx plug-in that fits this appliance, or the generic panel. */
  fit?: { href: string; label: string; status: 'now' | 'later'; generic: boolean }
}
export interface Category { id: string; label: string; count: number }
export interface VmTemplate { vmid: number; name: string; node: string; cloudInit: boolean; cores: number; memoryMb: number; disks: string[]; clones: number[]; storage: string[] }

export function sizeText(n: number): string {
  if (!n) return '-'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1)
  return `${(n / 1024 ** i).toFixed(i > 1 ? 1 : 0)} ${u[i]}`
}

export const logoStyle = (hue: number) => ({ background: `hsl(${hue} 55% 45% / 0.18)`, color: `hsl(${hue} 80% 70%)` })

/** A storage where a download of this kind can go, preferring a shared one (every node can then use it). */
export function bestTarget(ts: Target[]): Target | null {
  return [...ts].sort((a, b) => Number(b.shared) - Number(a.shared) || b.freeGb - a.freeGb)[0] ?? null
}

export function initialsOf(name: string): string {
  const w = name.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  return !w.length ? 'VM' : (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase()
}
export function hueOf(key: string): number {
  let h = 0
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}
