// =============================================================================
//  HyperProx — App updates: Plex Media Server
//
//  Plex installed from its own package (the .deb, or the repo.plex.tv apt source). This provider finds it in a guest,
//  reads the newest public release from plex.tv, and updates exactly the one package:
//
//    - from the apt repository, pinned to the exact version, when the guest has the repo and it already lists it;
//    - otherwise from the vendor's .deb, downloaded from the address plex.tv names and checked against the SHA-1 it
//      publishes, before anything is stopped.
//
//  What it never touches: the NVIDIA driver. The guest's driver userland must match the host's exactly (a pinned
//  kernel and a pinned driver on the node), so the script refuses to run when the package manager would change
//  anything but plexmediaserver, and the check afterwards compares the guest's NVIDIA packages before and after. The
//  GPU entries of the container's own configuration are the node's and are never read or written here.
//
//  Before updating it counts the people streaming right now; the dialog says so and offers to wait until idle.
// =============================================================================

import type { AppInstall, AppIssue, AppRelease, AppStepResult, AppUpdateProvider } from '../plugin-host'
import { shq } from '../shell'
import { compareVersions, isVersion } from './versions'
import { cachedFetch } from './changelog'

export const PLEX_DOWNLOADS = 'https://plex.tv/api/downloads/5.json'
export const PLEX_NOTES_URL = 'https://forums.plex.tv/t/plex-media-server/30447'
const PKG = 'plexmediaserver'

/** `1.43.5.11079-b3b13e506` → `1.43.5.11079` (the package's version without the build hash). */
export function plexVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const m = /^(\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9})(?:-[0-9a-f]{6,40})?$/.exec(raw.trim())
  return m && isVersion(m[1]) ? m[1] : null
}

export interface PlexRelease { version: string; full: string; added: string; fixed: string; releasedAt: string | null; deb: { url: string; sha1: string } | null }

/** What plex.tv's download list says about the newest public Linux release. */
export function parseDownloads(json: any): PlexRelease | null {
  const l = json?.computer?.Linux
  const version = plexVersion(l?.version)
  if (!version) return null
  const rel = (Array.isArray(l.releases) ? l.releases : []).find((r: any) => r?.build === 'linux-x86_64' && r?.distro === 'debian')
  const url = typeof rel?.url === 'string' && /^https:\/\/downloads\.plex\.tv\/[A-Za-z0-9._\/+%-]+\.deb$/.test(rel.url) ? rel.url : null
  const sha1 = typeof rel?.checksum === 'string' && /^[a-f0-9]{40}$/i.test(rel.checksum) ? rel.checksum.toLowerCase() : null
  const at = Number(l.release_date)
  return {
    version, full: String(l.version), added: String(l.items_added ?? ''), fixed: String(l.items_fixed ?? ''),
    releasedAt: Number.isFinite(at) && at > 0 ? new Date(at * 1000).toISOString().slice(0, 10) : null,
    deb: url && sha1 ? { url, sha1 } : null,
  }
}

/** The release as one note: what was added and what was fixed. plex.tv publishes only the newest release's notes. */
export function noteOf(r: PlexRelease): { version: string; url: string; text: string } {
  const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean).map(x => `- ${x}`).join('\n')
  const parts = [r.added.trim() && `Added\n${lines(r.added)}`, r.fixed.trim() && `Fixed\n${lines(r.fixed)}`].filter(Boolean)
  return { version: r.version, url: PLEX_NOTES_URL, text: (parts.join('\n\n') || 'plex.tv lists no notes for this release.').slice(0, 4000) }
}

// Read-only. Prints HP_* lines; the parser is the only reader. The token is used inside the guest and never printed.
export const DETECT_SCRIPT = `
V=$(dpkg-query -W -f='\${Version}' ${PKG} 2>/dev/null)
[ -z "$V" ] && { echo HP_NONE=1; exit 0; }
echo "HP_VER=$V"
echo "HP_ACTIVE=$(systemctl is-active ${PKG}.service 2>/dev/null | head -1)"
if grep -rqs 'repo.plex.tv' /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null; then echo HP_REPO=1; fi
echo "HP_NVIDIA=$(dpkg -l 2>/dev/null | grep -ci nvidia)"
`

