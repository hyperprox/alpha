// =============================================================================
//  HyperProx — App updates: how an app declares its upgrade
//
//  Every app HyperProx can update says three things: how to read the version it has, how to find the newest, and
//  HOW TO UPGRADE IT. This file is the third, as data: a small spec per install method, from which the one script a
//  provider runs inside the guest is built. A spec is code, never user input, but every value that reaches the script
//  is still checked against a strict shape and quoted, because the version came from a release page.
//
//    vendor-script   download the vendor's installer, pin the version through an environment variable, run it
//                    (Ollama: install.sh with OLLAMA_VERSION)
//    apt             apt-get install --only-upgrade the named packages
//    github-binary   download the release asset and its checksum file, verify sha256, install over the old binary
//    compose         not here: image updates for compose projects are the Updates page's own docker step
//
//  Every script downloads and checks BEFORE it stops the service, so a failed download leaves the app running; and
//  every script starts the service again on every exit path.
// =============================================================================

import { shq } from '../shell'
import { isVersion } from './versions'

export interface VendorScriptSpec {
  kind: 'vendor-script'
  /** https URL of the installer. */
  url: string
  /** The environment variable the installer reads the version from. */
  versionEnv: string
  service: string
}
export interface AptSpec { kind: 'apt'; packages: string[]; service: string | null }
export interface GithubBinarySpec {
  kind: 'github-binary'
  repo: string
  /** Release asset names for a version (no leading "v"). */
  asset: (version: string) => string
  checksumAsset: (version: string) => string
  /** Where the binary goes, inside the guest. */
  dest: string
  service: string
}
export type UpgradeSpec = VendorScriptSpec | AptSpec | GithubBinarySpec

const UNIT = /^[A-Za-z0-9@_.:-]{1,80}\.service$/
const ENVNAME = /^[A-Z][A-Z0-9_]{0,40}$/
const PKG = /^[a-z0-9][a-z0-9+.-]{0,80}$/
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const FILE = /^[A-Za-z0-9._+-]{1,120}$/
const ABS = /^\/[A-Za-z0-9._/+-]{1,200}$/

/** The spec's own mistakes, found when a provider is built, not when someone presses the button. */
export function checkSpec(s: UpgradeSpec): void {
  if (s.kind === 'vendor-script') {
    if (!/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9._/-]{1,120}$/.test(s.url)) throw new Error(`upgrade spec: installer URL "${s.url}" is not a plain https URL`)
    if (!ENVNAME.test(s.versionEnv)) throw new Error('upgrade spec: version variable name')
    if (!UNIT.test(s.service)) throw new Error('upgrade spec: service name')
  } else if (s.kind === 'apt') {
    if (!s.packages.length || !s.packages.every(p => PKG.test(p))) throw new Error('upgrade spec: package names')
    if (s.service !== null && !UNIT.test(s.service)) throw new Error('upgrade spec: service name')
  } else {
    if (!REPO.test(s.repo)) throw new Error('upgrade spec: repository')
    if (!ABS.test(s.dest)) throw new Error('upgrade spec: destination')
    if (!UNIT.test(s.service)) throw new Error('upgrade spec: service name')
  }
}

/** What the upgrade does, in plain words, for the confirmation. */
export function describeUpgrade(s: UpgradeSpec, from: string, to: string): string[] {
  if (s.kind === 'vendor-script') {
    return [
      `Download the vendor's installer from ${new URL(s.url).host} and check it is a shell script (nothing is stopped yet).`,
      `Stop ${s.service}.`,
      `Run the installer pinned to version ${to} (${s.versionEnv}=${to}); it replaces the program, not your data or settings.`,
      `Start ${s.service} and wait until it runs steadily on ${to}.`,
    ]
  }
  if (s.kind === 'apt') {
    return [
      `Refresh the package lists, then upgrade only ${s.packages.join(', ')} (${from} to ${to}).`,
      ...(s.service ? [`Restart ${s.service} and wait until it runs steadily.`] : []),
    ]
  }
  return [
    `Download ${s.asset(to)} and its checksum from the ${s.repo} release ${to}, and verify the sha256 (nothing is stopped yet).`,
    `Stop ${s.service}, install it as ${s.dest}, and start ${s.service}.`,
  ]
}

