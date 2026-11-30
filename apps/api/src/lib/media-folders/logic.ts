// =============================================================================
//  HyperProx — Media folders (the Catalogue wizard's "Media folders" step)
//
//  Pure rules, no node and no app: which folders may be offered, how each is mounted into a new container,
//  whether it may be marked shared, how its files are reached (by GROUP, never by remapping a user), and which
//  library each app is given. The node and the apps are reached in service.ts and apps.ts; this file is what
//  they are tested against.
//
//  Permission rule: a bind-mounted folder keeps its owner on the node. An unprivileged container sees a user it
//  cannot map as "nobody". So HyperProx maps ONE unused container group id to the folder's group on the node and
//  puts the app's user in that group. It never writes a `u` (user) idmap line, so a user such as 33 (www-data)
//  stays on the default mapping; remapping it orphans every file the image wrote.
// =============================================================================

import { hostPathRefusal } from '../arr/storage'

export const FOLDER_KINDS = ['movies', 'tv', 'music', 'photos', 'other'] as const
export type FolderKind = typeof FOLDER_KINDS[number]
export const KIND_LABEL: Record<FolderKind, string> = { movies: 'Movies', tv: 'TV', music: 'Music', photos: 'Photos', other: 'Other' }

export const MAX_FOLDERS = 12
/** Mount points inside the container live here: /media/movies, /media/tv, /media/movies-2 ... */
export const MOUNT_BASE = '/media'
/** The first container group id HyperProx maps. Far from the defaults (0-999 system, 1000 first user, 33 www-data). */
export const GROUP_BASE = 2000
/** The container's own mp0 is the app's disk; media folders start here (mp0 stays free for a recipe's own disk). */
export const FIRST_MP = 1
/** Proxmox allows mp0..mp255, but an app is not helped by more than a few folders. */
export const MP_LIMIT = 30

export interface MediaFolder {
  /** Full path on the node, as the node resolves it (a mounted storage's path, or a local folder). */
  path: string
  kind: FolderKind
  /** Mounted read-only (ro=1): the app can read but never change or delete a file. */
  readOnly: boolean
}

export interface CheckedFolders { folders: MediaFolder[]; errors: string[] }

const PATH_RE = /^\/[A-Za-z0-9._+@-]+(?:\/[A-Za-z0-9._+@-]+)*$/

/** What a person (or a saved setting) sent, checked. Nothing is trusted: each path is refused like any library folder. */
export function checkFolders(raw: unknown): CheckedFolders {
  const errors: string[] = []
  if (raw === undefined || raw === null || raw === '') return { folders: [], errors }
  if (!Array.isArray(raw)) return { folders: [], errors: ['Media folders must be a list.'] }
  if (raw.length > MAX_FOLDERS) return { folders: [], errors: [`Pick at most ${MAX_FOLDERS} media folders.`] }
  const out: MediaFolder[] = []
  for (const r of raw) {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const p = typeof o.path === 'string' ? o.path.trim().replace(/\/+$/, '') : ''
    if (!PATH_RE.test(p) || p.split('/').some(s => s === '..' || s === '.')) { errors.push(`"${String(o.path ?? '').slice(0, 80)}" is not a full folder path such as /mnt/media/movies.`); continue }
    const refused = hostPathRefusal(p)
    if (refused) { errors.push(refused); continue }
    const kind = FOLDER_KINDS.includes(o.kind as FolderKind) ? (o.kind as FolderKind) : null
    if (!kind) { errors.push(`Say what ${p} holds: movies, tv, music, photos or other.`); continue }
    if (o.readOnly !== undefined && typeof o.readOnly !== 'boolean') { errors.push(`Read-only for ${p} must be yes or no.`); continue }
    out.push({ path: p, kind, readOnly: o.readOnly === true })
  }
  const seen = new Set<string>()
  for (const f of out) {
    if (seen.has(f.path)) errors.push(`${f.path} is listed twice.`)
    seen.add(f.path)
  }
  // One folder inside another would be mounted twice, and a read-only mount inside a writable one is a loophole.
  for (const a of out) for (const b of out) {
    if (a !== b && b.path.startsWith(`${a.path}/`)) errors.push(`${b.path} is inside ${a.path}. Pick one of them.`)
  }
  return { folders: errors.length ? [] : out, errors }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)

