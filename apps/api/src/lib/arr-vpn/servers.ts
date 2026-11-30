// =============================================================================
//  HyperProx — Arr Stack VPN panel: choosing the VPN provider and server (pure: table, scripts, parsing, the plan)
//
//  Gluetun keeps every provider's server list in its own servers.json (inside the Gluetun container,
//  /gluetun/servers.json): the same file it picks servers from, so the names are exactly the ones its SERVER_REGIONS /
//  SERVER_COUNTRIES / SERVER_CITIES settings take. Everything is read and measured INSIDE the stack's guest (the same
//  pct exec path as the rest of the panel):
//
//   - a provider's places (that forward ports, where the list says), one address each;
//   - the round-trip time to each: three pings, the median, from the guest (the distance to the server, not the speed);
//   - the live tunnel: a small fetch through it, timed, and a short download through it.
//
//  Switching changes only the keys it names in the stack's .env. The compose file says which .env key each Gluetun
//  setting comes from (SERVER_REGIONS: ${PIA_REGION:-...}); only those keys are written. A copy of the file is kept
//  first, and a failed switch is undone by putting that copy back. The scripts never print the file: a login travels in
//  the script (stdin of the guest shell, never a command line) and is never printed, logged or audited.
//
//  The table below was checked against Gluetun's wiki (setup/providers/*, advanced/vpn-port-forwarding): port
//  forwarding is built in for four providers only.
// =============================================================================

export type Protocol = 'openvpn' | 'wireguard'
export type Field = 'region' | 'country' | 'city'
export interface CredField { key: 'openvpn_user' | 'openvpn_password' | 'wireguard_private_key' | 'wireguard_addresses'; env: string; label: string; secret: boolean; optional?: boolean }

export interface ProviderAdapter {
  /** Gluetun's name for the provider (the key in servers.json, and VPN_SERVICE_PROVIDER). */
  id: string
  label: string
  protocols: Protocol[]
  /** Gluetun forwards a port for this provider. Without one, torrents are slower: nobody can connect in. */
  portForward: boolean
  /** The kind of place that is chosen, and the Gluetun setting it is chosen with. */
  field: Field
  env: 'SERVER_REGIONS' | 'SERVER_COUNTRIES' | 'SERVER_CITIES'
  creds: Record<Protocol, CredField[]>
  /** OpenVPN port forwarding wants "+pmp" on the username (ProtonVPN). */
  pmpSuffix?: boolean
  /** One line for the picker. */
  note?: string
}

const OVPN: CredField[] = [
  { key: 'openvpn_user', env: 'OPENVPN_USER', label: 'Username', secret: false },
  { key: 'openvpn_password', env: 'OPENVPN_PASSWORD', label: 'Password', secret: true },
]
const WG: CredField[] = [{ key: 'wireguard_private_key', env: 'WIREGUARD_PRIVATE_KEY', label: 'WireGuard private key', secret: true }]
const WG_ADDR: CredField[] = [...WG, { key: 'wireguard_addresses', env: 'WIREGUARD_ADDRESSES', label: 'WireGuard address (like 10.64.1.2/32)', secret: false }]

export const ADAPTERS: ProviderAdapter[] = [
  { id: 'private internet access', label: 'Private Internet Access', protocols: ['openvpn'], portForward: true, field: 'region', env: 'SERVER_REGIONS', creds: { openvpn: OVPN, wireguard: [] },
    note: 'Gluetun supports OpenVPN for this provider.' },
  { id: 'protonvpn', label: 'ProtonVPN', protocols: ['openvpn', 'wireguard'], portForward: true, field: 'country', env: 'SERVER_COUNTRIES', creds: { openvpn: OVPN, wireguard: WG }, pmpSuffix: true,
    note: 'Port forwarding: with WireGuard, turn on NAT-PMP when you create the WireGuard file at Proton; with OpenVPN HyperProx adds "+pmp" to the username.' },
  { id: 'perfect privacy', label: 'Perfect Privacy', protocols: ['openvpn'], portForward: true, field: 'city', env: 'SERVER_CITIES', creds: { openvpn: OVPN, wireguard: [] } },
  { id: 'privatevpn', label: 'PrivateVPN', protocols: ['openvpn'], portForward: true, field: 'country', env: 'SERVER_COUNTRIES', creds: { openvpn: OVPN, wireguard: [] },
    note: 'Port forwarding works with OpenVPN only.' },
  { id: 'mullvad', label: 'Mullvad', protocols: ['wireguard'], portForward: false, field: 'city', env: 'SERVER_CITIES', creds: { openvpn: [], wireguard: WG_ADDR } },
]

