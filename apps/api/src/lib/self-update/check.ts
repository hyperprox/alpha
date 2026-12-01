// =============================================================================
//  HyperProx — self-update: is there a newer HyperProx?
//
//    stable  the newest full release (GitHub Releases; the tags when there are none); pre-releases only when asked
//    beta    the same, pre-releases included ("0.9.0-beta")
//            whose version is newer than the installed one, or the same version
//            with newer commits (a release cut after this build of it)
//    alpha   the newest commit on main (the developer "track main" channel)
//
//  What comes back is everything the page shows before anyone presses
//  anything: version, date, what's new (the plain-English CHANGELOG.md entries
//  of the offered version that this install does not have yet, changelog.ts),
//  and flags for breaking changes, database migrations and a keyholder change
//  (which locks HyperProx once). The page never shows commit messages: the
//  commit list stays in the answer for the count and for API clients.
// =============================================================================

import { compareVersions, isVersion } from '../app-updates/versions'
import { dayOf, notesFor, type UpdateNotes } from './changelog'
import type { Channel } from './state'
import type { Comparison, Upstream } from './upstream'

export interface Installed {
  version: string
  sha:     string
  describe: string
  branch:  string | null
  /** false: not a git checkout (an unpacked archive), which cannot update itself. */
  git:     boolean
  /** describe is exactly a release tag (lib/self-update/channel.ts). */
  tagged?: boolean
  /** What it calls itself: the tag, or "0.2.0-alpha+main.1a2b3c4" (semver build metadata) when untagged. */
  label?:  string
  /** The same in words: "0.2.0-alpha (main @ 1a2b3c4, untagged)". */
  display?: string
  /** When the installed commit was made (ISO); the fallback start of the changelog range. */
  date?: string | null
}

export interface UpdateCommit { sha: string; text: string; date: string | null }

export interface AvailableUpdate {
  channel: Channel
  sha:     string
  ref:     string
  label:   string
  version: string | null
  date:    string | null
  /** Release notes (stable), when the release has any. */
  notes:   string | null
  /** What's new in plain English, from CHANGELOG.md at the offered commit. */
  changelog: UpdateNotes
  url:     string | null
  commits: UpdateCommit[]
  /** Commits between the installed one and the target; more than `commits` when the list was cut. */
  totalCommits: number
  flags: {
    breaking:   string[]
    migrations: string[]
    keyholder:  boolean
    /** The installed commit is not on upstream (local commits, or upstream rewrote its history). */
    unknownBase: boolean
    /** Upstream rewrote its history: the target does not contain the installed commit but is plainly newer. It is
     *  fetched and checked out by id (never merged), only by hand, after the usual checks on the target. */
    historyRewritten?: boolean
    /** Files changed was not available: the migration and keyholder flags are not known. */
    filesUnknown: boolean
  }
  signature: { annotated: boolean; signed: boolean | null; verifiedByHost: boolean | null } | null
}

export interface CheckResult {
  checkedAt: string
  source:    string | null
  /** Found on the mirror, not the configured upstream. */
  fromMirror?: boolean
  available: AvailableUpdate | null
  /** Why there is nothing to offer, in a sentence ("You are on the newest release, v0.3.0."). */
  note:      string
  error:     string | null
}

const SEMVER_TAG = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/
export const tagVersion = (tag: string): string | null => { const m = SEMVER_TAG.exec(tag); return m && isVersion(m[1]) ? m[1] : null }

/** Commit subjects as a person would say them: conventional prefixes and merge noise removed. */
export function plainCommit(subject: string): string | null {
  let s = subject.trim()
  if (/^Merge (branch|pull request|remote-tracking branch|tag) /i.test(s) && !/: /.test(s)) return null
  const merge = /^Merge [^:]{1,80}: (.+)$/.exec(s)
  if (merge) s = merge[1]
  s = s.replace(/^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)(\([^)]*\))?!?:\s*/i, '')
  if (!s) return null
  return s[0].toUpperCase() + s.slice(1)
}

