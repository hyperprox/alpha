// =============================================================================
//  HyperProx — Plex Library: the same title more than once
//
//  Plex lists a film once per library it sits in, and again for every copy on
//  disk. Two different things look alike in the list, so they are told apart by
//  the files themselves:
//    the same file(s) in several libraries   one row, with "In: A, B" chips; counted once
//    different files for the same title      one row with the copies listed, so a person can
//                                            choose which one to remove (never automatically)
//  Two Plex items are the same title when they share a tmdb, tvdb or imdb id; an item with no ids is
//  matched by title and year. Pure: no network, so the tests need no Plex.
// =============================================================================

import type { ItemMeta, LibraryRow } from '../plex-clearout/service'

export interface CopyLibrary { section: string; title: string; ratingKey: string }

export interface CopyView {
  /** The Plex item to ask about (the first library it is in). */
  ratingKey: string
  libraries: CopyLibrary[]
  /** Its file paths (what a removal names). Operators and up only: the route empties it for a viewer. */
  files: string[]
  folder: string | null
  sizeBytes: number | null
  via: 'sonarr' | 'radarr' | 'plex'
  /** It sits in a folder the person marked "preferred" in the plug-in settings. */
  preferred: boolean
  /** The suggestion: keep this one. Only a suggestion, nothing is removed without a person choosing it. */
  keep: boolean
  /** Radarr or Sonarr has this very file (or, when they could not be read, we cannot tell: treated as owned). */
  owned: boolean
  /** A person may choose to remove it. Never the copy to keep, and never one an Arr owns. */
  removable: boolean
  /** Why not, in plain words, when it is not. */
  why: string | null
}

/** What Radarr and Sonarr hold: every movie file path, every series folder, or that they could not be read. */
export interface OwnerInfo { files: Set<string>; seriesPaths: string[]; unreadable: boolean }