export function adapterFor(provider: string | null | undefined): ProviderAdapter | null {
  const p = String(provider ?? '').trim().toLowerCase()
  return ADAPTERS.find(a => a.id === p) ?? null
}

/** The vault item a provider's saved login lives in. */
export const VAULT_CATEGORY = 'arr-vpn'
export const vaultItem = (a: ProviderAdapter) => a.id.replace(/[^a-z0-9]+/g, '-')

/** The login fields a provider + protocol needs. */
export const credFields = (a: ProviderAdapter, p: Protocol): CredField[] => a.creds[p] ?? []

/** What the picker says about port forwarding. */
export const NO_PORT_WARNING = 'Slower torrents: no open port.'

/** A place name Gluetun's list holds. Nothing that could end a shell word or an .env line. */
export const REGION_NAME = /^[\p{L}\p{N} .()&-]{1,60}$/u
export const validRegion = (v: unknown): v is string => typeof v === 'string' && REGION_NAME.test(v) && v.trim() === v

export const SETTING_NAMES = ['VPN_SERVICE_PROVIDER', 'VPN_TYPE', 'OPENVPN_USER', 'OPENVPN_PASSWORD', 'WIREGUARD_PRIVATE_KEY', 'WIREGUARD_ADDRESSES', 'VPN_PORT_FORWARDING', 'SERVER_REGIONS', 'SERVER_COUNTRIES', 'SERVER_CITIES'] as const
const OPEN_VALUE = new Set(['VPN_SERVICE_PROVIDER', 'VPN_TYPE', 'VPN_PORT_FORWARDING'])

/** Finds the compose setting for ENV: sets dir, cf (compose file), var (the .env key it comes from, if it does). */
const FIND_SETTING = String.raw`dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' gluetun 2>/dev/null)
cf=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' gluetun 2>/dev/null | cut -d, -f1)
resolve() {
  l=$(grep -E "^[[:space:]]*-?[[:space:]]*['\"]?$1[[:space:]]*[:=]" "$cf" 2>/dev/null | head -n 1)
  [ -n "$l" ] || { echo none; return; }
  v=$(printf '%s' "$l" | sed -nE 's/.*\$\{([A-Za-z_][A-Za-z0-9_]*)([:?-][^}]*)?\}.*/\1/p')
  case "$v" in '') ;; *[!A-Za-z0-9_]*) echo none; return;; *)
    if printf '%s' "$l" | grep -qE '\$\{[A-Za-z_][A-Za-z0-9_]*:-[^}]+\}'; then echo "var:$v:d"; else echo "var:$v"; fi; return;; esac
  echo "lit:$(printf '%s' "$l" | sed -E 's/^[^:=]*[:=][[:space:]]*//' | tr -d "'\"" | sed -E 's/[[:space:]]+$//')"
}
`

export const MEASURE_TIMEOUT_MS = 90_000

/** The provider keys Gluetun's list holds, and which compose settings are free to change (kinds only; no literal credentials). */
export function capsScript(): string {
  const names = SETTING_NAMES.map(n => `${n}${OPEN_VALUE.has(n) ? ':open' : ''}`).join(' ')
  return String.raw`set -u
b64() { base64 -w0 2>/dev/null || base64 | tr -d '\n'; }
mark() { printf '@@%s %s\n' "$1" "$(printf '%s' "$2" | b64)"; }
command -v docker >/dev/null 2>&1 || { echo '@@nodocker'; exit 0; }
docker inspect gluetun >/dev/null 2>&1 || { echo '@@nogluetun'; exit 0; }
${FIND_SETTING}
out=''
for n in ${names}; do
  nm=\${n%:open}
  r=$(resolve "$nm")
  case "$r" in lit:*) [ "$n" = "$nm" ] && r=lit;; esac
  out="$out$nm=$r
"
done
mark caps "$out"
mark prov "$(docker exec gluetun sed -n 's/^  "\([^"]*\)": {$/\1/p' /gluetun/servers.json 2>/dev/null | head -n 80)"
echo '@@end'
`.replace(/\\\$\{n%:open\}/g, '${n%:open}')
}