export interface PlexFacts { full: string; repo: boolean }

export function parseDetect(out: string): { version: string; full: string; active: boolean; repo: boolean } | null {
  if (/^HP_NONE=1$/m.test(out)) return null
  const full = /^HP_VER=(.+)$/m.exec(out)?.[1]?.trim() ?? ''
  const version = plexVersion(full)
  if (!version) return null
  return { version, full, active: /^HP_ACTIVE=active$/m.test(out), repo: /^HP_REPO=1$/m.test(out) }
}

/** Counts the sessions Plex is serving right now, from inside the guest. Prints HP_SESSIONS=<n> or HP_SESSIONS=unknown. */
export const SESSIONS_SCRIPT = `
P=$(find /var/lib/plexmediaserver -maxdepth 6 -name Preferences.xml 2>/dev/null | head -1)
T=""
[ -n "$P" ] && T=$(sed -n 's/.*PlexOnlineToken="\\([^"]*\\)".*/\\1/p' "$P" | head -1)
if [ -z "$T" ]; then echo HP_SESSIONS=unknown; exit 0; fi
R=$(curl -s -m 8 "http://127.0.0.1:32400/status/sessions?X-Plex-Token=$T" 2>/dev/null)
N=$(printf %s "$R" | sed -n 's/.*<MediaContainer[^>]*size="\\([0-9]*\\)".*/\\1/p' | head -1)
[ -n "$N" ] && echo "HP_SESSIONS=$N" || echo HP_SESSIONS=unknown
`

export const parseSessions = (out: string): number | null => {
  const m = /^HP_SESSIONS=(\d{1,5})$/m.exec(out)
  return m ? Number(m[1]) : null
}

const wordsViewers = (n: number) => `${n} ${n === 1 ? 'person is' : 'people are'} watching Plex right now`

/** The upgrade script. Everything is downloaded and checked before the service is stopped, and the service is started again on every path. */
export function upgradeScript(version: string, via: { apt: true } | { deb: { url: string; sha1: string } }): string {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(version) || !isVersion(version)) throw new Error('not a Plex version')
  const refuseOthers = `if [ -n "$OTHERS" ]; then echo "the package manager would also change: $OTHERS; refusing, so nothing but Plex is touched"; exit 1; fi`
  if ('apt' in via) {
    return `set -u
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq 2>&1 | tail -3
PINNED=$(apt-cache madison ${PKG} 2>/dev/null | awk '{print $3}' | grep -F ${shq(`${version}-`)} | head -1)
[ -n "$PINNED" ] || { echo "the repository does not list ${version} yet; nothing was changed"; exit 1; }
OTHERS=$(apt-get -s install --only-upgrade --no-install-recommends "${PKG}=$PINNED" 2>/dev/null | awk '/^Inst /{print $2}' | grep -v '^${PKG}$' | tr '\\n' ' ')
${refuseOthers}
systemctl stop ${PKG}.service || { echo "could not stop ${PKG}; nothing was changed"; exit 1; }
if ! apt-get install -y --only-upgrade --no-install-recommends -o Dpkg::Options::=--force-confold "${PKG}=$PINNED"; then
  echo "apt-get failed; starting ${PKG} again"; systemctl start ${PKG}.service || true; exit 1
fi
systemctl start ${PKG}.service || { echo "${PKG} did not start after the install"; exit 1; }
echo "installed ${version}"
`
  }
  if (!/^https:\/\/downloads\.plex\.tv\/[A-Za-z0-9._\/+%-]+\.deb$/.test(via.deb.url) || !/^[a-f0-9]{40}$/.test(via.deb.sha1)) throw new Error('vendor package address')
  return `set -u
export DEBIAN_FRONTEND=noninteractive
DIR=$(mktemp -d /tmp/hp-plex.XXXXXX) || exit 1
trap 'rm -rf "$DIR"' EXIT
curl -fsSL --max-time 900 ${shq(via.deb.url)} -o "$DIR/plex.deb" || { echo "could not download the package; nothing was changed"; exit 1; }
HAVE=$(sha1sum "$DIR/plex.deb" | cut -d' ' -f1)
[ "$HAVE" = ${shq(via.deb.sha1)} ] || { echo "checksum mismatch (wanted ${via.deb.sha1}, got $HAVE); nothing was changed"; exit 1; }
[ "$(dpkg-deb -f "$DIR/plex.deb" Package 2>/dev/null)" = ${PKG} ] || { echo "the download is not the Plex package; nothing was changed"; exit 1; }
OTHERS=$(apt-get -s install --no-install-recommends "$DIR/plex.deb" 2>/dev/null | awk '/^Inst /{print $2}' | grep -v '^${PKG}$' | tr '\\n' ' ')
${refuseOthers}
systemctl stop ${PKG}.service || { echo "could not stop ${PKG}; nothing was changed"; exit 1; }
if ! dpkg -i --force-confold "$DIR/plex.deb"; then
  echo "dpkg failed; starting ${PKG} again"; systemctl start ${PKG}.service || true; exit 1
fi
systemctl start ${PKG}.service || { echo "${PKG} did not start after the install"; exit 1; }
echo "installed ${version}"
`
}

