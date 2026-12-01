// =============================================================================
//  HyperProx — App updates: services in a Docker Compose project
//
//  One app, one service. Arr Stack's Sonarr, Radarr, Prowlarr, Lidarr, qBittorrent, gluetun and Seerr; Immich;
//  Open WebUI; Unmanic: each runs as a container of a compose project and is updated on its own, not with the whole
//  project (the Updates page's guest-wide Docker path stays for that). This file is the provider factory and the
//  scripts it runs inside the guest; which apps there are, and where their release notes live, is app-sources.ts.
//
//  What an update does to ONE service:
//    1. pull the new image (nothing is stopped; a failed or unpublished pull changes nothing);
//    2. keep the old image under a name of its own, write its id and digest to a record, and copy the compose file
//       (and the .env file, when the version lives there) aside;
//    3. change the version in the file (`image: repo:4.0.20`, or the `.env` line a `${VERSION}` reads);
//    4. recreate that service alone (`up -d --no-deps`), and the containers that share its network (gluetun);
//    5. check: running steadily on the new image, healthy, the version it reports, its web address answering.
//  A failed step is never undone behind anyone's back: the old compose file and the old image are still there, the
//  words for putting them back are in rollback(), and the job offers the guest snapshot.
//
//  Everything that reaches a script (names, tags, paths) is checked against a strict shape first and quoted after.
// =============================================================================

import { createHash } from 'node:crypto'
import type { AppInstall, AppIssue, AppRelease, AppStepResult, AppUpdateProvider } from '../plugin-host'
import { shq } from '../shell'
import { isSafeAbsPath, isVersion } from './versions'
import { cachedFetch, githubChanges, githubReleasesApi, githubReleasesPage, plainVersion } from './changelog'

// --- What an app declares ----------------------------------------------------------------------------------

export interface ComposeServiceDef {
  /** What people call it. */
  label: string
  /** The image, without registry-independent tag: `linuxserver/sonarr` matches `lscr.io/linuxserver/sonarr:4.0.20`. */
  image: string
  /** The GitHub project whose releases are the changelog and the newest version. */
  repo: string
  /** Other images of the same project that move to the same version together (Immich's machine learning). */
  lockstep?: string[]
  /** Only versions of the major already installed are offered. */
  sameMajor?: boolean
  /** Containers that share this one's network (gluetun's) are recreated after it. */
  dependents?: boolean
  /** Its web address inside the guest, for the check after the update. */
  http?: { port: number; path: string }
  /** The page with the full notes, when it is not the GitHub releases page. */
  notesUrl?: string
  /** The image's version label is not the app's version (Ollama's says the Ubuntu release), so it is neither checked nor trusted. */
  ignoreVersionLabel?: boolean
}

export interface ComposeAppDef { id: string; name: string; services: ComposeServiceDef[] }

// --- Shapes --------------------------------------------------------------------------------------------------

const IMAGE = /^[a-z0-9][a-z0-9._-]*(?::\d{2,5})?(?:\/[a-z0-9][a-z0-9._-]*){1,5}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/
const REF = /^[A-Za-z0-9][A-Za-z0-9_.:\/-]{0,200}$/
const VARNAME = /^[A-Z_][A-Z0-9_]{0,60}$/
const SAFE_LINE = /^[\x20-\x7e]{1,300}$/
/** A tag HyperProx can move to a new version: `1.2.3`, `v1.2.3` or `version-1.2.3`. */
const PINNED = /^(v|version-)?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/

export function checkDef(d: ComposeAppDef): void {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(d.id)) throw new Error(`compose app id "${d.id}"`)
  for (const s of d.services) {
    if (!IMAGE.test(s.image) || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(s.repo)) throw new Error(`compose app ${d.id}: image or repository of ${s.label}`)
    for (const l of s.lockstep ?? []) if (!IMAGE.test(l)) throw new Error(`compose app ${d.id}: lockstep image ${l}`)
  }
}

export interface Companion { service: string; repo: string; tag: string }

export interface ComposeFacts {
  id: string
  name: string
  ref: string
  repo: string
  tag: string
  state: string
  project: string
  service: string
  workdir: string
  file: string
  /** `org.opencontainers.image.version` of the running image, as reported. */
  labelVersion: string
  /** The compose file writes this service's tag as `${NAME}` (kept in `.env`). */
  tagVar: string | null
  /** Other services of the project that move with it. */
  companions: Companion[]
  /** Which definition of the provider this install belongs to. */
  def: number
  /** The `@sha256:` the compose file pins this image to (an update re-pins it to the new image's digest). */
  digest?: string | null
}

/** The tag a new version goes under, keeping the style of the old one. Null: not a plain version tag. */
export function tagForVersion(oldTag: string, version: string): string | null {
  const m = PINNED.exec(oldTag)
  if (!m || !/^\d+\.\d+\.\d+$/.test(version) || !isVersion(version)) return null
  return `${m[1] ?? ''}${version}`
}

export const isPinnedTag = (tag: string): boolean => PINNED.test(tag)

