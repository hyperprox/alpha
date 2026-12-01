// =============================================================================
//  HyperProx — App updates: Nextcloud
//
//  Nextcloud in Docker Compose, whether the service runs the official image or an image built from a Dockerfile that
//  starts `FROM nextcloud:...` (an image with ffmpeg added, say). The version is what `occ status` says; the newest
//  version is the newest release of the SAME major on GitHub, because Nextcloud must be upgraded one major at a time.
//
//  The update, in the order it runs:
//    1. dump the database next to the compose file (nothing is stopped; a failed dump stops the update);
//    2. pull the base image and read the version inside it. Refuse if its major is not the installed one: the tag moved
//       on to a newer major and taking it would skip one, which Nextcloud cannot do;
//    3. rebuild the image (or pull it, when the service uses one as it is) and recreate the app service;
//    4. the container's own start-up runs the upgrade; the check afterwards reads `occ status` (installed, not in
//       maintenance mode, no database upgrade pending) and the version it reports.
//
//  Nextcloud's own apps are updated inside Nextcloud and are not touched here.
// =============================================================================

import type { AppInstall, AppIssue, AppRelease, AppStepResult, AppUpdateProvider } from '../plugin-host'
import { shq } from '../shell'
import { isSafeAbsPath, isVersion } from './versions'
import { cachedFetch, githubChanges, githubReleasesApi, majorOf, plainVersion } from './changelog'

export const NEXTCLOUD_REPO = 'nextcloud/server'
export const NEXTCLOUD_NOTES = 'https://nextcloud.com/changelog/'
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/

// Read-only. Finds the container that holds Nextcloud (it has /var/www/html/occ) and asks it for its status.
export const DETECT_SCRIPT = String.raw`set -u
command -v docker >/dev/null 2>&1 || exit 0
docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.config_files"}}' 2>/dev/null | while IFS='|' read -r id name image state project service workdir files; do
  case "$name $image" in *signaling*|*spreed*|*janus*|*coturn*|*nats*|*postgres*|*redis*|*mariadb*|*mysql*) continue ;; *nextcloud*) ;; *) continue ;; esac
  [ "$state" = running ] || continue
  docker exec "$id" test -f /var/www/html/occ 2>/dev/null || continue
  f=$(printf %s "$files" | cut -d, -f1)
  st=$(docker exec -u www-data "$id" php occ status --output=json 2>/dev/null | tr -d '\n')
  echo "@@n $id|$name|$image|$project|$service|$workdir|$f|$st"
  if [ -n "$workdir" ] && [ -r "$workdir/Dockerfile" ]; then grep -i -m1 '^FROM' "$workdir/Dockerfile" | sed 's/^/@@f /'; fi
  if [ -n "$f" ] && [ -r "$f" ]; then grep -c -E '^[[:space:]]+build:' "$f" | sed 's/^/@@b /'; grep -E '^  [a-z0-9_-]+:[[:space:]]*$' "$f" | tr -d ' :' | tr '\n' ' ' | sed 's/^/@@s /'; echo; fi
done
true
`

export interface NextcloudFacts { id: string; name: string; image: string; project: string; service: string; workdir: string; file: string; from: string | null; builds: boolean; dbService: string | null }

export function parseDetect(output: string): { facts: NextcloudFacts; version: string; maintenance: boolean }[] {
  const lines = output.split('\n')
  const out: { facts: NextcloudFacts; version: string; maintenance: boolean }[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^@@n ([a-f0-9]{12,64})\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|(.*)$/.exec(lines[i].trim())
    if (!m) continue
    const [, id, name, image, project, service, workdir, file, status] = m
    let st: any
    try { st = JSON.parse(status) } catch { continue }
    const version = typeof st?.versionstring === 'string' ? plainVersion(st.versionstring) : null
    if (!version || !NAME.test(name) || !NAME.test(project) || !NAME.test(service) || !isSafeAbsPath(workdir) || !isSafeAbsPath(file)) continue
    let from: string | null = null, builds = false, services: string[] = []
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('@@n '); j++) {
      const f = /^@@f FROM\s+(\S{1,120})/i.exec(lines[j].trim()); if (f) from = f[1]
      const b = /^@@b (\d+)$/.exec(lines[j].trim()); if (b) builds = Number(b[1]) > 0
      const s = /^@@s (.*)$/.exec(lines[j].trim()); if (s) services = s[1].split(/\s+/).filter(x => NAME.test(x))
    }
    const dbService = services.find(s => /^(db|database|postgres|postgresql|mariadb|mysql)$/.test(s)) ?? null
    if (from && !/^[a-z0-9][a-z0-9._\/:-]{0,120}$/.test(from)) from = null
    out.push({ facts: { id, name, image, project, service, workdir, file, from, builds, dbService }, version, maintenance: st.maintenance === true })
  }
  return out
}

