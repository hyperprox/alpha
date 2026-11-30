// =============================================================================
//  HyperProx — App updates: Jellyfin
//
//  Jellyfin installed by the Catalogue (or the same way): the official image, pinned by its major.minor tag in
//  /opt/app/docker-compose.yml. The newest release and its changelog come from the project's GitHub releases. An update:
//    1. pull the new image (nothing is stopped; a failed pull changes nothing);
//    2. copy the compose file aside and keep the old image's id;
//    3. move the tag, recreate the one service;
//    4. check it answers on that version and stays up; a failed step puts the compose file back.
//  The library and settings live in /opt/app/config and are never touched. Before updating it counts the transcodes
//  running now (an update restarts the server and ends every stream).
// =============================================================================

import type { AppInstall, AppIssue, AppRelease, AppStepResult, AppUpdateProvider } from '../plugin-host'
import { cachedFetch, githubChanges, githubReleasesApi, githubReleasesPage } from './changelog'

export const JELLYFIN_REPO = 'jellyfin/jellyfin'
const DIR = '/opt/app'
const FILE = `${DIR}/docker-compose.yml`

/** `12.4` or `12.4.1` or `v12.4` -> `12.4` (Jellyfin's image tags are major.minor), else null. */
export function jfVersion(raw: unknown): string | null {
  const m = /^v?(\d{1,3})\.(\d{1,3})(?:\.\d{1,6})?$/.exec(typeof raw === 'string' ? raw.trim() : '')
  return m ? `${m[1]}.${m[2]}` : null
}

export function jfCompare(a: string, b: string): number {
  const [a1, a2] = a.split('.').map(Number), [b1, b2] = b.split('.').map(Number)
  return a1 - b1 || a2 - b2
}

export const DETECT_SCRIPT = `
[ -f ${FILE} ] || { echo HP_NONE=1; exit 0; }
TAG=$(sed -n 's#^ *image: *jellyfin/jellyfin:\\([A-Za-z0-9._-]*\\) *$#\\1#p' ${FILE} | head -1)
[ -n "$TAG" ] || { echo HP_NONE=1; exit 0; }
echo "HP_TAG=$TAG"
echo "HP_VER=$(curl -s -m 8 http://127.0.0.1:8096/System/Info/Public 2>/dev/null | sed -n 's/.*"Version":"\\([^"]*\\)".*/\\1/p' | head -1)"
echo "HP_RUN=$(cd ${DIR} && docker compose ps --status running --services 2>/dev/null | grep -c '^jellyfin$')"
`

export function parseDetect(out: string): { tag: string; version: string | null; running: boolean } | null {
  if (/^HP_NONE=1$/m.test(out)) return null
  const tag = /^HP_TAG=(.+)$/m.exec(out)?.[1]?.trim() ?? ''
  if (!tag) return null
  const version = jfVersion(/^HP_VER=(.*)$/m.exec(out)?.[1]) ?? jfVersion(tag)
  return { tag, version, running: /^HP_RUN=[1-9]/m.test(out) }
}

/** The upgrade script. The old compose file is the rollback; the image is pulled before anything is stopped. */
export function upgradeScript(version: string, stamp: string): string {
  if (!/^\d{1,3}\.\d{1,3}$/.test(version)) throw new Error('not a Jellyfin version')
  if (!/^[0-9]{8}-[0-9]{6}$/.test(stamp)) throw new Error('bad stamp')
  return `set -u
cd ${DIR} || exit 1
cp -p docker-compose.yml docker-compose.yml.hyperprox-${stamp}
OLD=$(docker inspect -f '{{.Image}}' $(docker compose ps -q jellyfin) 2>/dev/null | head -1)
echo "old image: $OLD"
restore() { cp -p docker-compose.yml.hyperprox-${stamp} docker-compose.yml; }
sed -i "s#^\\( *image: *jellyfin/jellyfin:\\).*#\\1${version}#" docker-compose.yml
grep -q "image: *jellyfin/jellyfin:${version}\\$" docker-compose.yml || { restore; echo "could not change the tag; nothing was changed"; exit 1; }
if ! docker compose pull -q jellyfin; then restore; echo "the image could not be pulled; nothing was changed"; exit 1; fi
if ! docker compose up -d --no-deps jellyfin; then restore; docker compose up -d --no-deps jellyfin || true; echo "could not start the new version; the old compose file is back"; exit 1; fi
echo "installed ${version}"
`
}