const HEAD = `set -u
`

/** The script that performs the upgrade to exactly `version`. Throws on anything that is not a plain version. */
export function upgradeScript(s: UpgradeSpec, version: string): string {
  checkSpec(s)
  if (!isVersion(version)) throw new Error(`not a version: ${String(version).slice(0, 40)}`)
  if (s.kind === 'vendor-script') {
    return `${HEAD}UNIT=${shq(s.service)}
TMP=$(mktemp /tmp/hp-installer.XXXXXX) || exit 1
trap 'rm -f "$TMP"' EXIT
command -v curl >/dev/null 2>&1 || { echo "curl is not installed in this guest"; exit 1; }
curl -fsSL --max-time 120 ${shq(s.url)} -o "$TMP" || { echo "could not download the installer; nothing was changed"; exit 1; }
SIZE=$(wc -c < "$TMP")
if [ "$SIZE" -lt 200 ] || [ "$SIZE" -gt 300000 ]; then echo "the installer is $SIZE bytes, which is not what was expected; nothing was changed"; exit 1; fi
head -c 2 "$TMP" | grep -q '^#!' || { echo "the download is not a shell script; nothing was changed"; exit 1; }
systemctl stop "$UNIT" || { echo "could not stop $UNIT; nothing was changed"; exit 1; }
if ! env ${s.versionEnv}=${shq(version)} sh "$TMP"; then
  echo "the installer failed; starting $UNIT again"
  systemctl start "$UNIT" || true
  exit 1
fi
systemctl daemon-reload || true
systemctl start "$UNIT" || { echo "$UNIT did not start after the install"; exit 1; }
echo "installed ${version}"
`
  }
  if (s.kind === 'apt') {
    const pk = s.packages.map(shq).join(' ')
    return `${HEAD}export DEBIAN_FRONTEND=noninteractive
apt-get update -qq || { echo "apt-get update failed; nothing was changed"; exit 1; }
if ! apt-get install -y --only-upgrade ${pk}; then echo "apt-get failed"; ${s.service ? `systemctl start ${shq(s.service)} || true;` : ''} exit 1; fi
${s.service ? `systemctl restart ${shq(s.service)} || { echo "${s.service} did not restart"; exit 1; }` : ''}
echo "installed ${version}"
`
  }
  const asset = s.asset(version), sums = s.checksumAsset(version)
  if (!FILE.test(asset) || !FILE.test(sums)) throw new Error('upgrade spec: asset names')
  const base = `https://github.com/${s.repo}/releases/download/v${version}`
  return `${HEAD}UNIT=${shq(s.service)}
DIR=$(mktemp -d /tmp/hp-release.XXXXXX) || exit 1
trap 'rm -rf "$DIR"' EXIT
curl -fsSL --max-time 300 ${shq(`${base}/${asset}`)} -o "$DIR/asset" || { echo "could not download ${asset}; nothing was changed"; exit 1; }
curl -fsSL --max-time 60 ${shq(`${base}/${sums}`)} -o "$DIR/sums" || { echo "could not download ${sums}; nothing was changed"; exit 1; }
WANT=$(awk -v f=${shq(asset)} '{n=$2; sub(/^\\*/,"",n); if (n==f) print $1}' "$DIR/sums" | head -1)
HAVE=$(sha256sum "$DIR/asset" | cut -d' ' -f1)
[ -n "$WANT" ] && [ "$WANT" = "$HAVE" ] || { echo "checksum mismatch for ${asset} (wanted $WANT, got $HAVE); nothing was changed"; exit 1; }
systemctl stop "$UNIT" || { echo "could not stop $UNIT; nothing was changed"; exit 1; }
cp -p ${shq(s.dest)} ${shq(`${s.dest}.hp-previous`)} 2>/dev/null || true
if ! install -m 0755 "$DIR/asset" ${shq(s.dest)}; then echo "could not install"; systemctl start "$UNIT" || true; exit 1; fi
systemctl start "$UNIT" || { echo "$UNIT did not start after the install"; exit 1; }
echo "installed ${version}"
`
}