// --- Reading (read-only) ---------------------------------------------------------------------------------------

/**
 * Prints one `@@c` line per container (running or not) whose image is one of `images`, and one `@@l` line per `image:`
 * line of that container's compose file. Nothing is changed.
 */
export function detectScript(images: string[]): string {
  for (const i of images) if (!IMAGE.test(i)) throw new Error(`not an image name: ${i}`)
  const pats = images.flatMap(i => [i, `${i}:*`, `*/${i}`, `*/${i}:*`]).join(' | ')
  return `set -u
command -v docker >/dev/null 2>&1 || exit 0
docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.config_files"}}' 2>/dev/null | while IFS='|' read -r id name image state project service workdir files; do
  case "$image" in ${pats}) ;; *) continue ;; esac
  f=$(printf %s "$files" | cut -d, -f1)
  ver=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$id" 2>/dev/null | head -n1)
  echo "@@c $id|$name|$image|$state|$project|$service|$workdir|$f|$ver"
  if [ -n "$f" ] && [ -r "$f" ]; then
    grep -E '^[[:space:]]*image:' "$f" 2>/dev/null | head -n 40 | sed "s/^/@@l $id|/"
  fi
done
true
`
}

export interface RawContainer { id: string; name: string; ref: string; state: string; project: string; service: string; workdir: string; file: string; version: string; lines: string[] }

/** Parses detectScript's output; every field came from a guest, so each is checked. */
export function parseDetect(output: string): RawContainer[] {
  const out: RawContainer[] = []
  const byId = new Map<string, RawContainer>()
  for (const line of output.split('\n')) {
    const c = /^@@c ([a-f0-9]{12,64})\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|(.*)$/.exec(line.trim())
    if (c) {
      const [, id, name, ref, state, project, service, workdir, file, version] = c
      if (!NAME.test(name) || !REF.test(ref)) continue
      const row: RawContainer = {
        id, name, ref, state: /^[a-z]{3,12}$/.test(state) ? state : 'unknown',
        project: NAME.test(project) ? project : '', service: NAME.test(service) ? service : '',
        workdir: isSafeAbsPath(workdir) ? workdir : '', file: isSafeAbsPath(file) ? file : '',
        version: version.trim().slice(0, 64), lines: [],
      }
      out.push(row); byId.set(id.slice(0, 12), row)
      continue
    }
    const l = /^@@l ([a-f0-9]{12,64})\|(.*)$/.exec(line.trim())
    if (l && SAFE_LINE.test(l[2])) byId.get(l[1].slice(0, 12))?.lines.push(l[2])
  }
  return out
}

/** `repo` and `tag` of an image reference. Digest references have no tag and are not handled. */
export function splitRef(ref: string): { repo: string; tag: string } | null {
  if (ref.includes('@') || !REF.test(ref)) return null
  const slash = ref.lastIndexOf('/')
  const colon = ref.lastIndexOf(':')
  if (colon > slash) return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) }
  return { repo: ref, tag: 'latest' }
}

/** What the compose file's `image:` lines say about a repository: a literal tag, or the variable that carries it. */
export function tagSource(lines: string[], repo: string): { literal: string; digest: string | null } | { variable: string } | null {
  for (const l of lines) {
    const m = /^\s*image:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/.exec(l)
    if (!m) continue
    const v = m[1]
    const vm = /^(.+?):\$\{([A-Z_][A-Z0-9_]*)(?::?-[^}]*)?\}$/.exec(v)
    if (vm) { if (vm[1] === repo) return { variable: vm[2] }; continue }
    const dm = /^(.+?)@(sha256:[0-9a-f]{64})$/.exec(v)
    const sp = splitRef(dm ? dm[1] : v)
    if (sp && sp.repo === repo) return { literal: sp.tag, digest: dm ? dm[2] : null }
  }
  return null
}

const keyOf = (project: string, service: string, name: string) => createHash('sha1').update(`compose:${project}:${service}:${name}`).digest('hex').slice(0, 12)
const matches = (repo: string, image: string) => repo === image || repo.endsWith(`/${image}`)

/** The installs of one provider, from the containers found. Lockstep images ride with their primary. */
export function installsFrom(raws: RawContainer[], defs: ComposeServiceDef[]): Array<{ facts: ComposeFacts; version: string | null }> {
  const out: Array<{ facts: ComposeFacts; version: string | null }> = []
  defs.forEach((def, di) => {
    for (const r of raws) {
      const sp = splitRef(r.ref)
      if (!sp || !matches(sp.repo, def.image)) continue
      const src = r.lines.length ? tagSource(r.lines, sp.repo) : null
      const companions: Companion[] = !r.project ? [] : raws.flatMap(o => {
        if (o === r || o.project !== r.project || !o.service) return []
        const s = splitRef(o.ref)
        return s && (def.lockstep ?? []).some(l => matches(s.repo, l)) ? [{ service: o.service, repo: s.repo, tag: s.tag }] : []
      })
      const facts: ComposeFacts = {
        id: r.id, name: r.name, ref: r.ref, repo: sp.repo, tag: sp.tag, state: r.state, project: r.project, service: r.service,
        workdir: r.workdir, file: r.file, labelVersion: r.version,
        tagVar: src && 'variable' in src ? src.variable : null, companions, def: di, digest: src && 'literal' in src ? src.digest : null,
      }
      out.push({ facts, version: PINNED.test(sp.tag) ? plainVersion(sp.tag) : plainVersion(r.version) })
    }
  })
  return out
}

