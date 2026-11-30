// =============================================================================
//  HyperProx — Storage: where the space went and where it is going (pure logic)
//
//  Everything here is a function of text and numbers: the scripts a node runs (read-only, except the one that empties a
//  recycle bin), the parsers for what they print, and the sums that turn Ceph's numbers into sentences. The service
//  (service.ts) fetches; this decides. Nothing in this file touches the network or a disk.
// =============================================================================

import { createHash } from 'node:crypto'

const GIB = 1024 ** 3
const TIB = 1024 ** 4
export const BIN_WARN_BYTES = 50 * GIB
/** A pool that will run out inside this many days is a problem card. */
export const FULL_WARN_DAYS = 30
export const FULL_CRIT_DAYS = 7
/** Less than this still to be released is noise (ordinary churn between the pool's and the file system's counts). */
export const PURGE_MIN_BYTES = 2 * GIB

const num = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : null }
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

// ── what a node prints ─────────────────────────────────────────────────────────

/** Split "@@name" sections. The same name twice keeps the last. */
export function sections(out: string): Record<string, string> {
  const res: Record<string, string> = {}
  let cur: string | null = null
  let buf: string[] = []
  const flush = () => { if (cur !== null) res[cur] = buf.join('\n').trim() }
  for (const line of String(out ?? '').split('\n')) {
    const m = /^@@(.+?)\s*$/.exec(line)
    if (m) { flush(); cur = m[1]; buf = [] } else if (cur !== null) buf.push(line)
  }
  flush()
  return res
}

export function json<T = any>(s: string | undefined): T | null {
  if (!s) return null
  try { return JSON.parse(s) as T } catch { return null }
}