export function upgradeScript(f: NextcloudFacts, version: string, stamp: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !isVersion(version) || !/^\d{8}-\d{6}$/.test(stamp)) throw new Error('nextcloud update inputs')
  if (!NAME.test(f.project) || !NAME.test(f.service) || !isSafeAbsPath(f.workdir) || !isSafeAbsPath(f.file)) throw new Error('nextcloud facts')
  const dump = f.dbService && NAME.test(f.dbService)
    ? `DBC=$(C ps -q ${shq(f.dbService)} | head -n1)
[ -n "$DBC" ] || { echo "the database container is not running; nothing was changed"; exit 1; }
umask 077
mkdir -p ${shq(`${f.workdir}/hyperprox-backups`)}
OUT=${shq(`${f.workdir}/hyperprox-backups/pre-update-${stamp}.sql.gz`)}
docker exec "$DBC" sh -c 'if command -v pg_dump >/dev/null 2>&1; then PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"; else mysqldump -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"; fi' > "$OUT.raw" || { rm -f "$OUT.raw"; echo "the database dump failed; nothing was changed"; exit 1; }
[ "$(wc -c < "$OUT.raw")" -gt 200 ] || { rm -f "$OUT.raw"; echo "the database dump is empty; nothing was changed"; exit 1; }
gzip -c "$OUT.raw" > "$OUT" && rm -f "$OUT.raw"
chmod 600 "$OUT"
echo "database dumped to $OUT"`
    : 'echo "no database container found by name; continuing without a dump"'
  const base = f.builds && f.from ? `BASE=${shq(f.from)}
docker pull "$BASE" || { echo "could not pull $BASE; nothing was changed"; exit 1; }
BV=$(docker run --rm --entrypoint php "$BASE" -r 'require "/usr/src/nextcloud/version.php"; echo $OC_VersionString;' 2>/dev/null)
case "$BV" in ${majorOf(version)}.*) ;; *) echo "the base image $BASE now carries Nextcloud $BV, which is not a ${majorOf(version)}.x release; taking it would skip a major version; nothing was changed"; exit 1 ;; esac
echo "base image carries $BV"` : ''
  const build = f.builds ? `C build --pull ${shq(f.service)} || { echo "the build failed; nothing was changed"; exit 1; }` : `C pull ${shq(f.service)} || { echo "could not pull the image; nothing was changed"; exit 1; }`
  return `set -u
cd ${shq(f.workdir)} || exit 1
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
C() { $DC -p ${shq(f.project)} -f ${shq(f.file)} "$@"; }
${dump}
${base}
${build}
C up -d --no-deps ${shq(f.service)} || { echo "the app service did not come up"; exit 1; }
echo "recreated ${f.service}"
`
}

const factsOf = (i: AppInstall) => i.facts as unknown as NextcloudFacts