const identityScript = `curl -s -m 8 http://127.0.0.1:32400/identity 2>/dev/null | sed -n 's/.*version="\\([^"]*\\)".*/\\1/p' | head -1`

export const plexProvider: AppUpdateProvider = {
  id: 'plex',
  name: 'Plex Media Server',

  async detect(ctx) {
    const p = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 30_000 })).output)
    if (!p) return []
    return [{
      key: 'a1e5a1e5a1e5', name: 'Plex Media Server', installed: p.version, location: `/usr/lib/${PKG}`, runAs: 'root',
      service: `${PKG}.service`, running: p.active,
      how: p.repo ? 'The plexmediaserver package, from the Plex apt repository.' : 'The plexmediaserver package.',
      facts: { full: p.full, repo: p.repo } satisfies PlexFacts as unknown as Record<string, unknown>,
    }]
  },

  async latest(install, ctx): Promise<AppRelease> {
    const rel = parseDownloads(await cachedFetch(u => ctx.fetchJson(u), PLEX_DOWNLOADS))
    if (!rel) return { latest: null, notes: [], isSecurity: false, notesUrl: PLEX_NOTES_URL }
    const newer = isVersion(install.installed) && compareVersions(rel.version, install.installed) > 0
    return { latest: rel.version, notes: newer ? [noteOf(rel)] : [], isSecurity: false, notesUrl: PLEX_NOTES_URL }
  },

  async preflight(install, target, ctx): Promise<AppIssue[]> {
    const issues: AppIssue[] = []
    if (!install.running) issues.push({ message: 'Plex is not running. HyperProx only updates what runs, so it never starts something you stopped on purpose.', blocking: true })
    if (!target) return issues
    const r = await ctx.run(`${SESSIONS_SCRIPT}
echo "HP_FREE_KB=$(df -Pk /usr/lib 2>/dev/null | awk 'NR==2{print $4}')"
command -v curl >/dev/null 2>&1 && echo HP_CURL=1`, { timeoutMs: 40_000 })
    if (!/^HP_CURL=1$/m.test(r.output)) issues.push({ message: 'curl is not installed in the guest', blocking: true })
    const free = Number(/^HP_FREE_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
    if (Number.isFinite(free) && free < 1024 * 1024) issues.push({ message: `only ${(free / 1024 / 1024).toFixed(1)} GB is free where Plex is installed`, blocking: true })
    const n = parseSessions(r.output)
    if (n === null) issues.push({ message: 'HyperProx could not check whether anyone is watching. Updating restarts Plex and ends every stream for a minute or two.', blocking: false, busy: true })
    else if (n > 0) issues.push({ message: `${wordsViewers(n)}. Updating restarts Plex and ends their streams for a minute or two. Update anyway, or wait until it is idle.`, blocking: false, busy: true })
    return issues
  },

  async baseline(_install, ctx) {
    const r = await ctx.run(`echo "HP_NV=$(dpkg -l 2>/dev/null | grep -i nvidia | md5sum | cut -d' ' -f1)"`, { timeoutMs: 20_000 })
    return { nvidia: /^HP_NV=([a-f0-9]{32})$/m.exec(r.output)?.[1] ?? null }
  },

  async apply(install, version, ctx): Promise<AppStepResult> {
    const f = install.facts as unknown as PlexFacts
    let via: { apt: true } | { deb: { url: string; sha1: string } } = { apt: true }
    if (!f.repo) {
      const rel = parseDownloads(await cachedFetch(u => ctx.fetchJson(u), PLEX_DOWNLOADS))
      if (!rel || rel.version !== version || !rel.deb) return { ok: false, message: `plex.tv does not list a checkable package for ${version}; nothing was changed` }
      via = { deb: rel.deb }
    }
    ctx.log(('apt' in via
      ? [`Refresh the package lists and find ${version} in the Plex repository (nothing is stopped yet).`, 'Refuse if the package manager would change anything but plexmediaserver.', 'Stop Plex, install that exact version, and start it again.']
      : [`Download Plex ${version} from plex.tv and verify its SHA-1 (nothing is stopped yet).`, 'Refuse if the package manager would change anything but plexmediaserver.', 'Stop Plex, install the package, and start it again.']).join('\n'))
    const r = await ctx.run(upgradeScript(version, via), { timeoutMs: 1_200_000 })
    const out = r.output.slice(-6000)
    if (r.timedOut) return { ok: false, message: 'the install did not finish in 20 minutes; Plex may be stopped', output: out }
    if (r.code !== 0) return { ok: false, message: (r.output.trim().split('\n').slice(-1)[0] ?? 'the install failed').slice(0, 200), output: out }
    return { ok: true, message: `package installed for ${version}`, output: out }
  },

  async verify(install, version, ctx, baseline): Promise<AppStepResult> {
    const notes: string[] = []
    const d = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 30_000 })).output)
    if (!d) return { ok: false, message: 'the Plex package is not found after the install' }
    if (d.version !== version) return { ok: false, message: `the package reports ${d.version}, not ${version}` }
    notes.push(`package reports ${version}`)
    let served = ''
    for (let i = 0; i < 30; i++) {
      served = (await ctx.run(identityScript, { timeoutMs: 20_000 })).output.trim()
      if (plexVersion(served) === version) break
      await ctx.sleep(4_000)
    }
    if (plexVersion(served) !== version) return { ok: false, message: `Plex does not answer on ${version} (it says ${served || 'nothing'})` }
    await ctx.sleep(5_000)
    const again = (await ctx.run(`systemctl is-active ${PKG}.service; ${identityScript}`, { timeoutMs: 20_000 })).output
    if (!/^active$/m.test(again) || plexVersion(again.split('\n').slice(1).join('').trim()) !== version) return { ok: false, message: 'Plex stopped answering a few seconds after it came up' }
    notes.push('Plex answers on that version and stayed up')
    const before = (baseline as { nvidia?: string | null } | null)?.nvidia
    if (before) {
      const now = /^HP_NV=([a-f0-9]{32})$/m.exec((await ctx.run(`echo "HP_NV=$(dpkg -l 2>/dev/null | grep -i nvidia | md5sum | cut -d' ' -f1)"`, { timeoutMs: 20_000 })).output)?.[1]
      if (now !== before) return { ok: false, message: 'the NVIDIA packages in the guest changed during the update, which an update must never do; check them before using hardware transcoding' }
      notes.push('the NVIDIA packages are exactly as they were')
    }
    return { ok: true, message: `Plex ${version} verified`, output: notes.join('\n') }
  },

  rollback(install, snapshot) {
    const old = (install.facts as unknown as PlexFacts).full
    const by = `Install the old package again: apt-get install --allow-downgrades ${PKG}=${old} (it is still in apt's cache or in the Plex repository). The library and its settings live outside the package.`
    return snapshot ? `Roll the guest back to the snapshot ${snapshot}. Or, without a roll back: ${by}` : `No snapshot was possible. ${by}`
  },
}