const idleCheck = `echo "HP_FFMPEG=$(docker top jellyfin 2>/dev/null | grep -c ffmpeg)"`

export const jellyfinProvider: AppUpdateProvider = {
  id: 'jellyfin',
  name: 'Jellyfin',

  async detect(ctx) {
    const p = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 40_000 })).output)
    if (!p || !p.version) return []
    return [{
      key: 'a3f1a3f1a3f1', name: 'Jellyfin', installed: p.version, location: DIR, runAs: 'root', service: 'docker.service', running: p.running,
      how: 'The official Docker image, pinned in /opt/app/docker-compose.yml.', facts: { tag: p.tag },
    }]
  },

  async latest(install, ctx): Promise<AppRelease> {
    const rels = await cachedFetch(u => ctx.fetchJson(u), githubReleasesApi(JELLYFIN_REPO, 30))
    const c = githubChanges(rels, install.installed)
    const v = jfVersion(c.latest)
    const newer = v !== null && jfCompare(v, install.installed) > 0
    return { latest: v, notes: newer ? c.notes : [], isSecurity: false, notesUrl: githubReleasesPage(JELLYFIN_REPO) }
  },

  async preflight(install, target, ctx): Promise<AppIssue[]> {
    const issues: AppIssue[] = []
    if (!install.running) issues.push({ message: 'Jellyfin is not running. HyperProx only updates what runs.', blocking: true })
    if (!target) return issues
    const r = await ctx.run(`${idleCheck}\necho "HP_FREE_KB=$(df -Pk ${DIR} | awk 'NR==2{print $4}')"\ncommand -v docker >/dev/null && echo HP_DOCKER=1`, { timeoutMs: 40_000 })
    if (!/^HP_DOCKER=1$/m.test(r.output)) issues.push({ message: 'docker is not installed in the guest', blocking: true })
    const free = Number(/^HP_FREE_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
    if (Number.isFinite(free) && free < 1024 * 1024) issues.push({ message: `only ${(free / 1024 / 1024).toFixed(1)} GB is free for the new image`, blocking: true })
    const n = Number(/^HP_FFMPEG=(\d+)$/m.exec(r.output)?.[1] ?? 0)
    if (n > 0) issues.push({ message: `Jellyfin is transcoding for someone right now. Updating restarts it and ends their stream for a minute. Update anyway, or wait until it is idle.`, blocking: false, busy: true })
    return issues
  },

  async apply(install, version, ctx): Promise<AppStepResult> {
    const stamp = new Date(ctx.now()).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    ctx.log([`Pull the Jellyfin ${version} image (nothing is stopped yet).`, 'Copy the compose file aside, move the tag, recreate only the Jellyfin service.', 'The library and settings in /opt/app/config are not touched.'].join('\n'))
    const r = await ctx.run(upgradeScript(version, stamp), { timeoutMs: 1_200_000 })
    const out = r.output.slice(-6000)
    if (r.timedOut) return { ok: false, message: 'the update did not finish in 20 minutes; Jellyfin may be stopped', output: out }
    if (r.code !== 0) return { ok: false, message: (r.output.trim().split('\n').slice(-1)[0] ?? 'the update failed').slice(0, 200), output: out }
    return { ok: true, message: `Jellyfin ${version} installed`, output: out }
  },

  async verify(_install, version, ctx): Promise<AppStepResult> {
    const ask = async () => parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 40_000 })).output)
    let d = null as Awaited<ReturnType<typeof ask>>
    for (let i = 0; i < 30; i++) { d = await ask(); if (d?.version === version && d.running) break; await ctx.sleep(4_000) }
    if (!d || d.version !== version) return { ok: false, message: `Jellyfin does not answer on ${version} (it says ${d?.version ?? 'nothing'})` }
    await ctx.sleep(5_000)
    const again = await ask()
    if (again?.version !== version || !again.running) return { ok: false, message: 'Jellyfin stopped answering a few seconds after it came up' }
    return { ok: true, message: `Jellyfin ${version} verified`, output: 'answers on that version and stayed up' }
  },

  rollback(_install, snapshot) {
    const by = 'Put the compose file back: cp /opt/app/docker-compose.yml.hyperprox-<time> /opt/app/docker-compose.yml, then docker compose up -d in /opt/app (the old image is still on the guest). The library and settings live outside the image.'
    return snapshot ? `Roll the guest back to the snapshot ${snapshot}. Or, without a roll back: ${by}` : `No snapshot was possible. ${by}`
  },
}