// --- The plan for one install ---------------------------------------------------------------------------------------

/** One edit: on the single line of `file` that starts with `lead` and holds `old`, write `neu`. */
/** `pin`: the image whose digest, read after the pull, is written after `neu` as `@sha256:...` (a compose file that pins by digest). */
export interface Swap { file: string; lead: string; old: string; neu: string; pin?: string }

export interface UpgradePlan {
  facts: ComposeFacts
  version: string
  /** Images to pull, primary first (the new tag, or the same floating tag). */
  images: string[]
  swaps: Swap[]
  /** The primary service and its companions: recreated together, with `--no-deps`. */
  services: string[]
  dependents: boolean
  floating: boolean
  /** Whether the image's version label is checked against `version` (before and after). */
  trustLabel: boolean
}

/** What to do for `version`, or why it cannot be done. */
export function planUpgrade(facts: ComposeFacts, version: string, dependents: boolean, trustLabel = true): { plan: UpgradePlan } | { refuse: string } {
  if (!isVersion(version) || !/^\d+\.\d+\.\d+$/.test(version)) return { refuse: `${version} is not a plain version` }
  if (!facts.project || !facts.service || !facts.workdir || !facts.file) {
    return { refuse: 'it was started with docker run, not with docker compose, so HyperProx cannot recreate it with the same settings' }
  }
  const services = [facts.service, ...facts.companions.map(c => c.service)]
  const all = [{ repo: facts.repo, tag: facts.tag }, ...facts.companions]
  if (!isPinnedTag(facts.tag)) {
    // A floating tag (latest, release): the same reference is pulled again and the service recreated on the new image.
    return { plan: { facts, version, images: all.map(a => `${a.repo}:${a.tag}`), swaps: [], services, dependents, floating: true, trustLabel } }
  }
  const newTag = tagForVersion(facts.tag, version)
  if (!newTag) return { refuse: `its tag "${facts.tag}" is not a plain version tag` }
  const images = all.map(a => `${a.repo}:${newTag}`)
  const swaps: Swap[] = facts.tagVar
    ? [{ file: `${facts.workdir}/.env`, lead: `^[ \\t]*${facts.tagVar}=`, old: facts.tag, neu: newTag }]
    : all.map((a, i) => ({ file: facts.file, lead: '^[ \\t]*image:', old: `${a.repo}:${a.tag}${i === 0 && facts.digest ? `@${facts.digest}` : ''}`, neu: `${a.repo}:${newTag}`, ...(i === 0 && facts.digest ? { pin: `${a.repo}:${newTag}` } : {}) }))
  return { plan: { facts, version, images, swaps, services, dependents, floating: false, trustLabel } }
}

// --- The scripts -----------------------------------------------------------------------------------------------------

export const RECORD_DIR = '/var/lib/hyperprox/app-updates'

const SWAP_AWK = String.raw`{ line=$0; i=index(line,old)
  if (i>0 && line ~ lead) { r=substr(line,i+length(old),1); if (r=="" || r ~ /[^A-Za-z0-9._-]/) { line=substr(line,1,i-1) neu substr(line,i+length(old)); n++ } }
  print line } END { if (n!=1) exit 3 }`

function checkPlan(p: UpgradePlan): void {
  const f = p.facts
  if (!NAME.test(f.project) || !NAME.test(f.service) || !isSafeAbsPath(f.workdir) || !isSafeAbsPath(f.file) || !/^[a-f0-9]{12,64}$/.test(f.id)) throw new Error('compose facts')
  for (const i of p.images) if (!REF.test(i)) throw new Error(`image ${i}`)
  for (const s of p.services) if (!NAME.test(s)) throw new Error(`service ${s}`)
  if (f.tagVar && !VARNAME.test(f.tagVar)) throw new Error('tag variable')
  for (const s of p.swaps) {
    if (!isSafeAbsPath(s.file) || !/^[A-Za-z0-9._:@\/-]+$/.test(s.old) || !/^[A-Za-z0-9._:\/-]+$/.test(s.neu) || (s.pin !== undefined && !REF.test(s.pin))) throw new Error('swap')
    if (!/^\^\[ \\t\]\*(image:|[A-Z_][A-Z0-9_]*=)$/.test(s.lead)) throw new Error('swap lead')
  }
}

