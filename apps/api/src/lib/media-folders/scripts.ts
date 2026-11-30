// =============================================================================
//  HyperProx — Media folders: the scripts that run on a node (text only; nothing here executes anything)
// =============================================================================

import { shq } from '../shell'
import { refusalCase } from '../arr/storage'
import { idmapLines, type GroupMap, type MountPlan } from './logic'

const PATH_OK = /^\/[A-Za-z0-9._+@/-]*$/
const guard = (p: string) => { if (!PATH_OK.test(p) || p.split('/').some(s => s === '..')) throw new Error('Refused: not a safe folder path.'); return p }

/** Read-only. The mounted storages (CephFS, NFS, CIFS) and the usual media roots, as @@root lines. */
export const ROOTS_SCRIPT = `
findmnt -rn -o TARGET,FSTYPE,SOURCE 2>/dev/null | while read -r T F S; do
  case "$F" in ceph|fuse.ceph*|nfs|nfs4|cifs|smb3|fuse.glusterfs|9p) ;; *) continue ;; esac
  case "$T" in /mnt/*|/srv/*|/media/*) ;; *) continue ;; esac
  case "$T" in /mnt/hyperprox-*|/mnt/pve/*/dump*|/mnt/pve/*/template*) continue ;; esac
  echo "@@root $T $F"
done
for D in /mnt /srv /media; do [ -d "$D" ] && echo "@@local $D"; done
for D in /mnt/*/; do [ -d "$D" ] && echo "@@local \${D%/}"; done
`

/** Read-only. The sub-folders of one folder, with each one's group and whether the group can read and write it. */
export function browseScript(path: string): string {
  guard(path)
  return `set -u
R=$(realpath -e ${shq(path)} 2>/dev/null) || { echo "@@gone"; exit 4; }
${refusalCase(0)}
[ -d "$R" ] || { echo "@@gone"; exit 4; }
echo "@@here $R $(stat -c '%g %a' "$R") $(stat -f -c %T "$R")"
n=0
for D in "$R"/*/; do
  [ -d "$D" ] || continue
  N=\${D%/}; N=\${N##*/}
  case "$N" in *[!A-Za-z0-9._+@-]*) continue ;; esac
  echo "@@dir $N $(stat -c '%g %a' "$D")"
  n=$((n+1)); [ $n -ge 300 ] && break
done
`
}

/** Read-only, run once per node: does each path exist there? */
export function presenceScript(paths: string[]): string {
  return paths.map(p => `[ -d ${shq(guard(p))} ] && echo ${shq(`@@has ${p} 1`)} || echo ${shq(`@@has ${p} 0`)}`).join('\n') + '\n'
}

export interface BrowseEntry { name: string; gid: number; mode: string }
export interface BrowseResult { path: string; gid: number; mode: string; fs: string; dirs: BrowseEntry[] }

export function parseBrowse(out: string): BrowseResult | null {
  const h = /^@@here (\S+) (\d+) (\d+) (\S+)$/m.exec(out)
  if (!h) return null
  const dirs = [...out.matchAll(/^@@dir (\S+) (\d+) (\d+)$/gm)].map(m => ({ name: m[1], gid: Number(m[2]), mode: m[3] }))
  return { path: h[1], gid: Number(h[2]), mode: h[3], fs: h[4], dirs }
}

export function parseRoots(out: string): Array<{ path: string; fs: string }> {
  const roots = [...out.matchAll(/^@@root (\S+) (\S+)$/gm)].map(m => ({ path: m[1], fs: m[2] }))
  const have = new Set(roots.map(r => r.path))
  for (const m of out.matchAll(/^@@local (\S+)$/gm)) if (!have.has(m[1])) roots.push({ path: m[1], fs: 'folder' })
  return roots
}

export function parsePresence(out: string): Record<string, boolean> {
  return Object.fromEntries([...out.matchAll(/^@@has (\S+) ([01])$/gm)].map(m => [m[1], m[2] === '1']))
}

/** Can the group read (r+x) and write the folder? From the octal mode the node reported. */
export function groupAccess(mode: string): { read: boolean; write: boolean } {
  const g = Number(mode.padStart(3, '0').slice(-2, -1))
  return { read: (g & 5) === 5, write: (g & 2) === 2 }
}

/**
 * Give a stopped-or-running container its media folders and the group map, from the node. Whole-file rewrite of the
 * guest config (never an append: a pending block at its end would swallow the lines), mounts through `pct set`,
 * /etc/subgid told about each host group, then a restart. Prints @@media ok or exits non-zero.
 */
export function applyScript(o: { vmid: number; mounts: MountPlan[]; maps: GroupMap[] }): string {
  if (!Number.isInteger(o.vmid) || o.vmid < 100) throw new Error('Bad container id.')
  const lines = idmapLines(o.maps)
  if (lines.some(l => /^lxc\.idmap: u /.test(l) && l !== 'lxc.idmap: u 0 100000 65536')) throw new Error('Refused: a user may not be remapped.')
  const sets = o.mounts.map(m => {
    if (!/^mp\d{1,2}$/.test(m.mp)) throw new Error('Bad mount point.')
    return `pct set "$V" -${m.mp} ${shq(guard(m.folder.path) && m.spec)}`
  })
  const subgid = [...new Set(o.maps.map(m => m.hostGid))].map(g => `grep -qx "root:${g}:1" /etc/subgid || echo "root:${g}:1" >> /etc/subgid`)
  const conf = `/etc/pve/lxc/${o.vmid}.conf`
  return `set -eu
V=${o.vmid}
CONF=${conf}
[ -f "$CONF" ] || { echo "no such container"; exit 1; }
pct status "$V" | grep -q running && pct stop "$V"
${sets.join('\n')}
${lines.length ? `${subgid.join('\n')}
# Rewrite the whole config: drop old lxc.idmap lines, put the new ones before the first [section] (or at the end).
TMP=$(mktemp)
awk -v new=${shq(lines.join('\n'))} '
  BEGIN { done = 0 }
  /^lxc\\.idmap:/ { next }
  /^\\[/ && !done { print new; done = 1 }
  { print }
  END { if (!done) print new }' "$CONF" > "$TMP"
grep -c '^lxc.idmap: g ' "$TMP" >/dev/null
cat "$TMP" > "$CONF"; rm -f "$TMP"` : ''}
pct start "$V"
${o.mounts.map(m => `pct config "$V" | grep -q "^${m.mp}: " || { echo "${m.mp} did not read back"; exit 1; }`).join('\n')}
${lines.length ? `pct config "$V" | grep -q '^lxc.idmap: g ${o.maps[0].ctGid} ${o.maps[0].hostGid} 1' || { echo "idmap did not read back"; exit 1; }` : ''}
echo "@@media ok"
`
}

/** Inside the container: a group for the media, and root and the app's user in it. Run with pct exec. */
export function groupScript(maps: GroupMap[], user = 'root'): string {
  if (!maps.length) return 'echo "@@group none"\n'
  return maps.map(m => `getent group ${m.ctGid} >/dev/null || groupadd -g ${m.ctGid} hpx-media-${m.ctGid}; usermod -aG ${m.ctGid} ${shq(user)} 2>/dev/null || true`).join('\n') + '\necho "@@group ok"\n'
}