/** Read the list (and, when `measure`, time it) for one provider. `current` also times the live tunnel. */
export function serversScript(a: ProviderAdapter, vpnType: Protocol | null, measure: boolean, tunnel = false): string {
  const t = vpnType ?? ''
  return String.raw`set -u
b64() { base64 -w0 2>/dev/null || base64 | tr -d '\n'; }
mark() { printf '@@%s %s\n' "$1" "$(printf '%s' "$2" | b64)"; }
command -v docker >/dev/null 2>&1 || { echo '@@nodocker'; exit 0; }
docker inspect gluetun >/dev/null 2>&1 || { echo '@@nogluetun'; exit 0; }
${FIND_SETTING}
var=''
r=$(resolve ${a.env}); case "$r" in var:*) var=\${r#var:}; var=\${var%%:*};; esac
cur=''
if [ -n "$var" ] && [ -f "$dir/.env" ]; then cur=$(grep -m 1 "^$var=" "$dir/.env" | cut -d= -f2- | tr -d '"' | tr -d "'"); fi
mark cfg "$var|$cur"
list=$(docker exec gluetun cat /gluetun/servers.json 2>/dev/null | awk -v prov='${a.id}' -v field='${a.field}' -v want='${t}' -v needpf='${a.portForward ? 1 : 0}' '
  function val(l,   p) { split(l, p, "\""); return p[4] }
  $0 ~ "^  \"" prov "\": \\{" { sec = 1; next }
  sec && /^  "/ { sec = 0 }
  sec && /^      \{/ { reg = ""; vpn = ""; pf = ""; ip = ""; inips = 0; next }
  sec && /^        "vpn":/ { vpn = val($0) }
  sec && $0 ~ "^        \"" field "\":" { reg = val($0) }
  sec && /^        "port_forward":/ { pf = ($0 ~ /true/) ? "true" : "false" }
  sec && /^        "ips": \[/ { inips = 1; next }
  sec && inips && /\]/ { inips = 0 }
  sec && inips && ip == "" { l = $0; gsub(/[ ",]/, "", l); if (l ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) ip = l }
  sec && /^      \}/ {
    if (reg != "" && ip != "" && (want == "" || vpn == want) && (needpf == 0 || pf == "" || pf == "true") && reg ~ /^[A-Za-z0-9 .()&-]+$/ && !(reg in seen)) { seen[reg] = 1; print ip "|" reg }
  }')
[ -n "$list" ] || echo '@@nolist'
${measure ? String.raw`
printf '%s\n' "$list" | grep . | xargs -P 32 -I{} sh -c '
  l="$1"; ip=${'$'}{l%%|*}; name=${'$'}{l#*|}
  ms=$(ping -c 3 -i 0.3 -W 1 "$ip" 2>/dev/null | sed -n "s/.*time=\([0-9.]*\) ms.*/\1/p" | sort -n | awk "{a[NR]=\$1} END{if(NR) print a[int((NR+1)/2)]}")
  printf "@@lat %s\n" "$(printf "%s|%s" "$name" "${'$'}{ms:-}" | base64 -w0)"
' _ {}
` : String.raw`
printf '%s\n' "$list" | grep . | while IFS='|' read -r ip name; do mark lat "$name|"; done
`}
${tunnel ? String.raw`
if [ "$(docker inspect --format '{{.State.Status}}' gluetun 2>/dev/null)" = running ]; then
  n0=$(date +%s%N); docker exec gluetun true >/dev/null 2>&1; n1=$(date +%s%N); over=$(( (n1 - n0) / 1000000 ))
  for i in 1 2 3; do
    s=$(date +%s%N); docker exec gluetun wget -qO /dev/null -T 5 http://1.1.1.1/cdn-cgi/trace >/dev/null 2>&1 && ok=1 || ok=0; e=$(date +%s%N)
    [ "$ok" = 1 ] && { m=$(( (e - s) / 1000000 - over )); [ "$m" -lt 1 ] && m=1; echo "$m"; }
  done | sort -n > /tmp/.hpx-vpn-lat.$$
  lat=$(awk '{a[NR]=$1} END{if(NR) print a[int((NR+1)/2)]}' /tmp/.hpx-vpn-lat.$$); rm -f /tmp/.hpx-vpn-lat.$$
  s=$(date +%s%N); bytes=$(docker exec gluetun wget -qO- -T 10 'http://speed.cloudflare.com/__down?bytes=6000000' 2>/dev/null | head -c 6000000 | wc -c); e=$(date +%s%N)
  mark tun "${'$'}{lat:-}|$bytes|$(( (e - s) / 1000000 - over ))"
fi
` : ''}
echo '@@end'
`.replace(/\\\$\{/g, '${')
}

export interface ServersReading {
  docker: boolean
  present: boolean
  complete: boolean
  listed: boolean
  /** The .env key the compose file takes the place from, and its value there (null: not set in .env). */
  setting: { key: string | null; current: string | null }
  rows: Array<{ region: string; ms: number | null }>
  tunnel: { latencyMs: number | null; throughputBps: number | null } | null
}

const dec = (s: string) => Buffer.from(s, 'base64').toString('utf8').trim()

export function parseServers(output: string): ServersReading {
  const lines = String(output ?? '').split('\n').map(l => l.trim())
  const r: ServersReading = { docker: !lines.includes('@@nodocker'), present: !lines.includes('@@nogluetun') && !lines.includes('@@nodocker'), complete: lines.includes('@@end'), listed: !lines.includes('@@nolist'), setting: { key: null, current: null }, rows: [], tunnel: null }
  if (!r.present) return r
  const seen = new Set<string>()
  for (const l of lines) {
    const m = /^@@([a-z]+) ?([A-Za-z0-9+/=]*)$/.exec(l)
    if (!m) continue
    const body = dec(m[2] ?? '')
    if (m[1] === 'cfg') {
      const i = body.indexOf('|')
      const key = body.slice(0, i), cur = body.slice(i + 1)
      r.setting = { key: /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : null, current: validRegion(cur) ? cur : null }
    } else if (m[1] === 'lat') {
      const i = body.lastIndexOf('|')
      const region = body.slice(0, i), ms = body.slice(i + 1)
      if (!validRegion(region) || seen.has(region)) continue
      seen.add(region)
      const n = Number(ms)
      r.rows.push({ region, ms: ms !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null })
    } else if (m[1] === 'tun') {
      const [lat, bytes, ms] = body.split('|').map(Number)
      const dur = Number.isFinite(ms) && ms > 200 ? ms : null
      r.tunnel = {
        latencyMs: Number.isFinite(lat) && lat > 0 ? lat : null,
        // Under ~100 KB the download did not really run (wget failed): no figure rather than a nonsense one.
        throughputBps: dur && Number.isFinite(bytes) && bytes > 100_000 ? Math.round(bytes / (dur / 1000)) : null,
      }
    }
  }
  return r
}

/** How the compose file takes each Gluetun setting: from an .env key, as a fixed value, or not at all. */
export interface Caps {
  present: boolean
  kinds: Record<string, { kind: 'var'; hasDefault: boolean } | { kind: 'lit'; value?: string } | { kind: 'none' }>
  /** Providers Gluetun's own list holds. */
  listed: string[]
}
export function parseCaps(output: string): Caps {
  const lines = String(output ?? '').split('\n').map(l => l.trim())
  const c: Caps = { present: !lines.includes('@@nogluetun') && !lines.includes('@@nodocker'), kinds: {}, listed: [] }
  for (const l of lines) {
    const m = /^@@([a-z]+) ?([A-Za-z0-9+/=]*)$/.exec(l)
    if (!m) continue
    const body = Buffer.from(m[2] ?? '', 'base64').toString('utf8')
    if (m[1] === 'caps') {
      for (const row of body.split('\n')) {
        const i = row.indexOf('=')
        const name = row.slice(0, i), v = row.slice(i + 1).trim()
        if (!(SETTING_NAMES as readonly string[]).includes(name)) continue
        c.kinds[name] = v.startsWith('var:') ? { kind: 'var', hasDefault: v.endsWith(':d') }
          : v.startsWith('lit:') ? { kind: 'lit', value: v.slice(4).slice(0, 80) } : v === 'lit' ? { kind: 'lit' } : { kind: 'none' }
      }
    } else if (m[1] === 'prov') c.listed = body.split('\n').map(s => s.trim()).filter(s => /^[a-z0-9 ._-]{1,40}$/i.test(s)).map(s => s.toLowerCase())
  }
  return c
}

// ── what the picker shows ───────────────────────────────────────────────────

export interface ServerRow { region: string; latencyMs: number | null; current: boolean }
export interface Tip { region: string; latencyMs: number; currentMs: number }
export interface ServerList {
  present: boolean
  unavailable?: string
  provider: string | null
  providerLabel: string | null
  /** The kind of place ("region", "country", "city"). */
  field: Field | null
  /** Switching the place is possible on this stack. */
  switchable: boolean
  switchNote?: string
  chosen: string | null
  measuredAt: string
  rows: ServerRow[]
  tunnel: { latencyMs: number | null; throughputBps: number | null; qbitDownBps: number | null } | null
  tip: Tip | null
}

export interface ProviderRow {
  id: string
  label: string
  /** In the table (can be chosen), or only named because Gluetun's list holds it. */
  known: boolean
  protocols: Protocol[]
  portForward: boolean
  /** Shown when there is no open port to forward. */
  warning?: string
  current: boolean
  /** Can this stack be switched to it? */
  switchable: boolean
  /** Why not, or what to know. */
  note?: string
  hasServerList: boolean
  /** Saved login in the vault: 'saved', 'none', or 'unknown' while the vault is locked. */
  login: 'saved' | 'none' | 'unknown'
  fields: Record<Protocol, Array<{ key: string; label: string; secret: boolean; optional: boolean }>>
}

/** Rows sorted fastest first (no answer last), the current one marked. Pure. */
export function buildRows(rows: ServersReading['rows'], chosen: string | null): ServerRow[] {
  const mine = (chosen ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  return rows
    .map(r => ({ region: r.region, latencyMs: r.ms, current: mine.includes(r.region.toLowerCase()) }))
    .sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity) || a.region.localeCompare(b.region))
}

/**
 * Worth suggesting only when the server in use is at least twice as far as the best one and 50 ms worse. The current
 * server's own measured time is used (like for like); the tunnel's fetch time only when it is not in the list.
 */
export function tipFor(rows: ServerRow[], tunnelMs: number | null): Tip | null {
  const cur = rows.find(r => r.current)
  const best = rows.find(r => r.latencyMs !== null && !r.current)
  const now = cur?.latencyMs ?? tunnelMs
  if (!best || best.latencyMs === null || now === null || now === undefined) return null
  if (now >= best.latencyMs * 2 && now - best.latencyMs >= 50) return { region: best.region, latencyMs: best.latencyMs, currentMs: now }
  return null
}

/** The table plus what Gluetun's list adds, with what this stack can do about each. Pure. */
export function providerRows(o: { current: string | null; caps: Caps | null; vpnType: Protocol | null; saved: Record<string, boolean> | null }): ProviderRow[] {
  const cur = String(o.current ?? '').trim().toLowerCase()
  const k = o.caps?.kinds ?? {}
  const rows: ProviderRow[] = []
  const names = [...new Set([...ADAPTERS.map(a => a.id), ...(o.caps?.listed ?? [])])]
  for (const id of names) {
    const a = adapterFor(id)
    const login = o.saved === null ? 'unknown' : o.saved[id] ? 'saved' : 'none'
    const fields = (p: Protocol) => (a ? credFields(a, p) : []).map(f => ({ key: f.key, label: f.label, secret: f.secret, optional: !!f.optional }))
    const row: ProviderRow = {
      id, label: a?.label ?? id.replace(/\b\w/g, c => c.toUpperCase()), known: !!a, protocols: a?.protocols ?? [], portForward: !!a?.portForward,
      ...(a && !a.portForward ? { warning: NO_PORT_WARNING } : {}), current: id === cur, switchable: false,
      hasServerList: (o.caps?.listed ?? []).includes(id), login, fields: { openvpn: fields('openvpn'), wireguard: fields('wireguard') },
    }
    if (!a) row.note = 'Switch not available yet.'
    else if (id === cur) row.note = 'In use now.'
    else {
      const why = providerBlock(a, a.protocols.includes(o.vpnType ?? 'openvpn') ? (o.vpnType ?? 'openvpn') : a.protocols[0], k)
      row.switchable = why === null
      if (why) row.note = why
      else if (a.note) row.note = a.note
    }
    rows.push(row)
  }
  return rows.sort((x, y) => Number(y.current) - Number(x.current) || Number(y.known) - Number(x.known) || x.label.localeCompare(y.label))
}

/** Why this stack's compose file cannot be pointed at `a` over `protocol`, or null. */
export function providerBlock(a: ProviderAdapter, protocol: Protocol, k: Caps['kinds']): string | null {
  if (!a.protocols.includes(protocol)) return `${a.label} does not work with ${protocol === 'wireguard' ? 'WireGuard' : 'OpenVPN'} in Gluetun.`
  const fixed = (name: string, want?: string) => {
    const x = k[name]
    return x?.kind === 'lit' && (want === undefined || x.value !== want)
  }
  if (!k.VPN_SERVICE_PROVIDER) return 'Not checked yet.'
  if (fixed('VPN_SERVICE_PROVIDER', a.id)) return 'This stack\'s compose file names its provider directly, so HyperProx cannot change it. The Catalogue\'s Arr Stack can.'
  if (k.VPN_SERVICE_PROVIDER.kind === 'none') return 'This stack\'s compose file does not set a provider.'
  if (fixed('VPN_TYPE', protocol)) return `This stack is fixed to ${protocol === 'wireguard' ? 'OpenVPN' : 'WireGuard'}; ${a.label} over ${protocol === 'wireguard' ? 'WireGuard' : 'OpenVPN'} needs a different compose file.`
  for (const f of credFields(a, protocol)) if (k[f.env]?.kind !== 'var') return `This stack's compose file has no setting for the ${f.label.toLowerCase()}, so HyperProx cannot give it one.`
  if (!a.portForward && k.VPN_PORT_FORWARDING?.kind === 'lit' && /^(on|yes|true)$/i.test(k.VPN_PORT_FORWARDING.value ?? '')) return 'This stack\'s compose file turns port forwarding on directly, which this provider cannot do.'
  for (const e of ['SERVER_REGIONS', 'SERVER_COUNTRIES', 'SERVER_CITIES']) {
    const x = k[e]
    if (x?.kind === 'lit' && x.value) return `This stack's compose file fixes ${e}, so HyperProx cannot change the place.`
    if (x?.kind === 'var' && x.hasDefault && e !== a.env) return `This stack's compose file has a default for ${e} that would not suit ${a.label}.`
  }
  return null
}

// ── switching ───────────────────────────────────────────────────────────────

/** One setting to write. `set` writes the value, `clear` writes it empty, `unset` removes the key. */
export interface PlanEntry { name: string; mode: 'set' | 'clear' | 'unset'; value: string }

/** The region-only change: one key. */
export const regionPlan = (a: ProviderAdapter, to: string | null): PlanEntry[] => {
  if (to !== null && !validRegion(to)) throw new Error('bad region')
  return [to === null ? { name: a.env, mode: 'unset', value: '' } : { name: a.env, mode: 'set', value: to }]
}

/**
 * The settings a provider switch writes, from the vault's login. Pure; the guest checks it again. Fields that are
 * already right in the compose file (fixed values that match) are left alone.
 */
export function providerPlan(a: ProviderAdapter, protocol: Protocol, creds: Record<string, string>, place: string | null, k: Caps['kinds']): { entries: PlanEntry[] } | { error: string } {
  const block = providerBlock(a, protocol, k)
  if (block) return { error: block }
  const entries: PlanEntry[] = []
  const one = (v: unknown) => String(v ?? '').replace(/[\r\n]/g, '').trim()
  if (k.VPN_SERVICE_PROVIDER.kind === 'var') entries.push({ name: 'VPN_SERVICE_PROVIDER', mode: 'set', value: a.id })
  if (k.VPN_TYPE?.kind === 'var') entries.push({ name: 'VPN_TYPE', mode: 'set', value: protocol })
  for (const f of credFields(a, protocol)) {
    let v = one(creds[f.key])
    if (!v && !f.optional) return { error: `The ${f.label.toLowerCase()} is not saved yet.` }
    if (!v) continue
    if (f.key === 'openvpn_user' && a.pmpSuffix && a.portForward && protocol === 'openvpn' && !/\+pmp$/.test(v)) v += '+pmp'
    entries.push({ name: f.env, mode: 'set', value: v })
  }
  const pf = k.VPN_PORT_FORWARDING
  if (pf?.kind === 'var') entries.push({ name: 'VPN_PORT_FORWARDING', mode: 'set', value: a.portForward ? 'on' : 'off' })
  for (const e of ['SERVER_REGIONS', 'SERVER_COUNTRIES', 'SERVER_CITIES']) {
    if (k[e]?.kind !== 'var') continue
    if (e === a.env && place) entries.push({ name: e, mode: 'set', value: place })
    else entries.push({ name: e, mode: 'clear', value: '' })
  }
  return { entries }
}

const WAIT_RE = /^[0-9]+$/
const ENTRY_NAME = /^[A-Z][A-Z0-9_]{2,40}$/
/** Start of every script that changes the stack: Docker, Gluetun, the compose file and its folder. */
const HEAD = String.raw`set -u
command -v docker >/dev/null 2>&1 || { echo '@@fail nodocker'; exit 0; }
gid=$(docker inspect --format '{{.Id}}' gluetun 2>/dev/null) || { echo '@@fail nogluetun'; exit 0; }
${FIND_SETTING}
[ -n "$dir" ] && [ -f "$cf" ] && [ -f "$dir/.env" ] || { echo '@@fail nocompose'; exit 0; }
`

/** Recreate Gluetun and what shares its network, then wait for the tunnel and the forwarded port. */
const RECREATE = (waitSec: number) => String.raw`deps=$(for c in $(docker ps -aq); do docker inspect --format '{{.HostConfig.NetworkMode}}|{{index .Config.Labels "com.docker.compose.service"}}' "$c" 2>/dev/null; done | grep "^container:$gid|" | cut -d'|' -f2 | grep -E '^[A-Za-z0-9_.-]+$' | tr '\n' ' ')
if docker compose version >/dev/null 2>&1; then dc='docker compose'; elif command -v docker-compose >/dev/null 2>&1; then dc=docker-compose; else echo '@@fail nocompose'; exit 0; fi
cd "$dir" || exit 0
if $dc --project-directory "$dir" -f "$cf" up -d --force-recreate gluetun $deps >/dev/null 2>&1; then echo '@@up ok'; else echo '@@up fail'; fi
end=$(( $(date +%s) + ${Math.max(10, Math.min(300, Math.round(waitSec)))} ))
h=''; p=''
while [ "$(date +%s)" -lt "$end" ]; do
  h=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' gluetun 2>/dev/null)
  if [ "$h" = healthy ] || [ "$h" = running ]; then
    r=$(docker exec gluetun wget -qO- -T 4 http://127.0.0.1:8000/v1/portforward 2>/dev/null)
    if [ -n "$r" ]; then p=$(printf '%s' "$r" | grep -oE '"port":[0-9]+' | head -n 1 | cut -d: -f2); else p=$(docker exec gluetun cat /gluetun/forwarded_port 2>/dev/null | head -c 6); fi
    case "$p" in ''|*[!0-9]*) p='';; esac
    [ -n "$p" ] && [ "$p" -ge 1024 ] && break
    p=''
  fi
  sleep 4
done
echo "@@wait \${h:-none} \${p:-0}"
`.replace(/\\\$\{/g, '${')

/**
 * Change the named keys and recreate. The plan travels as one base64 block, so nothing in a value can be read as shell.
 * Markers only; never the file, never a value.
 * @@fail <why> [NAME]  nothing was changed;  @@backup <path>  the copy made;  @@edit ok;  @@up ok|fail;  @@wait <health> <port>
 */
export function applyScript(entries: PlanEntry[], waitSec = 100): string {
  for (const e of entries) {
    if (!ENTRY_NAME.test(e.name) || !['set', 'clear', 'unset'].includes(e.mode)) throw new Error('bad entry')
    if (e.mode === 'set' && (!e.value || /[\r\n\0]/.test(e.value))) throw new Error('bad value')
  }
  if (!entries.length || entries.length > 16) throw new Error('bad plan')
  const plan = Buffer.from(entries.map(e => `${e.name}|${e.mode}|${Buffer.from(e.value, 'utf8').toString('base64')}`).join('\n'), 'utf8').toString('base64')
  return HEAD + String.raw`plan=$(printf '%s' '${plan}' | base64 -d)
todo=''
while IFS='|' read -r name mode vb; do
  [ -n "$name" ] || continue
  r=$(resolve "$name")
  case "$r" in
    var:*) k=\${r#var:}; k=\${k%%:*}; todo="$todo$k|$mode|$vb
";;
    *) echo "@@fail fixed $name"; exit 0;;
  esac
done <<PLAN
$plan
PLAN
umask 077
bak="$dir/.env.bak-vpnswitch-$(date +%Y%m%d-%H%M%S)"
cp -p "$dir/.env" "$bak" || { echo '@@fail backup'; exit 0; }
echo "@@backup $bak"
ls -1t "$dir"/.env.bak-vpnswitch-* 2>/dev/null | tail -n +6 | xargs -r rm -f --
tmp="$dir/.env.vpnswitch.tmp"
cat "$dir/.env" > "$tmp" || { rm -f "$tmp"; echo '@@fail edit'; exit 0; }
while IFS='|' read -r k mode vb; do
  [ -n "$k" ] || continue
  val=$(printf '%s' "$vb" | base64 -d)
  HPX_M="$mode" HPX_V="$val" awk -v k="$k" 'BEGIN { p = k "="; n = length(p); m = ENVIRON["HPX_M"]; v = ENVIRON["HPX_V"]
    if (m == "set") { gsub(/\047/, "\\\\\047", v); line = p "\047" v "\047" } else if (m == "clear") line = p; else line = "" }
    substr($0, 1, n) == p { if (line != "") print line; done = 1; next } { print } END { if (!done && line != "") print line }' "$tmp" > "$tmp.2" && cat "$tmp.2" > "$tmp" || { rm -f "$tmp" "$tmp.2"; echo '@@fail edit'; exit 0; }
  rm -f "$tmp.2"
done <<TODO
$todo
TODO
cat "$tmp" > "$dir/.env" && echo '@@edit ok' || { rm -f "$tmp"; echo '@@fail edit'; exit 0; }
rm -f "$tmp"
`.replace(/\\\$\{/g, '${') + RECREATE(waitSec)
}

/** Put a copy this module made back, then recreate. The path must be one of its own backups. */
export const BACKUP_PATH = /^\/[A-Za-z0-9_./-]{1,200}\/\.env\.bak-vpnswitch-\d{8}-\d{6}$/
export function restoreScript(path: string, waitSec = 100): string {
  if (!BACKUP_PATH.test(path) || path.includes('..')) throw new Error('bad backup')
  return HEAD + String.raw`[ "$dir/.env.bak-vpnswitch-${path.slice(-15)}" = '${path}' ] && [ -f '${path}' ] || { echo '@@fail nobackup'; exit 0; }
umask 077
cat '${path}' > "$dir/.env" && echo '@@edit ok' || { echo '@@fail edit'; exit 0; }
` + RECREATE(waitSec)
}

export interface ApplyOut { failed: string | null; failedName: string | null; edited: boolean; up: boolean; health: string | null; port: number | null; backup: string | null }
export function parseApply(output: string): ApplyOut {
  const o = String(output ?? '')
  const f = /^@@fail (\w+)(?: ([A-Z0-9_]+))?/m.exec(o)
  const w = /^@@wait (\S+) (\d+)/m.exec(o)
  const p = w ? Number(w[2]) : 0
  const b = /^@@backup (\S+)$/m.exec(o)?.[1] ?? null
  return {
    failed: f?.[1] ?? null, failedName: f?.[2] ?? null, edited: /^@@edit ok/m.test(o), up: /^@@up ok/m.test(o),
    health: w?.[1] && w[1] !== 'none' ? w[1] : null, port: p >= 1024 && p <= 65535 ? p : null, backup: b && BACKUP_PATH.test(b) ? b : null,
  }
}