// `C` is a function, not a string: the quotes shq puts round the names would stay in a string, and compose would be asked
// for a project called 'arrstack' with the quotes in it (it refuses that: "invalid project name").
const head = (f: ComposeFacts) => `set -u
cd ${shq(f.workdir)} || { echo "the project folder ${f.workdir} is gone; nothing was changed"; exit 1; }
if docker compose version >/dev/null 2>&1; then DC="docker compose"; elif command -v docker-compose >/dev/null 2>&1; then DC="docker-compose"; else echo "docker compose is not installed in this guest; nothing was changed"; exit 1; fi
C() { $DC -p ${shq(f.project)} -f ${shq(f.file)} "$@"; }
`

/** The read-only check before an update: can each edit be made, is there room, is compose there. Prints HP_ lines. */
export function preflightScript(p: UpgradePlan): string {
  checkPlan(p)
  const swaps = p.swaps.map((s, i) => `awk -v old=${shq(s.old)} -v neu=${shq(s.neu)} -v lead=${shq(s.lead)} ${shq(SWAP_AWK)} ${shq(s.file)} >/dev/null 2>&1 && echo HP_SWAP_${i}=ok || echo HP_SWAP_${i}=no`).join('\n')
  return `set -u
if docker compose version >/dev/null 2>&1 || command -v docker-compose >/dev/null 2>&1; then echo HP_COMPOSE=1; fi
[ -d ${shq(p.facts.workdir)} ] && echo HP_DIR=1
[ -w ${shq(p.facts.file)} ] && echo HP_WRITABLE=1
echo "HP_FREE_KB=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2{print $4}')"
echo "HP_STATE=$(docker inspect --format '{{.State.Status}}' ${shq(p.facts.id)} 2>/dev/null)"
${swaps}
`
}

/** The update itself. Pulls first; everything after the pull is reversible from the files it keeps. */
export function applyScript(p: UpgradePlan, stamp: string): string {
  checkPlan(p)
  if (!/^\d{8}-\d{6}$/.test(stamp)) throw new Error('stamp')
  const f = p.facts
  const oldTagSafe = f.tag.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60)
  const files = [...new Set(p.swaps.map(s => s.file))]
  const restore = files.map(x => `cp -p ${shq(`${x}.hp-before-${stamp}`)} ${shq(x)} 2>/dev/null`).join('; ') || 'true'
  const pulls = p.images.map(i => `docker pull ${shq(i)} || { echo "could not pull ${i}; nothing was changed"; exit 1; }`).join('\n')
  const labelCheck = p.floating || !p.trustLabel ? '' : p.images.map(i => `LBL=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' ${shq(i)} 2>/dev/null | head -n1)
case "$LBL" in ''|*${p.version}*) ;; *) echo "${i} reports version $LBL, not ${p.version}; nothing was changed"; exit 1 ;; esac`).join('\n')
  const digests = p.swaps.filter(s => s.pin).map(s => `NEWDIG=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' ${shq(s.pin!)} 2>/dev/null | sed -n 's/^.*@\\(sha256:[0-9a-f]\\{64\\}\\)$/\\1/p' | head -n1)
[ -n "$NEWDIG" ] || { echo "could not read the digest of ${s.pin}; nothing was changed"; exit 1; }`).join('\n')
  const swaps = p.swaps.map(s => `awk -v old=${shq(s.old)} -v neu=${shq(s.neu)}${s.pin ? '"@$NEWDIG"' : ''} -v lead=${shq(s.lead)} ${shq(SWAP_AWK)} ${shq(s.file)} > ${shq(`${s.file}.hp-new`)} || { echo "could not find ${s.old} exactly once in ${s.file}; putting it back"; rm -f ${shq(`${s.file}.hp-new`)}; ${restore}; echo HP_RESTORED=1; exit 1; }
cat ${shq(`${s.file}.hp-new`)} > ${shq(s.file)} && rm -f ${shq(`${s.file}.hp-new`)}`).join('\n')
  const svc = p.services.map(shq).join(' ')
  const backups = files.map(x => `cp -p ${shq(x)} ${shq(`${x}.hp-before-${stamp}`)} || { echo "could not keep a copy of ${x}; nothing was changed"; exit 1; }`).join('\n')
  return `${head(f)}CID=${shq(f.id)}
echo "pulling ${p.images.join(' ')} (nothing is stopped yet)"
${pulls}
${labelCheck}
${digests}
FULLID=$(docker inspect --format '{{.Id}}' "$CID" 2>/dev/null)
OLDIMG=$(docker inspect --format '{{.Image}}' "$CID" 2>/dev/null)
OLDDIG=$(docker image inspect --format '{{join .RepoDigests ","}}' "$OLDIMG" 2>/dev/null)
DEPS=""
${p.dependents ? `DEPS=$(docker ps -aq | xargs -r docker inspect --format '{{.HostConfig.NetworkMode}} {{index .Config.Labels "com.docker.compose.service"}}' 2>/dev/null | awk -v id="container:$FULLID" '$1==id{print $2}' | grep -E '^[A-Za-z0-9][A-Za-z0-9_.-]*$' | tr '\\n' ' ')` : ''}
mkdir -p ${shq(RECORD_DIR)}
docker tag "$OLDIMG" ${shq(`hyperprox-previous/${f.service.toLowerCase()}:${oldTagSafe}`)} 2>/dev/null || true
printf '{"at":"%s","project":%s,"service":%s,"services":%s,"oldVersion":%s,"oldRef":%s,"oldImageId":"%s","oldDigests":"%s","filesKept":%s}\\n' "${stamp}" ${shq(JSON.stringify(f.project))} ${shq(JSON.stringify(f.service))} ${shq(JSON.stringify(p.services))} ${shq(JSON.stringify(plainVersion(isPinnedTag(f.tag) ? f.tag : f.labelVersion) ?? ''))} ${shq(JSON.stringify(f.ref))} "$OLDIMG" "$OLDDIG" ${shq(JSON.stringify(files.map(x => `${x}.hp-before-${stamp}`)))} > ${shq(`${RECORD_DIR}/${f.project}-${f.service}.json`)}
${backups}
${swaps}
C config -q || { echo "the compose file no longer reads cleanly after the change; putting it back"; ${restore}; echo HP_RESTORED=1; exit 1; }
if ! C up -d --no-deps ${svc}; then
  echo "the service did not come up on the new image; putting the old files back"
  ${restore}
  C up -d --no-deps ${svc} || true
  echo HP_RESTORED=retried
  exit 1
fi
${p.dependents ? `if [ -n "$DEPS" ]; then echo "recreating what shares its network: $DEPS"; C up -d --no-deps --force-recreate $DEPS || { echo "could not recreate $DEPS"; exit 1; }; fi` : ''}
echo "updated ${f.service} to ${p.version}"
`
}