export type GroupedRow = LibraryRow & {
  /** Every library the title is in (a row filtered by library matches any of them). */
  sections: string[]
  /** Library names, when the same file is in more than one. */
  inLibraries: string[]
  /** Different files for this title: `copies` lists them. */
  duplicate: boolean
  copies: CopyView[]
  /** Bytes the copies other than the suggested one take (films only; a show's size is its Arr entry's, shared by every copy). */
  wastedBytes: number
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The Plex items that are the same title, as lists of indexes (union-find over shared ids). */
function sameTitle(rows: LibraryRow[], meta: Map<string, ItemMeta>): number[][] {
  const parent = rows.map((_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const seen = new Map<string, number>()
  rows.forEach((r, i) => {
    const ids = meta.get(r.id)?.ids ?? []
    const keys = ids.length ? ids : [`t:${norm(r.title)}|${r.year ?? ''}`]
    for (const k of keys) {
      const key = `${r.kind}|${k}`
      const j = seen.get(key)
      if (j === undefined) seen.set(key, i)
      else parent[find(i)] = find(j)
    }
  })
  const out = new Map<number, number[]>()
  rows.forEach((_, i) => { const p = find(i); out.set(p, [...(out.get(p) ?? []), i]) })
  return [...out.values()]
}

/** What makes two Plex items one file on disk: a film's file paths, a show's folder. */
function signature(r: LibraryRow, m: ItemMeta | undefined): string {
  if (r.kind === 'movie' && m?.files.length) return [...m.files.map(f => f.path)].sort().join('\n')
  return m?.folder ?? `key:${r.ratingKey}`
}

const patternsOf = (preferred: string | undefined): string[] =>
  (preferred ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)

export function groupRows(rows: LibraryRow[], meta: Map<string, ItemMeta>, preferred?: string, owners?: OwnerInfo): GroupedRow[] {
  const pats = patternsOf(preferred)
  const out: GroupedRow[] = []
  for (const idxs of sameTitle(rows, meta)) {
    const members = idxs.sort((a, b) => a - b).map(i => rows[i])
    // Members that are one file on disk become one copy, in as many libraries as it sits in.
    const bySig = new Map<string, LibraryRow[]>()
    for (const r of members) { const k = signature(r, meta.get(r.id)); bySig.set(k, [...(bySig.get(k) ?? []), r]) }
    const copies: CopyView[] = [...bySig.values()].map(group => {
      const first = group[0]
      const m = meta.get(first.id)
      const filesBytes = first.kind === 'movie' && m?.files.length && m.files.every(f => f.sizeBytes) ? m.files.reduce((a, f) => a + (f.sizeBytes ?? 0), 0) : null
      const where = (m?.files.map(f => f.path) ?? []).concat(m?.folder ? [m.folder] : []).join('\n').toLowerCase()
      return {
        ratingKey: first.ratingKey,
        libraries: group.map(g => ({ section: g.section, title: g.sectionTitle, ratingKey: g.ratingKey })),
        files: m?.files.map(f => f.path) ?? [], folder: m?.folder ?? null,
        sizeBytes: filesBytes ?? first.sizeBytes, via: first.via,
        preferred: pats.some(p => where.includes(p)), keep: false,
        owned: !!owners && (owners.unreadable || (m?.files ?? []).some(f => owners.files.has(f.path) || owners.seriesPaths.some(sp => f.path.startsWith(`${sp}/`)))),
        removable: false, why: null,
      }
    })
    // The suggestion: a folder the person prefers, else the copy the Arr manages, else the biggest.
    const arrPath = (c: CopyView) => { const m = meta.get(`${members[0].kind}:${c.ratingKey}`)?.managed?.path; return m && c.files.some(f => f.startsWith(m)) }
    const rank = (c: CopyView) => (c.preferred ? 2 : 0) + (c.owned || arrPath(c) ? 1 : 0)
    copies.sort((a, b) => rank(b) - rank(a) || (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))
    copies[0].keep = true
    for (const c of copies) {
      c.why = c.keep ? 'This is the copy suggested to keep.'
        : owners?.unreadable ? 'Radarr or Sonarr did not answer, so it cannot be told whether they own this copy.'
        : c.owned ? 'Radarr or Sonarr owns this copy. Remove the film there instead.'
        : c.files.length !== 1 ? 'This copy is made of several files.'
        : null
      c.removable = c.why === null
    }

    const keepRow = members.find(r => r.ratingKey === copies[0].ratingKey) ?? members[0]
    const row: GroupedRow = {
      ...keepRow,
      sections: [...new Set(members.map(r => r.section))],
      inLibraries: [], duplicate: copies.length > 1, copies: [], wastedBytes: 0,
      // Plays and marks of the same title, across its Plex items.
      plays: members.reduce((a, r) => a + r.plays, 0),
      viewers: Math.max(...members.map(r => r.viewers)),
      watchers: Math.max(...members.map(r => r.watchers)),
      marked: Math.max(...members.map(r => r.marked)),
      lastPlayed: members.reduce<number | null>((a, r) => (r.lastPlayed && (!a || r.lastPlayed > a) ? r.lastPlayed : a), null),
      keptBy: members.find(r => r.keptBy)?.keptBy ?? null,
      addedAt: Math.max(...members.map(r => r.addedAt)),
    }
    if (copies.length === 1) {
      if (copies[0].libraries.length > 1) row.inLibraries = copies[0].libraries.map(l => l.title)
      row.sizeBytes = keepRow.sizeBytes
    } else {
      row.copies = copies
      row.inLibraries = [...new Set(copies.flatMap(c => c.libraries.map(l => l.title)))]
      if (keepRow.kind === 'movie') {
        row.sizeBytes = copies.reduce((a, c) => a + (c.sizeBytes ?? 0), 0) || keepRow.sizeBytes
        row.wastedBytes = copies.filter(c => !c.keep).reduce((a, c) => a + (c.sizeBytes ?? 0), 0)
      }
      // Removing "the title" would take every copy (and the Arr's entry); copies are removed one at a time.
      row.refused = null
    }
    out.push(row)
  }
  return out
}