export const nextcloudProvider: AppUpdateProvider = {
  id: 'nextcloud',
  name: 'Nextcloud',

  async detect(ctx) {
    const found = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 60_000 })).output)
    return found.map(({ facts, version, maintenance }): AppInstall => ({
      key: 'ce1d0c10d0c1', name: 'Nextcloud', installed: version, location: facts.workdir, runAs: 'root', service: null, running: !maintenance,
      how: `A container (compose project ${facts.project}, service ${facts.service})${facts.builds ? ' built from a Dockerfile' : ''}. Its apps update inside Nextcloud.`,
      facts: facts as unknown as Record<string, unknown>,
    }))
  },

  async latest(install, ctx): Promise<AppRelease> {
    const rels = await cachedFetch(u => ctx.fetchJson(u), githubReleasesApi(NEXTCLOUD_REPO))
    const c = githubChanges(rels, install.installed, { sameMajor: true })
    return { latest: c.latest, notes: c.notes, isSecurity: false, notesUrl: NEXTCLOUD_NOTES }
  },

  async preflight(install, target, ctx): Promise<AppIssue[]> {
    const f = factsOf(install)
    const issues: AppIssue[] = []
    if (!install.running) issues.push({ message: 'Nextcloud is in maintenance mode, so something else is working on it. Wait for that to finish.', blocking: true })
    if (!target) return issues
    if (f.builds && !f.from) issues.push({ message: 'the Dockerfile does not start FROM a Nextcloud image HyperProx can read, so it cannot check which major the rebuild would take', blocking: true })
    const r = await ctx.run(`echo "HP_FREE_KB=$(df -Pk ${shq(f.workdir)} 2>/dev/null | awk 'NR==2{print $4}')"
echo "HP_DOCKER_KB=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2{print $4}')"`, { timeoutMs: 30_000 })
    const free = Number(/^HP_FREE_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
    const dk = Number(/^HP_DOCKER_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
    if (Number.isFinite(free) && free < 2 * 1024 * 1024) issues.push({ message: `only ${(free / 1024 / 1024).toFixed(1)} GB is free next to the compose file, where the database dump goes`, blocking: true })
    if (Number.isFinite(dk) && dk < 3 * 1024 * 1024) issues.push({ message: `only ${(dk / 1024 / 1024).toFixed(1)} GB is free for Docker images`, blocking: true })
    issues.push({ message: 'Nextcloud is unavailable for a few minutes while it upgrades itself. A copy of the database is written first (see the steps).', blocking: false })
    return issues
  },

  async baseline() { return null },

  async apply(install, version, ctx): Promise<AppStepResult> {
    const f = factsOf(install)
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')
    ctx.log([
      'Dump the database next to the compose file (nothing is stopped yet).',
      f.builds ? `Pull ${f.from ?? 'the base image'} and read the Nextcloud version inside it; refuse if its major is not ${majorOf(version)}.` : 'Pull the image.',
      f.builds ? `Rebuild ${f.service} and recreate it.` : `Recreate ${f.service}.`,
      'Nextcloud upgrades itself as it starts.',
    ].join('\n'))
    const r = await ctx.run(upgradeScript(f, version, stamp), { timeoutMs: 1_800_000 })
    const out = r.output.slice(-6000)
    if (r.timedOut) return { ok: false, message: 'the update did not finish in 30 minutes; check Nextcloud by hand', output: out }
    if (r.code !== 0) return { ok: false, message: (r.output.trim().split('\n').slice(-1)[0] ?? 'the update failed').slice(0, 200), output: out }
    return { ok: true, message: 'the app service was recreated', output: out }
  },

  async verify(install, version, ctx): Promise<AppStepResult> {
    let last = ''
    for (let i = 0; i < 60; i++) {
      const found = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 60_000 })).output)
      const n = found[0]
      if (n) {
        last = `${n.version}${n.maintenance ? ' (maintenance mode)' : ''}`
        if (n.version === version && !n.maintenance) {
          const st = (await ctx.run(`docker exec -u www-data ${shq(n.facts.id)} php occ status --output=json 2>/dev/null`, { timeoutMs: 60_000 })).output
          if (/"needsDbUpgrade":\s*true/.test(st)) return { ok: false, message: 'Nextcloud reports a database upgrade is still pending (run occ upgrade)' }
          return { ok: true, message: `Nextcloud ${version} verified`, output: `occ status: installed, version ${version}, maintenance off, no database upgrade pending` }
        }
      }
      await ctx.sleep(10_000)
    }
    return { ok: false, message: `Nextcloud does not report ${version} (it says ${last || 'nothing'})` }
  },

  rollback(install, snapshot) {
    const f = factsOf(install)
    const by = `Put the database back from ${f.workdir}/hyperprox-backups/pre-update-<time>.sql.gz and start the old image. Nextcloud cannot run an older version on a database a newer one has upgraded, so the dump is the way back.`
    return snapshot ? `Roll the guest back to the snapshot ${snapshot}. Or: ${by}` : `No snapshot is possible for this guest (it has a bind-mounted folder). ${by}`
  },
}