// --- Going back --------------------------------------------------------------------------------------------------------

/** What an update left behind to go back to: read from the record it wrote. Every field came from a guest, so each is checked. */
export interface UpdateRecord { at: string; project: string; service: string; services: string[]; oldVersion: string | null; oldRef: string; oldImageId: string; filesKept: string[] }

export const READ_RECORD_SCRIPT = (f: Pick<ComposeFacts, 'project' | 'service'>): string => {
  if (!NAME.test(f.project) || !NAME.test(f.service)) throw new Error('record name')
  return `cat ${shq(`${RECORD_DIR}/${f.project}-${f.service}.json`)} 2>/dev/null | head -c 6000; true`
}

export function parseRecord(out: string, facts: Pick<ComposeFacts, 'project' | 'service'>): UpdateRecord | null {
  let j: any
  try { j = JSON.parse(out.trim()) } catch { return null }
  if (!j || typeof j !== 'object') return null
  const at = String(j.at ?? '')
  const kept = Array.isArray(j.filesKept) ? j.filesKept.map(String) : []
  const services = Array.isArray(j.services) && j.services.length ? j.services.map(String) : [facts.service]
  const oldVersion = typeof j.oldVersion === 'string' && /^\d+\.\d+\.\d+$/.test(j.oldVersion) ? j.oldVersion : null
  if (!/^\d{8}-\d{6}$/.test(at) || j.project !== facts.project || j.service !== facts.service) return null
  if (!REF.test(String(j.oldRef ?? '')) || !/^sha256:[a-f0-9]{64}$/.test(String(j.oldImageId ?? ''))) return null
  if (!kept.length || kept.length > 4 || !kept.every((k: string) => isSafeAbsPath(k) && /\.hp-before-\d{8}-\d{6}$/.test(k))) return null
  if (!services.every((x: string) => NAME.test(x))) return null
  return { at, project: j.project, service: j.service, services, oldVersion, oldRef: j.oldRef, oldImageId: j.oldImageId, filesKept: kept }
}

/** Read-only: are the old image and the kept copies still there. Prints HP_ lines. */
export function recordCheckScript(r: UpdateRecord): string {
  return `docker image inspect ${shq(r.oldImageId)} >/dev/null 2>&1 && echo HP_IMG=1
ok=1; ${r.filesKept.map(k => `[ -r ${shq(k)} ] || ok=0`).join('; ')}; [ "$ok" = 1 ] && echo HP_FILES=1
true
`
}

