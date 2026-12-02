// =============================================================================
//  HyperProx — App updates: the changelog
//
//  Every update HyperProx offers shows what changes in it: the release notes of every version after the one installed,
//  up to the one it would install, newest first, with the lines that need a decision (breaking changes, migrations,
//  deprecations) picked out. This file is the shared part:
//
//    - versionOfTag / githubChanges   release lists from the GitHub API, for any app that publishes there (and, through
//                                     the image-to-repository table in app-sources.ts, for compose images);
//    - annotateNotes                  marks the breaking lines in any provider's notes;
//    - cachedFetch                    one hour of cache, and stale notes rather than none when the source is down.
//
//  A source that cannot be read is never an error the person sees as a stack trace: the notes are empty, the row says
//  "No changelog available", and the link to the full notes is still there.
// =============================================================================

import type { AppReleaseNote } from '../plugin-host'
import { compareVersions, isStableVersion, isVersion } from './versions'

export const NOTE_MAX = 4000
const KEEP_NOTES = 15

// --- Versions -----------------------------------------------------------------------------------------

/**
 * The plain `major.minor.patch` a release tag names, or null when it is not a stable release. `v4.0.20.3014` is 4.0.20
 * (the fourth number is a build counter some projects add), `release-5.3.1` is 5.3.1, `2026.11` is 2026.11.0, and
 * anything with a suffix (`-rc2`, `beta1`) is not stable.
 */
export function versionOfTag(tag: unknown): string | null {
  if (typeof tag !== 'string') return null
  const m = /^(?:v|release-|version-)?(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?(?:\.\d{1,9})?$/.exec(tag.trim())
  if (!m) return null
  const v = `${m[1]}.${m[2]}.${m[3] ?? '0'}`
  return isStableVersion(v) ? v : null
}

/** A version as an app or an image reports it, reduced to `major.minor.patch` (suffixes such as `-ls290` or `-b3b13e5` dropped). */
export function plainVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const m = /(?:^|[^0-9.])v?(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?(?:\.\d{1,9})?(?![0-9.])/.exec(raw.trim())
  if (!m) return null
  const v = `${m[1]}.${m[2]}.${m[3] ?? '0'}`
  return isVersion(v) ? v : null
}

export const majorOf = (v: string): number => Number(v.split('.')[0])

// --- Breaking changes ---------------------------------------------------------------------------------------

// Real breaking language only. The bare word "migration" is not enough: "Report database migration progress in the 503
// maintenance response" is an addition. A migration counts when the line says it is required or that it runs.
const BREAKING = /\b(breaking|deprecated|deprecation|removed|incompatible|no longer (?:supported|works?|available))\b|\b(?:requires?|required|one-way|irreversible)\b[^.]{0,40}\bmigrat\w*|\bmigrat\w*\s+(?:runs?|will run|is required|required|on first)|\bmust migrate\b/i
const NOT_BREAKING = /\b(no|non|not|without)[ -]+(breaking|migration)/i

/** The lines of a note that talk about a breaking change, a migration or a deprecation (at most 6, each at most 240 characters). */
export function breakingLines(text: string): string[] {
  const out: string[] = []
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/^[\s>*#\-+•]+/, '').trim()
    if (!line || !BREAKING.test(line) || NOT_BREAKING.test(line)) continue
    out.push(line.length > 240 ? `${line.slice(0, 237)}...` : line)
    if (out.length >= 6) break
  }
  return out
}

export interface AnnotatedNote extends AppReleaseNote { breaking: boolean; breakingLines: string[] }

/** Every note with its breaking lines picked out. A note is breaking when any line is. */
export function annotateNotes(notes: AppReleaseNote[]): AnnotatedNote[] {
  return notes.map(n => {
    const lines = breakingLines(n.text)
    return { ...n, breaking: lines.length > 0, breakingLines: lines }
  })
}

// --- GitHub releases ------------------------------------------------------------------------------------------

export interface ChangeSet { latest: string | null; notes: AppReleaseNote[] }

const githubUrl = (u: unknown): string | undefined => (typeof u === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\//.test(u) ? u : undefined)

/**
 * The newest stable release and the notes of every stable release after `installed`, from a GitHub releases list.
 * `sameMajor`: only releases of this major (apps that must be upgraded one major at a time). Drafts and prereleases are
 * never offered. Two releases that reduce to one plain version (a stable build and its release candidate) keep the first
 * listed, which is the newest.
 */
export function githubChanges(rels: unknown, installed: string, opts: { sameMajor?: boolean } = {}): ChangeSet {
  const byVersion = new Map<string, any>()
  for (const r of Array.isArray(rels) ? rels : []) {
    if (!r || r.draft || r.prerelease) continue
    const v = versionOfTag(r.tag_name)
    if (!v || byVersion.has(v)) continue
    if (opts.sameMajor && isVersion(installed) && majorOf(v) !== majorOf(installed)) continue
    byVersion.set(v, r)
  }
  const versions = [...byVersion.keys()].sort((a, b) => compareVersions(b, a))
  const latest = versions[0] ?? null
  const notes = latest && isVersion(installed)
    ? versions.filter(v => compareVersions(v, installed) > 0).slice(0, KEEP_NOTES).map(v => {
      const r = byVersion.get(v)
      return { version: v, url: githubUrl(r.html_url), text: String(r.body ?? '').replace(/\r\n/g, '\n').slice(0, NOTE_MAX) }
    })
    : []
  return { latest, notes }
}

/** The page that lists a GitHub project's releases. */
export const githubReleasesPage = (repo: string): string => `https://github.com/${repo}/releases`
export const githubReleasesApi = (repo: string, perPage = 100): string => `https://api.github.com/repos/${repo}/releases?per_page=${perPage}`

// --- Cache ------------------------------------------------------------------------------------------------------

const TTL_MS = 60 * 60_000
const STALE_MS = 24 * 60 * 60_000
const store = new Map<string, { at: number; value: unknown }>()

export function clearChangelogCache(): void { store.clear() }

/**
 * `fetch(url)` kept for an hour. When the source fails, notes read in the last day are served instead of none; with
 * nothing kept, the failure is thrown for the caller to turn into "No changelog available".
 */
export async function cachedFetch<T>(fetch: (url: string) => Promise<T>, url: string, now: () => number = Date.now): Promise<T> {
  const hit = store.get(url)
  if (hit && now() - hit.at < TTL_MS) return hit.value as T
  try {
    const value = await fetch(url)
    store.set(url, { at: now(), value })
    if (store.size > 300) store.delete(store.keys().next().value as string)
    return value
  } catch (e) {
    if (hit && now() - hit.at < STALE_MS) return hit.value as T
    throw e
  }
}

/** The same one-hour cache for a plain-text source. */
export const cachedText = cachedFetch

// --- Words ------------------------------------------------------------------------------------------------------------

/** What the dialog says when a source could not be read. */
export const NO_CHANGELOG = 'No changelog available'