/** Read-only: the cluster's numbers, in one SSH session. Every command has its own timeout and its errors are dropped. */
export const SPACE_SCRIPT = String.raw`export LC_ALL=C
xa() { if command -v getfattr >/dev/null 2>&1; then getfattr -n "$1" --only-values "$2" 2>/dev/null; elif command -v python3 >/dev/null 2>&1; then python3 -c 'import os,sys; sys.stdout.write(os.getxattr(sys.argv[2], sys.argv[1]).decode())' "$1" "$2" 2>/dev/null; fi; }
sec() { printf '\n@@%s\n' "$1"; }
c() { local t="$1"; shift; timeout "$t" "$@" 2>/dev/null; }
sec df;    c 25 ceph df -f json
sec osddf; c 25 ceph osd df -f json
sec dump;  c 25 ceph osd dump -f json
sec rules; c 25 ceph osd crush rule dump -f json
sec stats; c 25 ceph osd pool stats -f json
for fs in $(c 25 ceph fs ls -f json | grep -o '"name": *"[^"]*"' | sed 's/.*: *"//;s/"$//' | head -4); do
  case "$fs" in *[!A-Za-z0-9._-]*) continue;; esac
  sec "purge:$fs"; c 25 ceph tell "mds.$fs:0" perf dump purge_queue
  sec "cache:$fs"; c 25 ceph tell "mds.$fs:0" perf dump mds_cache
done
for p in $(c 20 ceph osd pool ls | head -40); do
  case "$p" in .*|*[!A-Za-z0-9._-]*) continue;; esac
  sec "trash:$p";  c 15 rbd trash ls --pool "$p" --format json
  sec "images:$p"; c 25 rbd ls -l --pool "$p" --format json
done
mounts="$(findmnt -rn -t ceph -o TARGET 2>/dev/null | head -3)"
[ -n "$mounts" ] || { sec nomount; echo 1; }
for M in $mounts; do
  [ -d "$M" ] || continue
  sec "dir:$M"
  rb="$(xa ceph.dir.rbytes "$M")"
  case "$rb" in ''|*[!0-9]*) printf 'err\tCephFS is mounted here but its sizes could not be read (the node needs getfattr or python3).\n'; continue;; esac
  printf 'self\t%s\t%s\n' "$rb" "$(xa ceph.dir.rfiles "$M")"
  kids=""
  for d in "$M"/*/ "$M"/.[!.]*/; do
    [ -d "$d" ] || continue; d="\${d%/}"; [ -L "$d" ] && continue
    kids="$kids$(printf 'child\t%s\t%s\t%s' "$(xa ceph.dir.rbytes "$d")" "$(xa ceph.dir.rfiles "$d")" "$d")
"
  done
  printf '%s' "$kids"
  printf '%s' "$kids" | sort -t $'\t' -k2,2nr | head -3 | cut -f4 | while IFS= read -r top; do
    for d in "$top"/*/; do
      [ -d "$d" ] || continue; d="\${d%/}"; [ -L "$d" ] && continue
      printf 'sub\t%s\t%s\t%s\n' "$(xa ceph.dir.rbytes "$d")" "$(xa ceph.dir.rfiles "$d")" "$d"
    done
  done
done
`.replace(/\\\$\{/g, '${')

// ── recycle-bin paths ──────────────────────────────────────────────────────────

const SEGMENT = /^[A-Za-z0-9._@+,()& -]+$/
/** A path as the arr app sees it, in its plain form, or null when it is anything unusual (relative, "..", quotes, control characters). */
export function cleanContainerPath(p: unknown): string | null {
  if (typeof p !== 'string') return null
  const t = p.trim().replace(/\/+$/, '')
  if (!t.startsWith('/') || t.length > 300) return null
  const segs = t.split('/').slice(1)
  if (!segs.length) return null
  for (const s of segs) if (!s || s === '.' || s === '..' || !SEGMENT.test(s) || s !== s.trim()) return null
  return t
}

/** The folders the arr app and the bin share ("/media" for "/media/.recyclebin" and "/media/TV Shows"); "" when only "/". */
export function sharedPrefix(bin: string, root: string): string | null {
  const a = bin.split('/').slice(1); const b = root.split('/').slice(1)
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  // The bin must sit below the shared folder and the library folder strictly below it: that second folder is the proof the
  // bin's disk is the one the app sees, so a library folder that is the shared folder itself proves nothing.
  if (n >= a.length || n >= b.length) return null
  return n === 0 ? '' : '/' + a.slice(0, n).join('/')
}

/** The library folder that shares the most with the bin: the proof the bin is on the same disk the arr sees. */
export function pickRoot(bin: string, roots: string[]): { root: string; prefix: string } | null {
  let best: { root: string; prefix: string; n: number } | null = null
  for (const r of roots) {
    const root = cleanContainerPath(r); if (!root) continue
    const prefix = sharedPrefix(bin, root); if (prefix === null) continue
    const n = prefix ? prefix.split('/').length : 0
    if (!best || n > best.n) best = { root, prefix, n }
  }
  return best ? { root: best.root, prefix: best.prefix } : null
}

/**
 * The shell that finds the bin on this node. It maps the arr's path onto a CephFS mount by the folder the bin shares with
 * the library (both must exist there), then insists that the folder is real: not a link, not reached through one, inside the
 * mount, and not the mount itself. Every later step (listing, deleting) starts from the path this prints, never from the
 * arr's text.
 */
function findBin(bin: string, prefix: string, root: string): string {
  return String.raw`export LC_ALL=C
xa() { if command -v getfattr >/dev/null 2>&1; then getfattr -n "$1" --only-values "$2" 2>/dev/null; elif command -v python3 >/dev/null 2>&1; then python3 -c 'import os,sys; sys.stdout.write(os.getxattr(sys.argv[2], sys.argv[1]).decode())' "$1" "$2" 2>/dev/null; fi; }
BIN=${shellQuote(bin)}; PFX=${shellQuote(prefix)}; ROOT=${shellQuote(root)}
rb="\${BIN#"$PFX"}"; rt="\${ROOT#"$PFX"}"
real=""; mapped=""
for M in $(findmnt -rn -t ceph -o TARGET 2>/dev/null); do
  [ -d "$M$rt" ] || continue
  mapped="$M"
  cand="$M$rb"
  if [ -d "$cand" ] && [ ! -L "$cand" ]; then
    r="$(realpath -e -- "$cand" 2>/dev/null)"
    if [ "$r" = "$cand" ] && [ "$r" != "$M" ]; then real="$r"; break; fi
    echo "STATUS unsafe"; exit 0
  fi
  [ -e "$cand" ] && { echo "STATUS unsafe"; exit 0; }
done
if [ -z "$mapped" ]; then echo "STATUS unmapped"; exit 0; fi
if [ -z "$real" ]; then echo "STATUS absent"; exit 0; fi
`.replace(/\\\$\{/g, '${')
}

/** Read-only: the size, count and age of what is in the bin, and its top-level entries. */
export function binReadScript(bin: string, prefix: string, root: string): string {
  return findBin(bin, prefix, root) + String.raw`echo "STATUS ok"
echo "HOST $real"
echo "BYTES $(xa ceph.dir.rbytes "$real")"
echo "FILES $(xa ceph.dir.rfiles "$real")"
echo "OLDEST $(timeout 20 find "$real" -type f -printf '%T@\n' 2>/dev/null | sort -n | head -1)"
n=0
for e in "$real"/* "$real"/.[!.]*; do
  { [ -e "$e" ] || [ -L "$e" ]; } || continue
  name="\${e##*/}"
  case "$name" in *$'\n'*|*$'\r'*|*$'\t'*) echo "ODD 1"; continue;; esac
  n=$((n+1)); [ "$n" -gt 5000 ] && { echo "MORE 1"; break; }
  if [ -d "$e" ] && [ ! -L "$e" ]; then b="$(xa ceph.dir.rbytes "$e")"; else b="$(stat -c %s -- "$e" 2>/dev/null)"; fi
  printf 'ITEM\t%s\t%s\t%s\n' "$b" "$(stat -c %Y -- "$e" 2>/dev/null)" "$name"
done
`.replace(/\\\$\{/g, '${')
}

/**
 * Deletes exactly the named top-level entries of the bin, nothing else: each name must be a single path component, and
 * find -delete never follows a link (a link is removed, not what it points at). The bin folder itself stays.
 */
export function binEmptyScript(bin: string, prefix: string, root: string, names: string[]): string {
  for (const n of names) if (!safeEntryName(n)) throw new Error('A name in the bin is not one HyperProx will delete.')
  return findBin(bin, prefix, root) + String.raw`echo "STATUS ok"
d=0
while IFS= read -r name; do
  [ -n "$name" ] || continue
  case "$name" in .|..|*/*) continue;; esac
  t="$real/$name"
  { [ -e "$t" ] || [ -L "$t" ]; } || continue
  if find "$t" -delete 2>/dev/null; then d=$((d+1)); fi
done <<'HPX_BIN_LIST_END'
` + names.join('\n') + `\nHPX_BIN_LIST_END\necho "DELETED $d"\n`.replace(/\\\$\{/g, '${')
}

export function safeEntryName(n: string): boolean {
  return typeof n === 'string' && n.length > 0 && n.length <= 255 && n !== '.' && n !== '..' && !/[\/\n\r\t\0]/.test(n) && n !== 'HPX_BIN_LIST_END'
}

export interface BinItem { name: string; bytes: number; modified: number | null }
export interface BinReading {
  status: 'ok' | 'absent' | 'unmapped' | 'unsafe' | 'unreadable'
  host?: string; bytes: number; files: number; oldest: number | null; items: BinItem[]; more: boolean; odd: boolean
}

export function parseBinReading(out: string): BinReading {
  const r: BinReading = { status: 'unreadable', bytes: 0, files: 0, oldest: null, items: [], more: false, odd: false }
  for (const line of String(out ?? '').split('\n')) {
    const [k, ...rest] = line.split('\t')
    const first = k.split(' ')
    if (first[0] === 'STATUS') { const s = first[1]; r.status = s === 'ok' || s === 'absent' || s === 'unmapped' || s === 'unsafe' ? s : 'unreadable' }
    else if (first[0] === 'HOST') r.host = line.slice(5).trim()
    else if (first[0] === 'BYTES') r.bytes = num(first[1]) ?? 0
    else if (first[0] === 'FILES') r.files = num(first[1]) ?? 0
    else if (first[0] === 'OLDEST') { const t = num(first[1]); r.oldest = t === null ? null : Math.round(t * 1000) }
    else if (first[0] === 'ODD') r.odd = true
    else if (first[0] === 'MORE') r.more = true
    else if (k === 'ITEM' && rest.length >= 3) {
      const m = num(rest[1])
      r.items.push({ bytes: num(rest[0]) ?? 0, modified: m === null ? null : m * 1000, name: rest.slice(2).join('\t') })
    }
  }
  return r
}

/** What the person saw when they confirmed: the same names, in any order, give the same id. A new arrival changes it. */
export function listingId(names: string[]): string {
  return createHash('sha256').update([...names].sort().join('\n')).digest('hex').slice(0, 24)
}

// ── CephFS purge ───────────────────────────────────────────────────────────────

export interface Point { t: number; v: number }

export interface Purge {
  fs: string
  /** About how much is still being released, or null when it is none worth saying. */
  pendingBytes: number
  strays: number
  queued: number
  opsRunning: number
  draining: boolean
  bytesPerSec: number | null
  etaSeconds: number | null
  /** 0..100, or null when it cannot be told. */
  progress: number | null
  stalled: boolean
}

/**
 * CephFS frees a deleted file's objects later, from the metadata server's purge queue. The queue only counts items, so the
 * bytes still to go are read from the gap between what the data pool holds and what the file system says it contains.
 * The rate and the finish time come from the pool's own history: the data pool shrinking is the release happening.
 */
export function computePurge(i: { fs: string; poolStored: number | null; rootBytes: number | null; history: Point[]; queued: number; opsRunning: number; strays: number; now: number }): Purge {
  const pending = i.poolStored !== null && i.rootBytes !== null ? Math.max(0, i.poolStored - i.rootBytes) : 0
  const busy = i.queued > 0 || i.opsRunning > 0 || i.strays > 0
  const draining = busy && pending >= PURGE_MIN_BYTES
  const recent = i.history.filter(p => p.t >= i.now - 15 * 60_000).sort((a, b) => a.t - b.t)
  let bytesPerSec: number | null = null
  if (recent.length >= 2 && recent[recent.length - 1].t - recent[0].t >= 4 * 60_000) {
    const a = recent[0]; const b = recent[recent.length - 1]
    bytesPerSec = (a.v - b.v) / ((b.t - a.t) / 1000)
  }
  const etaSeconds = draining && bytesPerSec !== null && bytesPerSec > 1_000_000 ? Math.round(pending / bytesPerSec) : null
  const peak = Math.max(i.poolStored ?? 0, ...i.history.map(p => p.v))
  const span = i.rootBytes !== null ? peak - i.rootBytes : 0
  const progress = draining && span > pending && span > 0 ? Math.max(0, Math.min(99, Math.round((1 - pending / span) * 100))) : null
  const stalled = draining && recent.length >= 2 && recent[recent.length - 1].t - recent[0].t >= 10 * 60_000 && bytesPerSec !== null && bytesPerSec <= 1_000_000
  return { fs: i.fs, pendingBytes: pending, strays: i.strays, queued: i.queued, opsRunning: i.opsRunning, draining, bytesPerSec, etaSeconds, progress, stalled }
}

// ── pools, fullness, projection ────────────────────────────────────────────────

export interface Ratios { nearfull: number; backfillfull: number; full: number }
export interface PoolSpace {
  id: number; name: string; kind: 'cephfs' | 'rbd' | 'other'; size: number | null
  stored: number; used: number; maxAvail: number; percentUsed: number
  /** The disk class its rule places it on, and the fullest disk of that class. */
  deviceClass: string | null
  fullest: { name: string; percent: number } | null
  /** True when the pool keeps one copy on purpose (the cluster warns about it; that is accepted). */
  noReplicas: boolean
}

export function ratiosOf(dump: any): Ratios {
  const r = (v: unknown, d: number) => { const n = num(v); return n !== null && n > 0 && n <= 1 ? n : d }
  return { nearfull: r(dump?.nearfull_ratio, 0.85), backfillfull: r(dump?.backfillfull_ratio, 0.9), full: r(dump?.full_ratio, 0.95) }
}

/** "hdd" for a rule that takes its disks from "default~hdd"; null when it uses every class. */
export function ruleClass(rule: any): string | null {
  for (const s of rule?.steps ?? []) { const m = /~([A-Za-z0-9_-]+)$/.exec(String(s?.item_name ?? '')); if (m) return m[1] }
  return null
}

export function buildPools(i: { df: any; dump: any; rules: any; osdDf: any }): PoolSpace[] {
  const dumpPools: any[] = i.dump?.pools ?? []
  const ruleById = new Map<number, any>((Array.isArray(i.rules) ? i.rules : []).map((r: any) => [Number(r.rule_id), r]))
  const osds: Array<{ name: string; cls: string; pct: number }> = (i.osdDf?.nodes ?? []).filter((n: any) => n?.type === 'osd' || /^osd\./.test(String(n?.name)))
    .map((n: any) => ({ name: String(n.name), cls: String(n.device_class ?? ''), pct: Number(n.utilization) })).filter((o: any) => Number.isFinite(o.pct))
  return (i.df?.pools ?? []).filter((p: any) => !String(p.name).startsWith('.')).map((p: any): PoolSpace => {
    const d = dumpPools.find(x => Number(x.pool) === Number(p.id)) ?? {}
    const apps = Object.keys(d.application_metadata ?? {})
    const cls = ruleClass(ruleById.get(Number(d.crush_rule)))
    const pool = osds.filter(o => !cls || o.cls === cls)
    const top = pool.sort((a, b) => b.pct - a.pct)[0]
    const s = p.stats ?? {}
    return {
      id: Number(p.id), name: String(p.name), kind: apps.includes('cephfs') ? 'cephfs' : apps.includes('rbd') ? 'rbd' : 'other',
      size: num(d.size), stored: num(s.stored) ?? 0, used: num(s.bytes_used) ?? 0, maxAvail: num(s.max_avail) ?? 0,
      percentUsed: Math.round((num(s.percent_used) ?? 0) * 1000) / 10, deviceClass: cls, fullest: top ? { name: top.name, percent: Math.round(top.pct * 10) / 10 } : null,
      noReplicas: num(d.size) === 1,
    }
  })
}

/** "The fullest disk, osd.12, is at 83%; Ceph warns at 88%, stops moving data onto it at 92% and refuses writes at 96%." */
export function fullnessSentence(p: Pick<PoolSpace, 'fullest' | 'deviceClass'>, r: Ratios): string | null {
  if (!p.fullest) return null
  const pc = (x: number) => `${Math.round(x * 100)}%`
  const f = p.fullest
  const state = f.percent >= r.full * 100 ? 'is full: Ceph refuses writes to it'
    : f.percent >= r.backfillfull * 100 ? `is past ${pc(r.backfillfull)}: data is no longer moved onto it`
    : f.percent >= r.nearfull * 100 ? `is past ${pc(r.nearfull)}, where Ceph starts to warn`
    : `is at ${Math.round(f.percent)}%`
  return `The fullest ${p.deviceClass ? p.deviceClass + ' ' : ''}disk, ${f.name}, ${state}. Ceph warns at ${pc(r.nearfull)}, stops moving data onto a disk at ${pc(r.backfillfull)} and refuses writes at ${pc(r.full)}.`
}

export type FullLevel = 'ok' | 'near' | 'warn' | 'crit'
export function fullLevel(percent: number, r: Ratios): FullLevel {
  if (percent >= r.backfillfull * 100) return 'crit'
  if (percent >= r.nearfull * 100) return 'warn'
  if (percent >= r.nearfull * 100 - 3) return 'near'
  return 'ok'
}

export interface Trend {
  poolId: number; name: string
  /** The typical day (the median of the daily changes), and the middle half of the days as a range. */
  perDay: number | null; perDayLow: number | null; perDayHigh: number | null
  daysToFull: number | null; daysToFullSoon: number | null; daysToFullLate: number | null
  fullAt: number | null; spark: number[]; days: number
}

/** Bytes gained in each whole 24 hours, newest last. A pool that shrank has a negative day. */
export function dailyChanges(points: Point[]): number[] {
  if (points.length < 2) return []
  const last = points[points.length - 1]
  const out: number[] = []
  const at = (t: number) => { let best = points[0]; for (const p of points) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p; return best }
  for (let end = last.t; end - 86_400_000 >= points[0].t - 1800_000; end -= 86_400_000) out.unshift(at(end).v - at(end - 86_400_000).v)
  return out
}

const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); const i = (s.length - 1) * q; const lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo) }

/**
 * Bytes per day from the median of the daily changes, with the middle half of the days as a range. One busy day (a big import
 * or a download burst) moves the range, not the headline. Needs three whole days; less says nothing. Kept for callers that
 * want one number.
 */
export function slopePerDay(points: Point[]): number | null {
  const d = dailyChanges(points)
  return d.length >= 3 ? quantile(d, 0.5) : null
}

export function downsample(points: Point[], n = 28): number[] {
  if (points.length <= n) return points.map(p => p.v)
  return Array.from({ length: n }, (_, k) => points[Math.round((k * (points.length - 1)) / (n - 1))].v)
}

export function buildTrend(pool: Pick<PoolSpace, 'id' | 'name' | 'maxAvail'>, points: Point[], now: number): Trend {
  const d = dailyChanges(points)
  const ok = d.length >= 3
  const perDay = ok ? quantile(d, 0.5) : null
  const low = ok ? quantile(d, 0.25) : null
  const high = ok ? quantile(d, 0.75) : null
  const days = points.length ? Math.round(((points[points.length - 1].t - points[0].t) / 86_400_000) * 10) / 10 : 0
  const toFull = (r: number | null) => (r !== null && r > 1_000_000 && pool.maxAvail > 0 ? pool.maxAvail / r : null)
  const daysToFull = toFull(perDay)
  return { poolId: pool.id, name: pool.name, perDay, perDayLow: low, perDayHigh: high, daysToFull, daysToFullSoon: toFull(high), daysToFullLate: toFull(low),
    fullAt: daysToFull !== null ? now + daysToFull * 86_400_000 : null, spark: downsample(points), days }
}

export function daysWords(d: number): string {
  if (d > 365) return 'more than a year'
  if (d >= 60) return `about ${Math.round(d / 30)} months`
  if (d >= 14) return `about ${Math.round(d / 7)} weeks`
  if (d >= 2) return `about ${Math.round(d)} days`
  return d >= 1 ? 'about a day' : 'under a day'
}

// ── folders and images ─────────────────────────────────────────────────────────

export interface Folder { path: string; name: string; bytes: number; files: number; share: number; children: Folder[] }

export interface MountFolders { mount: string; bytes: number; files: number; folders: Folder[]; error?: string }

export function parseFolders(out: Record<string, string>): MountFolders[] {
  const res: MountFolders[] = []
  for (const key of Object.keys(out)) {
    if (!key.startsWith('dir:')) continue
    const mount = key.slice(4)
    let total = 0; let files = 0; let error: string | undefined
    const kids: Folder[] = []; const subs: Folder[] = []
    for (const line of out[key].split('\n')) {
      const c = line.split('\t')
      if (c[0] === 'err') error = c.slice(1).join(' ')
      else if (c[0] === 'self') { total = num(c[1]) ?? 0; files = num(c[2]) ?? 0 }
      else if ((c[0] === 'child' || c[0] === 'sub') && c.length >= 4) {
        const path = c.slice(3).join('\t'); const bytes = num(c[1]); if (bytes === null) continue
        ;(c[0] === 'child' ? kids : subs).push({ path, name: path.slice(path.lastIndexOf('/') + 1), bytes, files: num(c[2]) ?? 0, share: 0, children: [] })
      }
    }
    for (const k of kids) {
      k.share = total > 0 ? k.bytes / total : 0
      k.children = subs.filter(s => s.path.startsWith(k.path + '/') && !s.path.slice(k.path.length + 1).includes('/'))
        .sort((a, b) => b.bytes - a.bytes).slice(0, 6).map(s => ({ ...s, share: total > 0 ? s.bytes / total : 0 }))
    }
    res.push(error ? { mount, bytes: 0, files: 0, folders: [], error } : { mount, bytes: total, files, folders: kids.sort((a, b) => b.bytes - a.bytes).slice(0, 12) })
  }
  return res
}

export interface RbdImage { pool: string; name: string; provisioned: number; snapshots: number; guest: { vmid: number; name: string; type: string } | null }

/** `rbd ls -l` lists an image once and then once more for each snapshot ("image@snap"): one image, with its snapshots counted. */
export function parseImages(out: Record<string, string>, guests: Map<number, { name: string; type: string }>): RbdImage[] {
  const res = new Map<string, RbdImage>()
  const snaps = new Map<string, number>()
  for (const key of Object.keys(out)) {
    if (!key.startsWith('images:')) continue
    const pool = key.slice(7)
    const rows = json<any[]>(out[key]) ?? []
    for (const r of Array.isArray(rows) ? rows : []) {
      const size = num(r?.size); if (size === null || !r?.image) continue
      const id = `${pool}/${r.image}`
      if (r.snapshot) { snaps.set(id, (snaps.get(id) ?? 0) + 1); continue }
      if (res.has(id)) continue
      const m = /^(?:vm|base)-(\d+)-/.exec(String(r.image))
      const g = m ? guests.get(Number(m[1])) : undefined
      res.set(id, { pool, name: String(r.image), provisioned: size, snapshots: 0, guest: g ? { vmid: Number(m![1]), ...g } : null })
    }
  }
  for (const [id, n] of snaps) { const i = res.get(id); if (i) i.snapshots = n }
  return [...res.values()].sort((a, b) => b.provisioned - a.provisioned).slice(0, 8)
}

export interface TrashItem { pool: string; name: string; deletedAt: number | null }
export function parseTrash(out: Record<string, string>): TrashItem[] {
  const res: TrashItem[] = []
  for (const key of Object.keys(out)) {
    if (!key.startsWith('trash:')) continue
    for (const r of json<any[]>(out[key]) ?? []) if (r?.name) res.push({ pool: key.slice(6), name: String(r.name), deletedAt: r.deletion_time ? Date.parse(r.deletion_time) || null : null })
  }
  return res
}

// ── activity ───────────────────────────────────────────────────────────────────

export interface PoolActivity { name: string; readBps: number; writeBps: number; readIops: number; writeIops: number }
export interface Recovery { active: boolean; bytesPerSec: number; objectsPerSec: number; movingObjects: number; movingShare: number; etaSeconds: number | null; degraded: boolean }

export function parseActivity(stats: any): { pools: PoolActivity[]; recovery: Recovery } {
  const rows: any[] = Array.isArray(stats) ? stats : []
  const pools = rows.filter(r => !String(r.pool_name).startsWith('.')).map(r => ({
    name: String(r.pool_name), readBps: num(r.client_io_rate?.read_bytes_sec) ?? 0, writeBps: num(r.client_io_rate?.write_bytes_sec) ?? 0,
    readIops: num(r.client_io_rate?.read_op_per_sec) ?? 0, writeIops: num(r.client_io_rate?.write_op_per_sec) ?? 0,
  }))
  let bytes = 0; let ops = 0; let moving = 0; let share = 0; let degraded = false
  for (const r of rows) {
    bytes += num(r.recovery_rate?.recovering_bytes_per_sec) ?? 0
    ops += num(r.recovery_rate?.recovering_objects_per_sec) ?? 0
    moving += (num(r.recovery?.misplaced_objects) ?? 0) + (num(r.recovery?.degraded_objects) ?? 0)
    share = Math.max(share, num(r.recovery?.misplaced_ratio) ?? 0, num(r.recovery?.degraded_ratio) ?? 0)
    if ((num(r.recovery?.degraded_objects) ?? 0) > 0) degraded = true
  }
  const active = moving > 0 || bytes > 0
  return { pools, recovery: { active, bytesPerSec: bytes, objectsPerSec: ops, movingObjects: moving, movingShare: share, etaSeconds: moving > 0 && ops > 0 ? Math.round(moving / ops) : null, degraded } }
}

export interface GuestIo { id: string; vmid: number; name: string; type: string; readBps: number; writeBps: number }

/** The two "max by (id)" answers, joined to the guest's name; the busiest first. */
export function joinGuestIo(read: any[], write: any[], info: any[]): GuestIo[] {
  const val = (r: any) => num(Array.isArray(r?.value) ? r.value[1] : null) ?? 0
  const map = new Map<string, GuestIo>()
  const names = new Map<string, { name: string; type: string }>()
  for (const r of info) { const id = String(r?.metric?.id ?? ''); if (id && !names.has(id)) names.set(id, { name: String(r.metric.name ?? ''), type: String(r.metric.type ?? '') }) }
  const touch = (id: string) => {
    let g = map.get(id)
    if (!g) { const m = /^(lxc|qemu)\/(\d+)$/.exec(id); if (!m) return null; const n = names.get(id); g = { id, vmid: Number(m[2]), name: n?.name ?? id, type: n?.type ?? m[1], readBps: 0, writeBps: 0 }; map.set(id, g) }
    return g
  }
  for (const r of read) { const g = touch(String(r?.metric?.id ?? '')); if (g) g.readBps = Math.max(0, val(r)) }
  for (const r of write) { const g = touch(String(r?.metric?.id ?? '')); if (g) g.writeBps = Math.max(0, val(r)) }
  return [...map.values()].filter(g => g.readBps + g.writeBps > 0).sort((a, b) => (b.readBps + b.writeBps) - (a.readBps + a.writeBps))
}

// ── problems ───────────────────────────────────────────────────────────────────

export interface BinRow { id: string; apps: Array<{ app: string; cleanupDays: number | null }>; path: string }
export interface Problem {
  id: string; level: 'crit' | 'warn' | 'info'; title: string; detail: string
  action: { kind: 'empty-bin'; binId: string } | { kind: 'open'; section: 'purge' | 'bins' | 'folders' | 'pools' | 'activity' } | null
}

export function buildProblems(i: {
  ratios: Ratios; pools: PoolSpace[]; trends: Trend[]; purge: Purge[]
  bins: Array<{ id: string; path: string; bytes: number; status: string }>; trash: TrashItem[]; fmt: (b: number) => string
}): Problem[] {
  const out: Problem[] = []
  for (const p of i.pools) {
    if (!p.fullest) continue
    const lvl = fullLevel(p.fullest.percent, i.ratios)
    if (lvl === 'ok') continue
    out.push({
      id: `full:${p.name}`, level: lvl === 'crit' ? 'crit' : lvl === 'warn' ? 'warn' : 'info',
      title: lvl === 'near' ? `${p.name}: a disk is close to Ceph's warning level` : `${p.name}: a disk is past Ceph's ${lvl === 'crit' ? 'backfill' : 'nearly-full'} level`,
      detail: fullnessSentence(p, i.ratios) ?? '', action: { kind: 'open', section: 'folders' },
    })
  }
  for (const t of i.trends) {
    if (t.daysToFull === null || t.daysToFull > FULL_WARN_DAYS) continue
    out.push({ id: `fill:${t.name}`, level: t.daysToFull <= FULL_CRIT_DAYS ? 'crit' : 'warn', title: `${t.name} is on course to fill in ${daysWords(t.daysToFull)}`,
      detail: `Typical day over the last ${Math.max(1, Math.round(t.days))} days: ${i.fmt(t.perDay ?? 0)} (middle half of days ${i.fmt(Math.max(0, t.perDayLow ?? 0))} to ${i.fmt(t.perDayHigh ?? 0)}). That runs out of room in ${t.daysToFullSoon !== null ? `${daysWords(t.daysToFullSoon)} to ${t.daysToFullLate !== null ? daysWords(t.daysToFullLate) : 'a long time'}` : daysWords(t.daysToFull)}, a guess that moves with each big import.`,
      action: { kind: 'open', section: 'folders' } })
  }
  for (const b of i.bins) {
    if (b.status !== 'ok' || b.bytes < BIN_WARN_BYTES) continue
    out.push({ id: `bin:${b.id}`, level: 'warn', title: `A recycle bin holds ${i.fmt(b.bytes)}`, detail: `${b.path} is deleted files the apps are keeping. Emptying it gives the space back.`, action: { kind: 'empty-bin', binId: b.id } })
  }
  for (const u of i.purge) {
    if (u.stalled) out.push({ id: `purge:${u.fs}`, level: 'warn', title: 'Freed space is not being released', detail: `About ${i.fmt(u.pendingBytes)} is waiting to be released, but the file system's cleanup has not moved for 10 minutes.`, action: { kind: 'open', section: 'purge' } })
  }
  if (i.trash.length) out.push({ id: 'rbd-trash', level: 'info', title: `${i.trash.length} deleted disk image${i.trash.length === 1 ? '' : 's'} still in Ceph's trash`, detail: 'They still take space until the trash is emptied.', action: { kind: 'open', section: 'pools' } })
  const rank = { crit: 0, warn: 1, info: 2 }
  return out.sort((a, b) => rank[a.level] - rank[b.level])
}

export const TB = TIB