/** Put the old version back: the kept copies over the compose file (and .env), the old image under its old name, the service recreated without pulling. */
export function restoreScript(f: ComposeFacts, r: UpdateRecord, stamp: string): string {
  if (!NAME.test(f.project) || !NAME.test(f.service) || !isSafeAbsPath(f.workdir) || !isSafeAbsPath(f.file) || !/^\d{8}-\d{6}$/.test(stamp)) throw new Error('restore facts')
  const pairs = r.filesKept.map(k => ({ kept: k, file: k.replace(/\.hp-before-\d{8}-\d{6}$/, '') }))
  for (const x of pairs) if (!isSafeAbsPath(x.file)) throw new Error('restore file')
  const svc = r.services.map(shq).join(' ')
  const put = pairs.map(x => `cp -p ${shq(x.file)} ${shq(`${x.file}.hp-undone-${stamp}`)} || { echo "could not keep a copy of ${x.file}; nothing was changed"; exit 1; }`).join('\n')
  const undo = pairs.map(x => `cp -p ${shq(`${x.file}.hp-undone-${stamp}`)} ${shq(x.file)} 2>/dev/null`).join('; ')
  const copyBack = pairs.map(x => `cp -p ${shq(x.kept)} ${shq(x.file)} || { echo "could not put ${x.file} back"; ${undo}; exit 1; }`).join('\n')
  return `${head(f)}docker image inspect ${shq(r.oldImageId)} >/dev/null 2>&1 || { echo "the old image is no longer on this guest; nothing was changed"; exit 1; }
${pairs.map(x => `[ -r ${shq(x.kept)} ] || { echo "the saved copy of ${x.file} is gone; nothing was changed"; exit 1; }`).join('\n')}
${put}
${copyBack}
docker tag ${shq(r.oldImageId)} ${shq(r.oldRef)} || { echo "could not name the old image again; putting the file back"; ${undo}; exit 1; }
C config -q || { echo "the old compose file does not read cleanly; putting the newer one back"; ${undo}; exit 1; }
if ! C up -d --no-deps --pull never ${svc}; then
  echo "the old version did not come up; putting the newer file back"
  ${undo}
  C up -d --no-deps --pull never ${svc} || true
  exit 1
fi
mv ${shq(`${RECORD_DIR}/${f.project}-${f.service}.json`)} ${shq(`${RECORD_DIR}/${f.project}-${f.service}.json.rolled-back-${stamp}`)} 2>/dev/null || true
echo "put ${r.oldRef} back"
`
}

// --- The provider -------------------------------------------------------------------------------------------------

const imagesOf = (d: ComposeAppDef) => [...new Set(d.services.flatMap(s => [s.image, ...(s.lockstep ?? [])]))]
const factsOf = (i: AppInstall) => i.facts as unknown as ComposeFacts

export interface ComposeProviderOptions { now?: () => Date }