/** Files that never ship in the build: tests, docs, CI and the README. A change to only these is not an update. */
const NON_SHIPPING = [/^apps\/[^/]+\/test\//, /^test\//, /(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$/, /^docs\//, /^\.github\//, /^\.gitlab-ci\.ya?ml$/, /^\.gitlab\//, /^(?!CHANGELOG\.md$)[^/]+\.md$/, /^LICENSE$/, /^RELEASE_NOTES$/]
export const shipsInBuild = (file: string): boolean => !NON_SHIPPING.some(r => r.test(file))
/** The compare lists files and every one of them is a test, doc, CI or README file. (A cut-off list, 300 files, is never trusted.) */
export const onlyNonShipping = (files: string[] | null): boolean => !!files && files.length > 0 && files.length < 300 && files.every(f => !shipsInBuild(f))

const BREAKING = /\bBREAKING(?: CHANGES?)?\b|\bbreaking change/i
const MIGRATION_NOTE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:MIGRATION|UPGRADE NOTE|Migration note)s?\b/i

export function flagsFrom(notes: string | null, cmp: Comparison | null): AvailableUpdate['flags'] {
  const breaking: string[] = []
  for (const l of (notes ?? '').split('\n')) if (BREAKING.test(l) || MIGRATION_NOTE.test(l)) breaking.push(l.replace(/^[\s#*-]+/, '').trim())
  for (const c of cmp?.commits ?? []) {
    if (/^\w+(\([^)]*\))?!:/.test(c.subject) || /BREAKING CHANGE/.test(c.body)) breaking.push(plainCommit(c.subject) ?? c.subject)
  }
  const files = cmp?.files ?? null
  const migrations = (files ?? []).filter(f => /^apps\/api\/prisma\/migrations\/[^/]+\/migration\.sql$/.test(f)).map(f => f.split('/')[4])
  return {
    breaking: [...new Set(breaking)].slice(0, 20), migrations, keyholder: (files ?? []).includes('bin/hyperprox-keyholder'),
    unknownBase: cmp?.status === 'unknown' || cmp?.status === 'diverged', filesUnknown: files === null,
  }
}

function commitsFrom(cmp: Comparison | null): { list: UpdateCommit[]; total: number } {
  const list: UpdateCommit[] = []
  for (const c of cmp?.commits ?? []) {
    const text = plainCommit(c.subject)
    if (text) list.push({ sha: c.sha, text, date: c.date })
  }
  // Newest first, as the page reads.
  const newest = list.reverse()
  return { list: newest.slice(0, 50), total: cmp?.total ?? newest.length }
}

/**
 * What's new: CHANGELOG.md read from the OFFERED commit (never the installed copy), entries dated on or after
 * the first commit the install does not have (else the installed commit's own day). When upstream lists the
 * changed files and CHANGELOG.md is not among them, the update brings no new entries and nothing is fetched.
 * A failed read never fails the check: the page then says there are no notes yet.
 */
export async function changelogFor(up: Upstream, sha: string, installed: Installed, cmp: Comparison | null): Promise<UpdateNotes> {
  const firstNew = cmp?.commits?.find(c => dayOf(c.date))?.date ?? null
  const fromDay = dayOf(firstNew) ?? dayOf(installed.date ?? null)
  if (cmp?.files && !cmp.files.includes('CHANGELOG.md')) return { entries: [], read: true, fromDay }
  if (!up.file) return notesFor(null, fromDay)
  try { return notesFor(await up.file(sha, 'CHANGELOG.md'), fromDay) }
  catch { return notesFor(null, fromDay) }
}

/** True when `a` is a later moment than `b`; false when either is missing or not a date. */
function laterThan(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a ? Date.parse(a) : NaN, y = b ? Date.parse(b) : NaN
  return Number.isFinite(x) && Number.isFinite(y) && x > y
}

/** Where upstream lists the commits whose ids changed when its history was rewritten ({ map: { oldSha: newSha } }). */
export const REWRITE_MAP_FILE = 'scripts/history-rewrite-map.json'

/**
 * An install built before upstream rewrote its history holds commits upstream no longer has, so every comparison says
 * "diverged" and it would never be offered anything again. Upstream publishes old-to-new ids for exactly that; if this
 * install's commit is in the list, its new id is what to compare from. Anything unreadable gives null: not offered.
 */
export async function rewrittenSha(up: Upstream, headSha: string, sha: string): Promise<string | null> {
  if (!up.file) return null
  try {
    const text = await up.file(headSha, REWRITE_MAP_FILE)
    const next = text ? (JSON.parse(text) as { map?: Record<string, unknown> })?.map?.[sha] : null
    return typeof next === 'string' && /^[0-9a-f]{40}$/.test(next) ? next : null
  } catch { return null }
}

/** Ask one upstream. Throws when it cannot answer (the caller tries the next). */
export interface FindOptions { branch?: string; /** Stable: also offer GitHub pre-releases (the beta channel always does). */ includePrereleases?: boolean }

export async function findUpdate(installed: Installed, channel: Channel, up: Upstream, opts: FindOptions = {}): Promise<{ available: AvailableUpdate | null; note: string }> {
  const branch = opts.branch ?? 'main'
  // Beta always offers pre-releases; stable only when asked to.
  const pre = channel === 'beta' || (opts.includePrereleases ?? false)
  if (channel === 'alpha') {
    const head = await up.head(branch)
    if (head.sha === installed.sha) return { available: null, note: `You are on the newest commit on ${branch} (${head.sha.slice(0, 7)}).` }
    let cmp = await up.compare(installed.sha, head.sha)
    if (cmp.status === 'diverged' || cmp.status === 'unknown') {
      const moved = await rewrittenSha(up, head.sha, installed.sha)
      if (moved) {
        if (moved === head.sha) return { available: null, note: `You are on the newest commit on ${branch} (history was rewritten upstream; this is the same code).` }
        installed = { ...installed, sha: moved }
        cmp = await up.compare(moved, head.sha)
      }
    }
    if (cmp.status === 'identical') return { available: null, note: `You are on the newest commit on ${branch}.` }
    if (cmp.status === 'behind') return { available: null, note: `This install is ahead of ${branch} upstream (${installed.sha.slice(0, 7)} has commits ${branch} does not).` }
    // Only a head that contains this install is an update, as on the stable channel. Diverged or unknown history
    // (local commits, a rewritten branch, an install from another source) could be older: never offered.
    // The exception: upstream's history was rewritten (a force-push) so this install's commit is not in it. The
    // update is fetched and checked out by id, never merged, so that is safe when the head is plainly newer.
    const reshaped = (cmp.status === 'diverged' || cmp.status === 'unknown') && laterThan(head.date, installed.date)
    if (cmp.status !== 'ahead' && !reshaped) {
      return { available: null, note: cmp.status === 'diverged'
        ? `This install (${installed.sha.slice(0, 7)}) and ${branch} upstream (${head.sha.slice(0, 7)}) have each moved on separately, so there is nothing to offer as an update.`
        : `Upstream ${branch} (${head.sha.slice(0, 7)}) does not contain this install's commit ${installed.sha.slice(0, 7)}, so it is not offered as an update.` }
    }
    if (onlyNonShipping(cmp.files)) return { available: null, note: 'Up to date: newer commits only change tests/docs.' }
    const { list, total } = commitsFrom(cmp)
    const changelog = await changelogFor(up, head.sha, installed, cmp)
    return {
      available: {
        channel, sha: head.sha, ref: branch, label: `${branch} @ ${head.sha.slice(0, 7)}`, version: null, date: head.date,
        notes: null, changelog, url: null, commits: list.length ? list : [{ sha: head.sha, text: plainCommit(head.subject) ?? head.subject, date: head.date }],
        totalCommits: total || 1, flags: reshaped ? { ...flagsFrom(null, null), unknownBase: false, historyRewritten: true } : flagsFrom(null, cmp), signature: null,
      },
      note: reshaped ? `${branch} was rewritten upstream; the newest commit (${head.sha.slice(0, 7)}) is newer than this install, so it is offered. Your settings and data are kept.` : `${total || 1} new commit${total === 1 ? '' : 's'} on ${branch}.`,
    }
  }

  // stable and beta
  const releases = await up.releases()
  // A pre-release is one GitHub marks as such, or (for bare tags) a version with a pre-release part.
  let candidates = releases.map(r => ({ tag: r.tag, version: tagVersion(r.tag), release: r as typeof r | null, prerelease: r.prerelease || /-/.test(tagVersion(r.tag) ?? '') }))
    .filter(c => c.version)
  if (!candidates.length) candidates = (await up.tags()).map(t => ({ tag: t, version: tagVersion(t), release: null, prerelease: /-/.test(tagVersion(t) ?? '') })).filter(c => c.version)
  const all = candidates.length
  if (!pre) candidates = candidates.filter(c => !c.prerelease)
  if (!candidates.length) {
    return { available: null, note: all ? 'Only pre-releases have been published so far. Choose the beta channel to be offered them.' : 'No releases have been published yet. The developer "track main" channel follows main.' }
  }
  candidates.sort((a, b) => compareVersions(b.version!, a.version!))
  const best = candidates[0]
  const installedVersion = isVersion(installed.version) ? installed.version : null
  const cmpV = installedVersion ? compareVersions(best.version!, installedVersion) : 1
  // Never a downgrade: a release older than the install is not offered, and the note says where newer code is.
  if (cmpV < 0) return { available: null, note: `This install (${installed.version}) is newer than the newest release, ${best.tag}, so the ${channel} channel has nothing newer to offer. The developer "track main" channel follows main.` }
  const tag = await up.tag(best.tag)
  if (tag.commit === installed.sha) return { available: null, note: `You are on the newest release, ${best.tag}.` }
  let cmp = await up.compare(installed.sha, tag.commit)
  if (cmp.status === 'diverged' || cmp.status === 'unknown') {
    // Upstream rewrote its history: compare from this install's commit as upstream now knows it (see rewrittenSha).
    const moved = await rewrittenSha(up, tag.commit, installed.sha)
    if (moved) { installed = { ...installed, sha: moved }; cmp = await up.compare(moved, tag.commit) }
  }
  // A release is offered only when it contains the installed commit: never an older one, whatever its tag says.
  if (cmp.status !== 'ahead') {
    const why = cmp.status === 'behind' ? `this install already contains ${best.tag} and more`
      : cmp.status === 'identical' ? `you are on ${best.tag}`
      : `${best.tag} does not contain this install's commit ${installed.sha.slice(0, 7)} (other history, or upstream does not know it); reinstall, or use the developer "track main" channel`
    return { available: null, note: `Nothing to offer on ${channel}: ${why}.` }
  }
  const { list, total } = commitsFrom(cmp)
  const notes = best.release?.notes?.trim() || null
  const changelog = await changelogFor(up, tag.commit, installed, cmp)
  return {
    available: {
      channel, sha: tag.commit, ref: best.tag, label: best.tag, version: best.version, date: best.release?.date ?? null,
      notes, changelog, url: best.release?.url ?? null, commits: list, totalCommits: total, flags: flagsFrom(notes, cmp),
      signature: { annotated: tag.annotated, signed: tag.signed, verifiedByHost: tag.verified },
    },
    note: cmpV === 0 ? `${best.tag} was released with commits newer than this build of ${installed.version}.` : `${best.tag} is available.`,
  }
}
