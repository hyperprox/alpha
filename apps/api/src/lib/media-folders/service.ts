// =============================================================================
//  HyperProx — Media folders: browse, check, remember
//
//  The node is reached through one injected runner, so everything here is tested with a fake node. A browse never
//  leaves the folders a library may be in (the same refusal list as every other library folder, applied again on the
//  node after the path is resolved).
// =============================================================================

import {
  checkFolders, groupMaps, planMounts, readOnlyConflicts, readSaved, SETTING_ID, takesMediaFolders,
  type GroupMap, type MediaFolder, type MountPlan, type SavedFolders,
} from './logic'
import { browseScript, groupAccess, parseBrowse, parsePresence, parseRoots, presenceScript, ROOTS_SCRIPT, type BrowseResult } from './scripts'
import { hostPathRefusal } from '../arr/storage'

export interface MediaDeps {
  nodeRun: (node: string, script: string, timeoutMs: number) => Promise<{ code: number; output: string }>
  /** Every node's name. */
  nodes: () => Promise<string[]>
  load: () => Promise<unknown>
  save: (data: unknown, who: string) => Promise<void>
  audit: (action: string, resource: string, details: Record<string, unknown>) => Promise<void>
  now: () => Date
}

export class MediaFolderError extends Error {}

export async function listRoots(node: string, d: Pick<MediaDeps, 'nodeRun'>): Promise<Array<{ path: string; fs: string }>> {
  const r = await d.nodeRun(node, ROOTS_SCRIPT, 20_000)
  return parseRoots(r.output)
}

export interface BrowseView extends BrowseResult { canRead: boolean; canWrite: boolean }

export async function browse(node: string, path: string, d: Pick<MediaDeps, 'nodeRun'>): Promise<BrowseView> {
  if (!/^\/[A-Za-z0-9._+@/-]*$/.test(path) || path.split('/').some(s => s === '..')) throw new MediaFolderError('That is not a folder path.')
  const refused = path === '/' ? null : hostPathRefusal(path.replace(/\/+$/, ''))
  if (refused) throw new MediaFolderError(refused)
  const r = await d.nodeRun(node, browseScript(path.replace(/\/+$/, '') || '/'), 30_000)
  if (/@@arr refused/.test(r.output)) throw new MediaFolderError('That folder is not one a library can be in.')
  const b = parseBrowse(r.output)
  if (!b) throw new MediaFolderError('That folder was not found on the node.')
  const a = groupAccess(b.mode)
  return { ...b, canRead: a.read, canWrite: a.write }
}

/** Does each folder exist on every node? One read per node, one node at a time. */
export async function presence(paths: string[], d: Pick<MediaDeps, 'nodeRun' | 'nodes'>): Promise<Array<{ path: string; nodes: Record<string, boolean> }>> {
  const out = paths.map(path => ({ path, nodes: {} as Record<string, boolean> }))
  if (!paths.length) return out
  for (const n of await d.nodes()) {
    let found: Record<string, boolean> = {}
    try { found = parsePresence((await d.nodeRun(n, presenceScript(paths), 20_000)).output) } catch { /* a node that cannot be read counts as missing */ }
    for (const o of out) o.nodes[n] = found[o.path] === true
  }
  return out
}

export interface MediaPlan {
  mounts: MountPlan[]
  maps: GroupMap[]
  errors: string[]
  warnings: string[]
}

/** The mounts, group map and warnings for a recipe's folders on a node. `taken`: mp slots the recipe uses itself. */
export async function planFor(recipeId: string, raw: unknown, node: string, d: Pick<MediaDeps, 'nodeRun' | 'nodes'>, taken: number[] = []): Promise<MediaPlan> {
  const empty: MediaPlan = { mounts: [], maps: [], errors: [], warnings: [] }
  const c = checkFolders(raw)
  if (c.errors.length) return { ...empty, errors: c.errors }
  if (!c.folders.length) return empty
  if (!takesMediaFolders(recipeId)) return { ...empty, errors: [`${recipeId} does not take media folders.`] }
  const conflicts = readOnlyConflicts(recipeId, c.folders)
  if (conflicts.length) return { ...empty, errors: conflicts }
  const pres = await presence(c.folders.map(f => f.path), d)
  const here = pres.filter(p => p.nodes[node] === false).map(p => p.path)
  if (here.length) return { ...empty, errors: here.map(p => `${p} does not exist on ${node}.`) }
  const { mounts, errors } = planMounts(c.folders, pres, taken)
  // The folders' groups, from the node itself.
  const gids: number[] = []; const warnings = mounts.flatMap(m => m.warnings)
  for (const f of c.folders) {
    const b = await browse(node, f.path, d).catch(() => null)
    if (!b) { errors.push(`${f.path} could not be read on ${node}.`); continue }
    gids.push(b.gid)
    if (!b.canRead) warnings.push(`${f.path}'s group cannot read it (mode ${b.mode}), so the app would see an empty folder. Give the group read and execute on the node.`)
    else if (!f.readOnly && !b.canWrite) warnings.push(`${f.path}'s group cannot write to it (mode ${b.mode}); the app will only be able to read.`)
  }
  const { maps, skipped } = groupMaps(gids)
  if (skipped.length) warnings.push('A folder is owned by root\'s group or by a group HyperProx cannot map; the app can read it only if everyone can.')
  return { mounts, maps, errors, warnings }
}

// ── Your media folders ────────────────────────────────────────────────────

export async function getSaved(d: Pick<MediaDeps, 'load'>): Promise<SavedFolders> {
  return readSaved(await d.load().catch(() => null))
}

export async function putSaved(raw: unknown, who: string, d: MediaDeps): Promise<{ saved?: SavedFolders; errors: string[] }> {
  const c = checkFolders(raw)
  if (c.errors.length) return { errors: c.errors }
  const saved: SavedFolders = { folders: c.folders, updatedAt: d.now().toISOString(), updatedBy: who }
  await d.save(saved, who)
  await d.audit('catalogue.media-folders.save', SETTING_ID, { by: who, folders: c.folders.map(f => ({ path: f.path, kind: f.kind, readOnly: f.readOnly })) })
  return { saved, errors: [] }
}

export type { MediaFolder }