/** Where each folder appears in the container: /media/movies, a second one /media/movies-2 (or its folder's name). */
export function mountPoints(folders: MediaFolder[]): string[] {
  const used = new Set<string>()
  return folders.map(f => {
    let base = `${MOUNT_BASE}/${f.kind}`
    if (used.has(base)) {
      const named = `${base}-${slug(f.path.split('/').pop() ?? '') || 'x'}`
      base = used.has(named) ? `${named}-${used.size + 1}` : named
    }
    used.add(base)
    return base
  })
}

/** Per node, whether the path exists there. A folder is `shared` only when it exists on every node asked. */
export interface Presence { path: string; nodes: Record<string, boolean> }

export function sharedVerdict(p: Presence): { shared: boolean; missingOn: string[] } {
  const names = Object.keys(p.nodes)
  const missingOn = names.filter(n => !p.nodes[n])
  return { shared: names.length > 0 && missingOn.length === 0, missingOn }
}

export const MIGRATION_WARNING = (path: string, missingOn: string[]) =>
  `${path} does not exist on ${missingOn.join(', ')}, so this container cannot be migrated to ${missingOn.length === 1 ? 'that node' : 'those nodes'} and a node failure cannot bring it back there. It stays usable on its own node.`

export interface MountPlan {
  mp: string
  /** The `-mpN` value: path,mp=,backup=0[,ro=1][,shared=1]. */
  spec: string
  folder: MediaFolder
  target: string
  shared: boolean
  warnings: string[]
}

/** The mount lines for the chosen folders. `taken`: mp slots a recipe already uses. Refuses anything it cannot place. */
export function planMounts(folders: MediaFolder[], presence: Presence[], taken: number[] = []): { mounts: MountPlan[]; errors: string[] } {
  const errors: string[] = []
  const targets = mountPoints(folders)
  const pres = new Map(presence.map(p => [p.path, p]))
  const mounts: MountPlan[] = []
  let slot = FIRST_MP
  folders.forEach((f, i) => {
    while (taken.includes(slot)) slot++
    if (slot > MP_LIMIT) { errors.push('Too many mount points for one container.'); return }
    const v = pres.get(f.path) ? sharedVerdict(pres.get(f.path)!) : { shared: false, missingOn: ['another node'] as string[] }
    const warnings: string[] = []
    if (!v.shared) warnings.push(pres.get(f.path) ? MIGRATION_WARNING(f.path, v.missingOn) : `${f.path} was not checked on the other nodes, so the container is left unshared and cannot be migrated.`)
    const spec = `${f.path},mp=${targets[i]},backup=0${f.readOnly ? ',ro=1' : ''}${v.shared ? ',shared=1' : ''}`
    mounts.push({ mp: `mp${slot}`, spec, folder: f, target: targets[i], shared: v.shared, warnings })
    slot++
  })
  return { mounts, errors }
}

// ── Reaching the files: by group ───────────────────────────────────────────

export interface GroupMap { ctGid: number; hostGid: number }

/**
 * One container group per distinct host group, from GROUP_BASE upward. `hostGids` are what `stat` said for each
 * folder. A folder owned by root's group (0) or by a group the container's default mapping already covers (100000+)
 * is not mapped: there is nothing safe to give.
 */
export function groupMaps(hostGids: number[]): { maps: GroupMap[]; skipped: number[] } {
  const maps: GroupMap[] = []; const skipped: number[] = []
  for (const g of [...new Set(hostGids)]) {
    if (!Number.isInteger(g) || g <= 0 || g >= 65536 || (g >= 100000 && g < 165536)) { skipped.push(g); continue }
    maps.push({ ctGid: GROUP_BASE + maps.length, hostGid: g })
  }
  return { maps, skipped }
}

/**
 * The `lxc.idmap` lines: users keep the default mapping, groups are split around each mapped id. Only `g` lines,
 * never `u`, so uid 33 is untouched. Returns [] when there is nothing to map (the default mapping stays).
 */
export function idmapLines(maps: GroupMap[]): string[] {
  if (!maps.length) return []
  const sorted = [...maps].sort((a, b) => a.ctGid - b.ctGid)
  const lines = ['lxc.idmap: u 0 100000 65536']
  let next = 0
  for (const m of sorted) {
    if (m.ctGid > next) lines.push(`lxc.idmap: g ${next} ${100000 + next} ${m.ctGid - next}`)
    lines.push(`lxc.idmap: g ${m.ctGid} ${m.hostGid} 1`)
    next = m.ctGid + 1
  }
  if (next < 65536) lines.push(`lxc.idmap: g ${next} ${100000 + next} ${65536 - next}`)
  return lines
}

