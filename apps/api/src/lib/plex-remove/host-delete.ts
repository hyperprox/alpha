// =============================================================================
//  HyperProx — deleting one duplicate file on the server that holds the media
//
//  For a copy that neither Radarr nor Sonarr owns. Never through Plex. One file, never a folder, and the
//  server itself re-checks every rule in a small script, because the files may have changed since the preview:
//    - the path is inside a configured media root, and is the real path (no symlink in it, none at the end);
//    - it is a plain file with a single name (a hard-linked file is refused: deleting one name frees nothing);
//    - the copy to keep is a different, non-empty file inside the same root.
//  Plex path -> server path comes from the plug-in's "media folders" setting ("/media=/mnt/data/media").
// =============================================================================

export interface HostDeleteStep { node: string; root: string; hostPath: string; keepHostPath: string }

/** Single-quote a value for sh. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const plainPath = (p: string) => p.startsWith('/') && !/[\0\r\n]/.test(p) && !p.split('/').some(s => s === '..')

/** Parse "plexPrefix=serverPrefix, …": absolute folders only, no `..`. */
export function parseRoots(roots: string | undefined): Array<{ plex: string; host: string }> {
  const out: Array<{ plex: string; host: string }> = []
  for (const part of (roots ?? '').split(',')) {
    const [a, b] = part.split('=').map(x => x?.trim().replace(/\/+$/, ''))
    if (a && b && plainPath(a) && plainPath(b) && a !== '' && b !== '') out.push({ plex: a, host: b })
  }
  return out
}

/** Where a path Plex shows is on the server, and which media root it is under; null when no root covers it. */
export function mapToHost(plexPath: string, roots: string | undefined): { root: string; host: string } | null {
  if (!plainPath(plexPath)) return null
  for (const r of parseRoots(roots)) if (plexPath.startsWith(`${r.plex}/`)) return { root: r.host, host: r.host + plexPath.slice(r.plex.length) }
  return null
}

/** The script the server runs. Prints DELETED, or REFUSED and why; exits 3 on a refusal. */
export function hostDeleteScript(s: Pick<HostDeleteStep, 'root' | 'hostPath' | 'keepHostPath'>): string {
  return [
    'set -u',
    `ROOT=${shq(s.root)}; F=${shq(s.hostPath)}; K=${shq(s.keepHostPath)}`,
    'no() { echo "REFUSED $1"; exit 3; }',
    'R=$(realpath -e -- "$ROOT") || no "the media folder is not there"',
    '[ -f "$F" ] && [ ! -L "$F" ] || no "it is not a plain file"',
    'P=$(realpath -e -- "$F") || no "it is not there"',
    '[ "$P" = "$F" ] || no "its path goes through a link"',
    'case "$P" in "$R"/*) ;; *) no "it is outside the media folder";; esac',
    'KP=$(realpath -e -- "$K") || no "the copy to keep is not there"',
    '[ -f "$KP" ] && [ -s "$KP" ] || no "the copy to keep is not a real file"',
    'case "$KP" in "$R"/*) ;; *) no "the copy to keep is outside the media folder";; esac',
    'FI=$(stat -c "%d:%i" -- "$P"); KI=$(stat -c "%d:%i" -- "$KP"); LN=$(stat -c "%h" -- "$P")',
    '[ "$FI" != "$KI" ] || no "it is the same file as the copy to keep"',
    '[ "$LN" = 1 ] || no "it has another name (a hard link), so deleting it frees nothing"',
    'rm -- "$P" || no "it could not be deleted"',
    '[ ! -e "$P" ] || no "it is still there after deleting"',
    'echo DELETED',
  ].join('\n')
}

export type NodeRun = (node: string, command: string) => Promise<{ code: number; output: string } | null>

/** Run it on the node and read the answer back. */
export async function runHostDelete(run: NodeRun, step: HostDeleteStep): Promise<{ removed: boolean; message: string }> {
  const r = await run(step.node, `sh -c ${shq(hostDeleteScript(step))}`)
  if (!r) return { removed: false, message: `HyperProx has no login for ${step.node}, so nothing was removed.` }
  const last = r.output.trim().split('\n').pop() ?? ''
  if (r.code === 0 && last === 'DELETED') return { removed: true, message: `Deleted on ${step.node}. Radarr and Sonarr did not own it.` }
  const why = /^REFUSED (.+)$/.exec(last)?.[1]
  return { removed: false, message: why ? `Left alone: ${why}.` : `${step.node} did not confirm the delete (exit ${r.code}), so check it by hand.` }
}