export function composeProvider(def: ComposeAppDef, opts: ComposeProviderOptions = {}): AppUpdateProvider {
  checkDef(def)
  const now = opts.now ?? (() => new Date())
  const stamp = () => now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')
  const defOf = (f: ComposeFacts) => def.services[f.def]
  const planFor = (i: AppInstall, version: string) => planUpgrade(factsOf(i), version, !!defOf(factsOf(i)).dependents, !defOf(factsOf(i)).ignoreVersionLabel)

  const provider: AppUpdateProvider = {
    id: def.id,
    name: def.name,

    async detect(ctx) {
      const raws = parseDetect((await ctx.run(detectScript(imagesOf(def)), { timeoutMs: 60_000 })).output)
      return installsFrom(raws, def.services).map(({ facts, version }): AppInstall => {
        const d = def.services[facts.def]
        const compose = facts.project ? `compose project ${facts.project}, service ${facts.service}` : 'started with docker run'
        return {
          key: keyOf(facts.project, facts.service, facts.name), name: d.label, installed: version ?? 'unknown',
          location: facts.workdir || facts.name, runAs: 'root', service: null, running: facts.state === 'running',
          how: `A container (${compose}) on ${facts.ref}${isPinnedTag(facts.tag) ? '' : '; its tag is not a version, so it follows what the registry serves'}.`,
          facts: facts as unknown as Record<string, unknown>,
        }
      })
    },

    async latest(install, ctx): Promise<AppRelease> {
      const d = defOf(factsOf(install))
      const url = githubReleasesApi(d.repo)
      const rels = await cachedFetch(u => ctx.fetchJson(u), url)
      const c = githubChanges(rels, install.installed, { sameMajor: d.sameMajor })
      return { latest: c.latest, notes: c.notes, isSecurity: false, notesUrl: d.notesUrl ?? githubReleasesPage(d.repo) }
    },

    async preflight(install, target, ctx): Promise<AppIssue[]> {
      const f = factsOf(install)
      const d = defOf(f)
      const issues: AppIssue[] = []
      if (!f.project) issues.push({ message: `${d.label} was started with docker run, not with docker compose, so HyperProx cannot recreate it with the same settings. Update it from the guest.`, blocking: true })
      if (f.state !== 'running') issues.push({ message: `${d.label} is not running. HyperProx only updates what runs, so it never starts something you stopped on purpose.`, blocking: true })
      if (!target || !f.project) return issues
      const planned = planFor(install, target)
      if ('refuse' in planned) return [...issues, { message: `${d.label}: ${planned.refuse}.`, blocking: true }]
      const r = await ctx.run(preflightScript(planned.plan), { timeoutMs: 60_000 })
      if (!/^HP_COMPOSE=1$/m.test(r.output)) issues.push({ message: 'docker compose is not installed in the guest', blocking: true })
      if (!/^HP_DIR=1$/m.test(r.output) || !/^HP_WRITABLE=1$/m.test(r.output)) issues.push({ message: `the compose file ${f.file} cannot be written`, blocking: true })
      planned.plan.swaps.forEach((s, i) => {
        if (!new RegExp(`^HP_SWAP_${i}=ok$`, 'm').test(r.output)) issues.push({ message: `the version ${s.old} is not written exactly once in ${s.file}, so HyperProx cannot change it safely`, blocking: true })
      })
      const free = Number(/^HP_FREE_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
      if (Number.isFinite(free) && free < 2 * 1024 * 1024) issues.push({ message: `only ${(free / 1024 / 1024).toFixed(1)} GB is free for Docker images; the new image needs room next to the old one`, blocking: true })
      if (d.dependents) issues.push({ message: `Everything that shares ${d.label}'s network restarts with it, so its downloads or connections pause for a minute.`, blocking: false })
      if (f.companions.length) issues.push({ message: `${f.companions.map(c => c.service).join(', ')} moves to the same version at the same time.`, blocking: false })
      return issues
    },

    async baseline(install, ctx) {
      const f = factsOf(install)
      const r = await ctx.run(`docker inspect --format '{{.Image}}|{{.RestartCount}}' ${shq(f.id)} 2>/dev/null`, { timeoutMs: 20_000 })
      const [image, restarts] = r.output.trim().split('|')
      return { image: image ?? null, restarts: Number(restarts) || 0 }
    },

    async apply(install, version, ctx): Promise<AppStepResult> {
      const planned = planFor(install, version)
      if ('refuse' in planned) return { ok: false, message: `${planned.refuse}; nothing was changed` }
      const plan = planned.plan
      ctx.log([
        `Pull ${plan.images.join(', ')} (nothing is stopped until the pull has worked).`,
        `Keep the old image, a record of its digest and a copy of ${[...new Set(plan.swaps.map(s => s.file))].join(', ') || 'the compose file'}.`,
        ...(plan.swaps.length ? [`Write ${plan.swaps.map(s => s.neu).join(', ')} in place of ${plan.swaps.map(s => s.old).join(', ')}.`] : []),
        `Recreate ${plan.services.join(', ')}${plan.dependents ? ' and whatever shares its network' : ''}.`,
      ].join('\n'))
      const r = await ctx.run(applyScript(plan, stamp()), { timeoutMs: 1_200_000 })
      const out = r.output.slice(-6000)
      if (r.timedOut) return { ok: false, message: 'the update did not finish in 20 minutes; check the service by hand', output: out }
      if (r.code !== 0) {
        const why = r.output.split('\n').filter(l => l.trim() && !/^HP_RESTORED=/.test(l)).slice(-1)[0] ?? 'the update failed'
        const restored = /^HP_RESTORED=(1|retried)$/m.exec(r.output)?.[1]
        // Said plainly: what state the files and the service are in, so nobody restores by hand what is already restored.
        if (restored === '1') return { ok: false, restored: true, message: `${install.name} was not updated: ${why.slice(0, 160)}. Your compose file is back to how it was; ${install.name} is still on ${install.installed} and running.`, output: out }
        if (restored === 'retried') return { ok: false, restored: true, message: `${install.name} was not updated: ${why.slice(0, 160)}. Your compose file is back to how it was, and ${install.name} was started again on ${install.installed}.`, output: out }
        return { ok: false, message: why.slice(0, 200), output: out }
      }
      return { ok: true, message: `${install.name} recreated on ${version}`, output: out }
    },

    async verify(install, version, ctx, baseline): Promise<AppStepResult> {
      const f = factsOf(install)
      const d = defOf(f)
      const before = baseline as { image?: string | null; restarts?: number } | null
      const names = [f.service, ...f.companions.map(c => c.service)]
      const inspect = (svc: string) => `docker ps -aq --filter ${shq(`label=com.docker.compose.project=${f.project}`)} --filter ${shq(`label=com.docker.compose.service=${svc}`)} | head -n1 | xargs -r docker inspect --format '{{.State.Status}}|{{.State.Restarting}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{index .Config.Labels "org.opencontainers.image.version"}}|{{.Config.Image}}|{{.Image}}|{{.RestartCount}}'`
      const notes: string[] = []
      let first: { restarts: number } | null = null
      for (const svc of names) {
        let last = ''
        let ok = false
        for (let i = 0; i < 30 && !ok; i++) {
          const r = await ctx.run(inspect(svc), { timeoutMs: 20_000 })
          last = r.output.trim()
          const [status, restarting, health, label, , image, rc] = last.split('|')
          const sees = plainVersion(label)
          const versionOk = d.ignoreVersionLabel || !label || !sees || sees === version || (!isPinnedTag(f.tag) && isVersion(sees))
          ok = status === 'running' && restarting === 'false' && (health === '' || health === 'healthy') && versionOk
          if (ok && svc === f.service) {
            if (before?.image && image === before.image) return { ok: false, message: `${svc} still runs the old image` }
            first = { restarts: Number(rc) || 0 }
          }
          if (!ok) await ctx.sleep(6_000)
        }
        if (!ok) return { ok: false, message: `${svc} is not running steadily on ${version} (${last || 'no container found'})` }
        notes.push(`${svc} runs on ${version}${last.split('|')[2] === 'healthy' ? ' and reports healthy' : ''}`)
      }
      // Steady: still running a few seconds later, and not restarting in a loop.
      await ctx.sleep(8_000)
      const again = (await ctx.run(inspect(f.service), { timeoutMs: 20_000 })).output.trim().split('|')
      if (again[0] !== 'running' || again[1] !== 'false' || (first && (Number(again[6]) || 0) > first.restarts)) return { ok: false, message: `${f.service} came up and then stopped or restarted` }
      notes.push('still running after a pause, no restarts')
      if (d.http) {
        let answered = ''
        for (let i = 0; i < 12 && !answered; i++) {
          const r = await ctx.run(`curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:${d.http.port}${d.http.path}`, { timeoutMs: 20_000 })
          const code = r.output.trim()
          if (/^[23]\d\d$/.test(code)) answered = code
          else await ctx.sleep(5_000)
        }
        if (!answered) return { ok: false, message: `${f.service} runs, but its web address (port ${d.http.port}) does not answer` }
        notes.push(`its web address answers (HTTP ${answered})`)
      }
      return { ok: true, message: `${install.name} ${version} verified`, output: notes.join('\n') }
    },

    async previous(install, ctx) {
      const f = factsOf(install)
      if (!f.project) return null
      const rec = parseRecord((await ctx.run(READ_RECORD_SCRIPT(f), { timeoutMs: 20_000 })).output, f)
      if (!rec || !rec.oldVersion) return null
      const chk = await ctx.run(recordCheckScript(rec), { timeoutMs: 20_000 })
      if (!/^HP_IMG=1$/m.test(chk.output) || !/^HP_FILES=1$/m.test(chk.output)) return null
      // Only while it is a way back: not the version already running, and not older than a month.
      if (rec.oldVersion === install.installed) return null
      const t = rec.at.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3T$4:$5:$6Z')
      if (Date.now() - Date.parse(t) > 30 * 86_400_000) return null
      return { version: rec.oldVersion, at: t }
    },

    async restore(install, ctx): Promise<AppStepResult> {
      const f = factsOf(install)
      if (!f.project) return { ok: false, message: 'it was started with docker run, so HyperProx kept nothing to go back to' }
      const rec = parseRecord((await ctx.run(READ_RECORD_SCRIPT(f), { timeoutMs: 20_000 })).output, f)
      if (!rec || !rec.oldVersion) return { ok: false, message: `HyperProx kept nothing to go back to for ${install.name}` }
      const chk = await ctx.run(recordCheckScript(rec), { timeoutMs: 20_000 })
      if (!/^HP_IMG=1$/m.test(chk.output)) return { ok: false, message: 'the old image is no longer on this guest, so it cannot be put back' }
      if (!/^HP_FILES=1$/m.test(chk.output)) return { ok: false, message: 'the saved copy of the compose file is gone, so it cannot be put back' }
      ctx.log(`Put ${rec.oldRef} back: the saved compose file, the old image, ${rec.services.join(', ')} recreated without pulling.`)
      const r = await ctx.run(restoreScript(f, rec, stamp()), { timeoutMs: 600_000 })
      const out = r.output.slice(-4000)
      if (r.timedOut) return { ok: false, message: 'putting the old version back did not finish in 10 minutes; check the service by hand', output: out }
      if (r.code !== 0) return { ok: false, message: (r.output.split('\n').filter(l => l.trim()).slice(-1)[0] ?? 'putting the old version back failed').slice(0, 200), output: out }
      // The same proof as after an update, for the old version.
      const sp = splitRef(rec.oldRef)
      const back: AppInstall = { ...install, installed: rec.oldVersion, facts: { ...f, tag: sp?.tag ?? f.tag, ref: rec.oldRef } as unknown as Record<string, unknown> }
      const v = await provider.verify(back, rec.oldVersion, ctx, null)
      return v.ok ? { ok: true, message: `${install.name} is back on ${rec.oldVersion}`, output: [out, v.output ?? ''].filter(Boolean).join('\n') } : { ok: false, message: `the old version is back but the check failed: ${v.message}`, output: out }
    },

    rollback(install, snapshot) {
      const f = factsOf(install)
      const where = `${RECORD_DIR}/${f.project}-${f.service}.json`
      const by = `Put the compose file back from its copy (${f.tagVar ? `${f.workdir}/.env` : f.file}.hp-before-<time>, next to it), then run: docker compose -p ${f.project} -f ${f.file} up -d --no-deps ${f.service}. The old image is still on the guest as hyperprox-previous/${f.service.toLowerCase()}; its id and digest are in ${where}.`
      return snapshot ? `Roll the guest back to the snapshot ${snapshot}. Or, without a roll back: ${by}` : `No snapshot was possible. ${by}`
    },
  }
  return provider
}