/** True when an idmap set would remap a user or group 33 (www-data). The installer asserts this is never so. */
export function remapsUid33(lines: string[]): boolean {
  return lines.some(l => {
    const m = /^lxc\.idmap:\s*([ug])\s+(\d+)\s+(\d+)\s+(\d+)/.exec(l)
    if (!m || m[1] !== 'u') return false
    const [ct, host] = [Number(m[2]), Number(m[3])]
    return !(ct === 0 && host === 100000) // any user line but the default one
  })
}

// ── Which apps take folders, and what each does with them ──────────────────

export const MEDIA_RECIPES = ['jellyfin', 'plex', 'arr-stack', 'immich', 'nextcloud', 'unmanic', 'tdarr'] as const
export const takesMediaFolders = (recipeId: string): boolean => (MEDIA_RECIPES as readonly string[]).includes(recipeId)

export type JellyfinType = 'movies' | 'tvshows' | 'music' | 'homevideos' | 'mixed'
export interface AppLibrary { name: string; path: string; type: string; readOnly: boolean }

const JF_TYPE: Record<FolderKind, JellyfinType> = { movies: 'movies', tv: 'tvshows', music: 'music', photos: 'homevideos', other: 'mixed' }
const PLEX_TYPE: Record<FolderKind, string | null> = { movies: 'movie', tv: 'show', music: 'artist', photos: 'photo', other: null }

/** Library names a person would recognise: "Movies", "TV", a second one "Movies (kids)". */
export function libraryNames(folders: MediaFolder[], targets: string[]): string[] {
  const used = new Map<string, number>()
  return folders.map((f, i) => {
    const base = KIND_LABEL[f.kind]
    const n = (used.get(base) ?? 0) + 1; used.set(base, n)
    return n === 1 ? base : `${base} (${targets[i].split('/').pop()})`
  })
}

/** What to create in each app, from the mounted folders. Paths are the ones INSIDE the container. */
export function appLibraries(recipeId: string, mounts: Array<Pick<MountPlan, 'folder' | 'target'>>): AppLibrary[] {
  const folders = mounts.map(m => m.folder); const targets = mounts.map(m => m.target)
  const names = libraryNames(folders, targets)
  const out: AppLibrary[] = []
  mounts.forEach((m, i) => {
    const k = m.folder.kind
    if (recipeId === 'jellyfin') out.push({ name: names[i], path: m.target, type: JF_TYPE[k], readOnly: m.folder.readOnly })
    else if (recipeId === 'plex') { const t = PLEX_TYPE[k]; if (t) out.push({ name: names[i], path: m.target, type: t, readOnly: m.folder.readOnly }) }
    else if (recipeId === 'arr-stack') {
      const t = k === 'movies' ? 'radarr' : k === 'tv' ? 'sonarr' : k === 'music' ? 'lidarr' : null
      if (t) out.push({ name: names[i], path: m.target, type: t, readOnly: m.folder.readOnly })
    } else if (recipeId === 'immich') { if (k === 'photos') out.push({ name: names[i], path: m.target, type: 'external-library', readOnly: m.folder.readOnly }) }
    else if (recipeId === 'unmanic' || recipeId === 'tdarr') { if (k === 'movies' || k === 'tv') out.push({ name: names[i], path: m.target, type: 'library', readOnly: m.folder.readOnly }) }
    else if (recipeId === 'nextcloud') out.push({ name: names[i], path: m.target, type: 'external-storage', readOnly: m.folder.readOnly })
  })
  return out
}

/** An app that rewrites files cannot be given a read-only folder. */
export function readOnlyConflicts(recipeId: string, folders: MediaFolder[]): string[] {
  if (recipeId !== 'unmanic' && recipeId !== 'tdarr' && recipeId !== 'arr-stack') return []
  return folders.filter(f => f.readOnly).map(f => `${recipeId === 'arr-stack' ? 'The Arr Stack imports files into its folders' : 'This app replaces files in place'}, so ${f.path} cannot be read-only here.`)
}

// ── What HyperProx remembers: "Your media folders" ─────────────────────────

export const SETTING_ID = 'media-folders'

export interface SavedFolders { folders: MediaFolder[]; updatedAt?: string; updatedBy?: string }

/** Saved folders, checked again on every read, so a hand-edited row never reaches a script. */
export function readSaved(data: unknown): SavedFolders {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const c = checkFolders(d.folders)
  return { folders: c.errors.length ? [] : c.folders, updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : undefined, updatedBy: typeof d.updatedBy === 'string' ? d.updatedBy : undefined }
}
