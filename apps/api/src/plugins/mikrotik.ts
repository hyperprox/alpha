// =============================================================================
//  Plug-in — MikroTik / RouterOS
//
//  Answers three questions without opening Winbox: how much is going in and out
//  of the internet connection right now, how many devices are on the network,
//  and which ones are actually awake.
//
//  Read-only by intent. A router is the one box where a wrong write takes the
//  whole network down — including HyperProx itself. The single POST here is
//  `monitor-traffic`, which RouterOS models as a command but which only reads.
//  The one thing that can change the router is the "LAN guard" (routes/mikrotik.ts,
//  lib/mikrotik-lan): an admin's confirmed, audited, undoable action, never run from here.
// =============================================================================

import type { Plugin, PluginContext, PluginTileData, PluginDetail, PluginMetric, PluginLink } from '../lib/plugin-host'
import type { RouterVisual } from '../lib/plugin-visual-types'
import {
  GUARD_LIST, GUARD_RULE_COMMENT, guardView, isSoftwareMac, isStrayAddress, neighbourIndex, overlaps, ownSubnets, routedSubnets,
  portIndex, portText, type GuardView,
} from '../lib/mikrotik-lan'
import { fetchJson, httpGet } from '../lib/app-updates/net'
import type { Fetchers } from '../lib/app-updates/show-only'
import { routerOsUpdate } from '../lib/app-updates/show-only'

const fetchers: Fetchers = {
  json: fetchJson,
  async text(url) {
    const r = await httpGet(url, { timeoutMs: 15_000 })
    if (r.status !== 200) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`)
    return r.body
  },
}

type Row = { label: string; value: string; tone?: 'good' | 'warn' | 'bad' }

function mbps(bitsPerSecond: number): string {
  if (!bitsPerSecond) return '0'
  const m = bitsPerSecond / 1_000_000
  return m >= 100 ? m.toFixed(0) : m.toFixed(1)
}

function bytes(n: any): string {
  const v = Number(n ?? 0)
  if (!v) return '0'
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const i = Math.min(Math.floor(Math.log(v) / Math.log(1024)), u.length - 1)
  return `${(v / Math.pow(1024, i)).toFixed(1)} ${u[i]}`
}

function humaniseUptime(raw: string): string {
  const parts = raw.match(/\d+[a-z]+/g) ?? []
  return parts.slice(0, 2).join(' ') || raw
}

/**
 * The router's own WAN and LAN interface lists.
 *
 * RouterOS keeps these as first-class objects (`/interface/list/member`), and
 * every firewall rule on a well-built router already refers to them. They are a
 * far better source than inference: the admin has already stated which links
 * face the internet and which face the network, so read that rather than guess
 * from a routing table or from which interface happens to be a bridge.
 */
export async function interfaceLists(ctx: PluginContext): Promise<{ wan: string[]; lan: string[] }> {
  try {
    const members: any[] = await ctx.get('/rest/interface/list/member')
    const pick = (name: string) => members
      .filter(m => String(m.list).toLowerCase() === name && m.disabled !== 'true')
      .map(m => String(m.interface))
    return { wan: pick('wan'), lan: pick('lan') }
  } catch { return { wan: [], lan: [] } }
}

/**
 * EVERY interface facing the internet, not just one.
 *
 * A single-WAN assumption is wrong on any router doing policy-based routing:
 * the main table's default route names one uplink, while a mangle rule sends a
 * whole subnet out another. Measuring only the default-route interface then
 * reports near-zero while a second uplink is saturated — the reading is of a
 * real link, just not the one carrying the traffic.
 *
 * Order of preference: an explicit setting, then the router's own WAN list,
 * then the default route as a last resort. The setting accepts a comma-separated
 * list so a hand-configured router without interface lists can still name both.
 */
export async function findWans(ctx: PluginContext, override?: string): Promise<string[]> {
  if (override) return override.split(',').map(s => s.trim()).filter(Boolean)
  const { wan } = await interfaceLists(ctx)
  if (wan.length) return wan
  try {
    const routes: any[] = await ctx.get('/rest/ip/route')
    const defs = routes.filter(r => r['dst-address'] === '0.0.0.0/0' && r.active === 'true')
    const names = defs
      .map(r => r['immediate-gw']?.split('%')[1] ?? r['gateway-status']?.split(' ')[2])
      .filter(Boolean) as string[]
    return [...new Set(names)]
  } catch { return [] }
}

interface Rates {
  down: number; up: number; ok: boolean
  perInterface: Array<{ iface: string; rx: number; tx: number }>
}

/** Sum rx/tx across a set of interfaces in ONE monitor-traffic call, keeping
 *  the per-interface split as well as the total — both are wanted, and asking
 *  twice would double the load on the device for data already in hand. */
async function rates(ctx: PluginContext, names: string[]): Promise<Rates> {
  if (!names.length) return { down: 0, up: 0, ok: false, perInterface: [] }
  try {
    const res = await ctx.post('/rest/interface/monitor-traffic',
      { interface: names.join(','), once: '' }, { timeoutMs: 15_000 })
    const rows = Array.isArray(res) ? res : [res]
    const perInterface = names.map(iface => {
      const r = rows.find((x: any) => x?.name === iface)
      return { iface,
               rx: Number(r?.['rx-bits-per-second'] ?? 0),
               tx: Number(r?.['tx-bits-per-second'] ?? 0) }
    })
    return {
      down: perInterface.reduce((n, r) => n + r.rx, 0),
      up:   perInterface.reduce((n, r) => n + r.tx, 0),
      ok: true, perInterface,
    }
  } catch { return { down: 0, up: 0, ok: false, perInterface: [] } }
}

/**
 * ARP entries that represent a device on the network.
 *
 * Two kinds of row are NOT that, and counting them inflates "devices" by a
 * number the reader cannot account for:
 *
 *   - Entries learned on a WAN interface. The upstream gateway answers ARP like
 *     anything else, so each uplink contributes at least one row — the ISP's
 *     router, reported as one of yours.
 *   - Link-local 169.254.0.0/16 addresses. A host that failed DHCP self-assigns
 *     one; it is the same device as its real lease, or no reachable device at
 *     all.
 */
function isLanNeighbour(a: any, lan: string[]): boolean {
  if (a.complete !== 'true' || a.invalid === 'true') return false
  if (String(a.address ?? '').startsWith('169.254.')) return false
  if (lan.length && a.interface && !lan.includes(String(a.interface))) return false
  return true
}

/**
 * The link local traffic actually crosses.
 *
 * Prefers a bridge, because on a typical router that is every LAN port at once.
 * Falls back to the busiest running interface that is not the WAN and not
 * loopback — on a router whose LAN is a single trunk to a switch, that trunk is
 * the honest answer and no bridge would have found it.
 */
export async function findLan(ctx: PluginContext, wan: string[] | string | null, opts: { guard?: boolean } = {}): Promise<string | null> {
  try {
    const wans = Array.isArray(wan) ? wan : wan ? [wan] : []
    const ifaces: any[] = await ctx.get('/rest/interface')
    // For the guard, only a bridge, VLAN or Ethernet port is a LAN a person would mean. Anything else (a tunnel, a
    // PPP link, a virtual interface) is used only when the plug-in's "lan" setting names it.
    const kinds = opts.guard ? ['bridge', 'vlan', 'ether'] : null
    const usable = ifaces.filter(i =>
      i.running === 'true' && !wans.includes(i.name) && i.type !== 'loopback' && i.disabled !== 'true' && (!kinds || kinds.includes(String(i.type))))
    const bridge = usable.find(i => i.type === 'bridge')
    if (bridge) return bridge.name
    const busiest = usable
      .map(i => ({ name: i.name, bytes: Number(i['rx-byte'] ?? 0) + Number(i['tx-byte'] ?? 0) }))
      .sort((a, b) => b.bytes - a.bytes)[0]
    return busiest?.name ?? null
  } catch { return null }
}

interface DeviceTraffic {
  ip: string; name: string; down: number; up: number; bytes: number; conns: number
}

/**
 * Per-device bandwidth, without changing anything on the router.
 *
 * RouterOS only tracks bandwidth per device if you configure it to — simple
 * queues or Kid Control — and neither is set up on a typical router. Connection
 * tracking is always on, and every entry carries a live rate and a byte count,
 * so summing per source address gives real per-device throughput with no
 * queues, no shaping and nothing to undo.
 *
 * The caveat worth knowing: fast-tracked connections bypass most accounting, so
 * a heavily fast-tracked router under-reports. The figures are honest for
 * ranking who is using the link, not for billing.
 */
/** RFC1918 only: connection tracking also carries inbound connections, whose
 *  source is somewhere on the internet and is not a device on your network. */
function isLocal(ip: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false
  const [a, b] = ip.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

interface SubnetTraffic {
  net: string; down: number; up: number; bytes: number; conns: number
  devices: number; uplink: string
}

/**
 * Which uplink each subnet's traffic actually leaves by.
 *
 * Policy-based routing on RouterOS is a three-hop join and no single endpoint
 * states the answer: a mangle rule marks connections from a source subnet, a
 * second rule turns that connection mark into a routing mark, and a route in
 * that routing table names the gateway and its interface. Walk all three and a
 * subnet can be labelled with the link it really uses — which is the whole
 * point, because the main table's default route is the wrong answer for every
 * subnet that has a mark of its own.
 *
 * Returns an empty map on a single-WAN router, where the question is moot.
 */
async function subnetUplinks(ctx: PluginContext): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    const [mangle, routes]: [any[], any[]] = await Promise.all([
      ctx.get('/rest/ip/firewall/mangle'),
      ctx.get('/rest/ip/route'),
    ])
    // connection mark -> routing mark
    const routingMark = new Map<string, string>()
    for (const m of mangle) {
      if (m.disabled === 'true' || m.action !== 'mark-routing') continue
      const cm = m['connection-mark'], rm = m['new-routing-mark']
      if (cm && rm) routingMark.set(cm, rm)
    }
    // routing mark -> interface, via that table's default route
    const ifaceFor = new Map<string, string>()
    for (const r of routes) {
      if (r['dst-address'] !== '0.0.0.0/0') continue
      const table = r['routing-table']
      const iface = r['immediate-gw']?.split('%')[1] ?? r['gateway-status']?.split(' ')[2]
      if (table && iface && !ifaceFor.has(table)) ifaceFor.set(table, iface)
    }
    // source subnet -> connection mark -> ... -> interface
    for (const m of mangle) {
      if (m.disabled === 'true' || m.action !== 'mark-connection') continue
      const src = m['src-address'], cm = m['new-connection-mark']
      if (!src || !cm) continue
      const iface = ifaceFor.get(routingMark.get(cm) ?? '')
      if (iface) out.set(src, iface)
    }
  } catch { /* a router with no mangle rules simply has nothing to say here */ }
  return out
}

/** /24 of a dotted-quad, or null. Coarse on purpose: it is a grouping key for
 *  a human reading a page, not a routing decision. */
function subnetOf(ip: string): string | null {
  const p = String(ip).split('.')
  if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x))) return null
  return `${p[0]}.${p[1]}.${p[2]}.0/24`
}

/**
 * Roll per-device traffic up to per-subnet.
 *
 * Connection tracking under-reports fast-tracked flows in principle, so this
 * was checked against the interface counters on a live router with fasttrack
 * enabled rather than assumed. It tracks well: against a 184 Mbps uplink this
 * read 161 Mbps, and the downloading client's own UI said 162.
 *
 * It is a SAMPLE, though, not a counter. Both figures are instantaneous rates
 * read a moment apart, so on a bursty link this lands either side of the
 * interface reading — a later sample of the same download showed 254 Mbps here
 * against 212 on the interface. Right for "which subnet is busy" and for a
 * graph; not a billing figure, and not something to alert on with a tight
 * threshold.
 */
function bySubnet(traffic: DeviceTraffic[], uplinks: Map<string, string>,
                  deviceCounts: Map<string, number>): SubnetTraffic[] {
  const by = new Map<string, SubnetTraffic>()
  for (const t of traffic) {
    const net = subnetOf(t.ip)
    if (!net) continue
    const row = by.get(net) ?? { net, down: 0, up: 0, bytes: 0, conns: 0, devices: 0, uplink: '—' }
    row.down += t.down; row.up += t.up; row.bytes += t.bytes; row.conns += t.conns
    by.set(net, row)
  }
  // A subnet with devices but no live connections still belongs on the page.
  for (const [net, n] of deviceCounts) {
    if (!by.has(net)) by.set(net, { net, down: 0, up: 0, bytes: 0, conns: 0, devices: n, uplink: '—' })
  }
  for (const row of by.values()) {
    row.devices = deviceCounts.get(row.net) ?? 0
    row.uplink = uplinks.get(row.net) ?? '—'
  }
  return [...by.values()].sort((a, b) => (b.down + b.up) - (a.down + a.up))
}

async function perDevice(ctx: PluginContext, names: Map<string, string>, alsoCount: Set<string> = new Set()): Promise<DeviceTraffic[]> {
  let conns: any[]
  try {
    conns = await ctx.get('/rest/ip/firewall/connection', { timeoutMs: 25_000 })
  } catch {
    return []
  }
  if (!Array.isArray(conns)) return []

  const by = new Map<string, DeviceTraffic>()
  for (const c of conns) {
    const src = String(c['src-address'] ?? '').split(':')[0]
    // Addresses outside the router's own networks are counted too, so a stray one can say whether it is talking.
    if (!isLocal(src) && !alsoCount.has(src)) continue

    const row = by.get(src) ?? { ip: src, name: names.get(src) ?? '—', down: 0, up: 0, bytes: 0, conns: 0 }
    // orig- is what the device sent, repl- is what came back to it.
    row.up    += Number(c['orig-rate'] ?? 0)
    row.down  += Number(c['repl-rate'] ?? 0)
    row.bytes += Number(c['orig-bytes'] ?? 0) + Number(c['repl-bytes'] ?? 0)
    row.conns += 1
    by.set(src, row)
  }
  return [...by.values()].sort((a, b) => (b.down + b.up) - (a.down + a.up))
}

const numOr = (v: unknown, fallback: number | null = 0): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : fallback
}

/** A log line's weight, from its RouterOS topics. */
export function logLevel(topics: unknown): 'error' | 'warning' | 'info' {
  const t = String(topics ?? '').toLowerCase()
  return /\b(error|critical)\b/.test(t) ? 'error' : /\bwarning\b/.test(t) ? 'warning' : 'info'
}

/**
 * The router page's numbers, from what detail() already read. `guestNames` is HyperProx's own map of cluster
 * guest addresses to guest names (lib/guest-names.ts); a name the router holds (a lease or an ARP comment) wins
 * over it. Pure, so it is tested without a router.
 */
export function buildRouterVisual(input: {
  resource: any; identity: any; board: any; health: any[]
  wanRates: Array<{ iface: string; rx: number; tx: number }>
  subnets: Array<{ net: string; uplink: string; devices: number; down: number; up: number; own?: boolean }>
  traffic: Array<{ ip: string; name: string; down: number; up: number; bytes: number }>
  nat: any[]; log: any[]
  routerNames: Map<string, string>
  guestNames: Map<string, string>
  lan?: RouterVisual['lan']
}): RouterVisual {
  const { resource, identity, board, health } = input
  const sensor = (...names: string[]) => names.map(n => health.find(h => h?.name === n)?.value).find(v => v !== undefined)
  const memTotal = numOr(resource['total-memory']) as number
  const memFree = numOr(resource['free-memory']) as number
  const nameFor = (ip: string, routerName?: string | null): { name: string | null; source: 'router' | 'cluster' | 'none' } => {
    if (routerName && routerName !== '—') return { name: routerName, source: 'router' }
    const g = input.guestNames.get(ip)
    return g ? { name: g, source: 'cluster' } : { name: null, source: 'none' }
  }
  const forwards = input.nat
    .filter(n => n?.action === 'dst-nat')
    .map(n => {
      const to = String(n['to-addresses'] ?? '')
      const toPort = n['to-ports'] ? `:${n['to-ports']}` : ''
      return {
        name: String(n.comment || `${n.protocol ?? 'any'} ${n['dst-port'] ?? ''}`.trim()).slice(0, 80),
        proto: String(n.protocol ?? 'any').slice(0, 10),
        port: String(n['dst-port'] ?? 'any').slice(0, 40),
        to: to ? `${to}${toPort}` : '—',
        toName: to ? (input.guestNames.get(to) ?? input.routerNames.get(to) ?? null) : null,
        active: n.disabled !== 'true',
        bytes: numOr(n.bytes) as number,
      }
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.bytes - a.bytes)
  const fwNow = String(board?.['current-firmware'] ?? '')
  const fwNext = String(board?.['upgrade-firmware'] ?? '')
  return {
    kind: 'mikrotik',
    ...(fwNow && fwNext && fwNow !== fwNext ? { firmware: { current: fwNow.slice(0, 20), available: fwNext.slice(0, 20) } } : {}),
    router: {
      name: String(identity?.name ?? board?.model ?? 'RouterOS').slice(0, 60),
      model: String(board?.model ?? resource['board-name'] ?? '').slice(0, 60),
      version: String(resource.version ?? '').replace(/\s*\(stable\)/, '').slice(0, 40),
      uptime: humaniseUptime(String(resource.uptime ?? '')),
    },
    wans: input.wanRates.map(w => ({ name: w.iface, downBps: w.rx, upBps: w.tx })),
    total: { downBps: input.wanRates.reduce((t, w) => t + w.rx, 0), upBps: input.wanRates.reduce((t, w) => t + w.tx, 0) },
    health: {
      cpuPct: numOr(resource['cpu-load']) as number,
      cpuCores: numOr(resource['cpu-count'], null),
      memPct: memTotal ? Math.round(((memTotal - memFree) / memTotal) * 100) : 0,
      tempC: numOr(sensor('cpu-temperature', 'temperature', 'board-temperature1'), null) || null,
      voltage: numOr(sensor('jack-voltage', 'poe-in-voltage', 'voltage', 'psu1-voltage'), null) || null,
    },
    subnets: input.subnets.map(sn => ({
      net: sn.net, uplink: sn.uplink && sn.uplink !== '—' ? sn.uplink : null, devices: sn.devices, downBps: sn.down, upBps: sn.up,
      ...(sn.own === undefined ? {} : { own: sn.own }),
    })),
    talkers: input.traffic
      .filter(t => t.down + t.up > 0)
      .slice(0, 10)
      .map(t => ({ ip: t.ip, downBps: t.down, upBps: t.up, ...nameFor(t.ip, t.name) })),
    ...(input.lan ? { lan: input.lan } : {}),
    forwards: forwards.slice(0, 24),
    forwardsActive: forwards.filter(f => f.active).length,
    log: [...input.log].reverse().slice(0, 30).map(l => ({
      time: String(l.time ?? '').slice(0, 40), message: String(l.message ?? '').trim().slice(0, 300), level: logLevel(l.topics),
      topic: String(l.topics ?? '').slice(0, 60),
    })),
  }
}

/** The guard as the page needs it: no router ids, just what to show and what to send back. */
export function guardForPage(g: GuardView): NonNullable<RouterVisual['lan']>['guard'] {
  return {
    state: g.state, canWrite: g.canWrite, interface: g.plan?.interface ?? null, subnets: g.plan?.subnets ?? [],
    routed: g.plan?.routed ?? [], missing: g.missing, listName: GUARD_LIST, ruleComment: GUARD_RULE_COMMENT,
    ...(g.unavailable ? { unavailable: g.unavailable } : {}),
    ...(g.ruleProblem ? { ruleProblem: g.ruleProblem } : {}),
  }
}

export const mikrotikPlugin: Plugin = {
  async updateInfo(ctx: PluginContext) {
    const [resource, identity] = await Promise.all([ctx.get('/rest/system/resource'), ctx.get('/rest/system/identity').catch(() => ({} as any))])
    const r = Array.isArray(resource) ? resource[0] : resource
    const i = Array.isArray(identity) ? identity[0] : identity
    return [await routerOsUpdate(String(r?.version ?? ''), String(i?.name ?? 'the router').slice(0, 60), fetchers)]
  },
  manifest: {
    id:   'mikrotik',
    name: 'MikroTik',
    // Throughput is the point of this page and it changes by the second, so it
    // polls. Ten seconds rather than one: a detail call reads a dozen endpoints
    // including the whole connection table, and a router is the one box where
    // the monitoring must not become the load.
    refreshSeconds: 10,
    about: "Shows your MikroTik router's internet throughput and how many devices are on the network. Changes go through a previewed plan with a safety undo, so a bad change puts itself back.",
    description: 'Internet throughput, how many devices are on the network, and which are awake.',
    kind: 'device',
    icon: '🛜',
    baseUrlSetting: 'url',
    insecureTLS: true,
    auth: { kind: 'basic', userSetting: 'username', passSetting: 'password' },
    settings: [
      { key: 'url',      label: 'Router address', type: 'url',    required: true,
        hint: 'https://192.168.1.1 — enable the REST service under IP → Services → www-ssl.' },
      { key: 'username', label: 'Username',       type: 'text',   required: true,
        hint: 'A read-only user is enough to look. To make changes (fixed addresses, port forwards, blocks) the user needs a group with the write policy.' },
      { key: 'password', label: 'Password',       type: 'secret', required: true },
      { key: 'wan',      label: 'WAN interface(s)', type: 'text', required: false,
        hint: 'Leave blank to detect it from the default route — set it only if that guesses wrong.' },
      { key: 'lan',      label: 'LAN interface',  type: 'text',   required: false,
        hint: 'The link carrying local traffic — a bridge, or the trunk to your switch. Blank picks the busiest.' },
      { key: 'wan_down_mbps', label: 'Plan download (Mbps)', type: 'text', required: false,
        hint: 'What you pay for, not what the port negotiated. Blank makes the meter scale to what it has seen.' },
      { key: 'wan_up_mbps',   label: 'Plan upload (Mbps)',   type: 'text', required: false },
      { key: 'lan_mbps',      label: 'LAN link speed (Mbps)', type: 'text', required: false,
        hint: 'e.g. 1000 for gigabit, 10000 for a 10G trunk.' },
    ],
    // RouterOS answers SSH with its own CLI, not a POSIX shell — no tmux, and
    // nothing that would understand a probe for one.
    consoleAccess: {
      defaultPort: 22,
      label: 'Router console',
      tmux:  false,
      hint:  'RouterOS CLI over SSH. Needs a user with the ssh policy — the read-only account this plug-in uses may not have it.',
    },
  },

  async load(ctx: PluginContext): Promise<PluginTileData> {
    const settingsWan = (this as any)._wan as string | undefined
    const [resource, arp, leases, wans, lists, board] = await Promise.all([
      ctx.get('/rest/system/resource'),
      ctx.get('/rest/ip/arp').catch(() => [] as any[]),
      ctx.get('/rest/ip/dhcp-server/lease').catch(() => [] as any[]),
      findWans(ctx, settingsWan),
      interfaceLists(ctx),
      ctx.get('/rest/system/routerboard').catch(() => null),
    ])
    const fwNow = String(board?.['current-firmware'] ?? '')
    const fwNext = String(board?.['upgrade-firmware'] ?? '')
    const fwStale = Boolean(fwNow && fwNext && fwNow !== fwNext)

    // --- who is on the network ----------------------------------------------
    // ARP is the honest answer to "awake right now": a lease persists for hours
    // after a device sleeps, so counting leases would overstate it every time.
    const arpList: any[] = Array.isArray(arp) ? arp : []
    const liveAll = arpList.filter(a => isLanNeighbour(a, lists.lan))
    const leaseList: any[] = Array.isArray(leases) ? leases : []
    const bound = leaseList.filter(l => l.status === 'bound')

    // Name what we can: a lease knows the hostname, ARP knows who is awake.
    const nameByIp = new Map<string, string>()
    for (const l of leaseList) {
      const n = l['host-name'] || l.comment
      if (l.address && n) nameByIp.set(l.address, n)
    }

    // --- internet throughput -------------------------------------------------
    // Summed across every uplink: with policy-based routing the busiest link is
    // often not the one holding the default route.
    const { down, up, ok: haveTraffic } = await rates(ctx, wans)

    const cpu = Number(resource['cpu-load'] ?? 0)

    const rows: Row[] = []
    if (haveTraffic) {
      rows.push({ label: 'Internet', value: `↓ ${mbps(down)} · ↑ ${mbps(up)} Mbps`, tone: 'good' })
    } else if (wans.length) {
      rows.push({ label: 'Internet', value: `${wans.join(', ')} — no live reading`, tone: 'warn' })
    }

    // These are two different sets, not a subset — ARP is who answered recently,
    // a lease is who was ever given an address. Comparing them as "N of M" read
    // as nonsense the moment ARP exceeded the lease count.
    rows.push({ label: 'Devices seen', value: `${liveAll.length} active · ${bound.length} leases` })

    // Per-subnet on the tile too: on a segmented network "220 Mbps" is far less
    // useful than which segment is pulling it.
    const perNet = new Map<string, number>()
    for (const a of liveAll) {
      const n = subnetOf(String(a.address ?? ''))
      if (n) perNet.set(n, (perNet.get(n) ?? 0) + 1)
    }
    if (perNet.size > 1) {
      rows.push({ label: 'Subnets',
        value: [...perNet.entries()].sort((x, y) => y[1] - x[1])
          .map(([n, c]) => `${n} ${c}`).join(' · ') })
    }

    // Who is actually using the link right now is more useful than how many
    // devices exist, so it goes above the device names.
    const traffic = await perDevice(ctx, nameByIp)
    const busiest = traffic.find(t => t.down + t.up > 0)
    if (busiest) {
      rows.push({
        label: 'Busiest',
        value: `${busiest.name !== '—' ? busiest.name : busiest.ip} · ${mbps(busiest.down)}↓ ${mbps(busiest.up)}↑ Mbps`,
      })
    }

    rows.push({ label: 'Router', value: `${resource['board-name'] ?? 'RouterOS'} · ${resource.version ?? ''}`.trim() })
    rows.push({ label: 'Load', value: `CPU ${cpu}% · up ${humaniseUptime(String(resource.uptime ?? ''))}`,
                tone: cpu > 80 ? 'bad' : cpu > 50 ? 'warn' : 'good' })
    // The router's boot firmware drifts behind RouterOS unseen; the page says how to bring it up to date.
    if (fwStale) rows.push({ label: 'Firmware', value: `${fwNow} → ${fwNext} (not upgraded yet)`, tone: 'warn' })

    return {
      headline: haveTraffic
        ? `↓ ${mbps(down)} ↑ ${mbps(up)} Mbps · ${liveAll.length} devices`
        : `${liveAll.length} devices on the network`,
      tone: cpu > 80 ? 'bad' : fwStale ? 'warn' : 'good',
      rows,
    }
  },

  /**
   * WAN and LAN throughput in one round trip.
   *
   * monitor-traffic takes a comma-separated interface list and answers for all
   * of them at once, which matters when this is polled every few seconds: one
   * request for both links rather than one per link per poll.
   *
   * `fp-` prefixed counters are the fast-path totals and are a subset of the
   * plain ones, so only rx/tx-bits-per-second are read here — adding them would
   * double-count.
   */
  async bandwidth(ctx: PluginContext): Promise<PluginLink[]> {
    const wans = await findWans(ctx, ctx.option('wan'))
    const lan = ctx.option('lan') || await findLan(ctx, wans)

    const wanted = [...wans, lan].filter(Boolean) as string[]
    if (!wanted.length) return []

    let readings: any[] = []
    try {
      const res = await ctx.post('/rest/interface/monitor-traffic',
        { interface: wanted.join(','), once: '' }, { timeoutMs: 15_000 })
      readings = Array.isArray(res) ? res : [res]
    } catch {
      return []
    }

    const capBps = (raw?: string) => {
      const n = Number(raw)
      return Number.isFinite(n) && n > 0 ? n * 1_000_000 : undefined
    }
    const read = (name: string) => readings.find(r => r?.name === name)

    const links: PluginLink[] = []

    // One link per uplink rather than one summed meter: on a policy-routed
    // router the split between them is the useful part — it says which group of
    // clients is busy, which a single total hides.
    wans.forEach((name, i) => {
      const r = read(name)
      links.push({
        id: i === 0 ? 'wan' : `wan${i + 1}`, label: name, kind: 'wan',
        downBps: Number(r?.['rx-bits-per-second'] ?? 0),
        upBps:   Number(r?.['tx-bits-per-second'] ?? 0),
        // A per-uplink plan figure would need a setting per uplink; until there
        // is one, only the first carries the configured capacity.
        downCapacityBps: i === 0 ? capBps(ctx.option('wan_down_mbps')) : undefined,
        upCapacityBps:   i === 0 ? capBps(ctx.option('wan_up_mbps'))   : undefined,
      })
    })

    if (lan) {
      const r = read(lan)
      // Direction is stated from the router's side, so a download arriving from
      // the internet leaves the router towards the LAN — the router's tx. Naming
      // that "down" is what makes the two meters agree with each other.
      const cap = capBps(ctx.option('lan_mbps'))
      links.push({
        id: 'lan', label: lan, kind: 'lan',
        downBps: Number(r?.['tx-bits-per-second'] ?? 0),
        upBps:   Number(r?.['rx-bits-per-second'] ?? 0),
        downCapacityBps: cap, upCapacityBps: cap,
      })
    }

    return links
  },

  /**
   * Everything the router knows, in one page.
   *
   * The tile answers "is anything happening". This answers "show me the
   * router" — which on a border device means more than throughput: what it is,
   * what it is forwarding, who it can see, what it has been logging, and
   * whether anything is quietly out of date.
   *
   * Every call is individually caught. A router with no WireGuard, no DHCP
   * server or a permission-limited user should lose that one table, not the
   * whole page.
   */
  async detail(ctx: PluginContext): Promise<PluginDetail> {
    const opt = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
    const list = (p: string) => opt(ctx.get(p), [] as any[]).then(v => Array.isArray(v) ? v : [])
    const one  = (p: string) => opt(ctx.get(p), {} as any).then(v => Array.isArray(v) ? (v[0] ?? {}) : (v ?? {}))

    const [
      resource, identity, board, health, arp, leases, ifaces,
      addresses, nat, filter, wgPeers, neighbors, services, users, dns, log, wan,
      bridgeHosts, wifiNew, wifiOld, addressList, groups,
    ] = await Promise.all([
      one('/rest/system/resource'),
      one('/rest/system/identity'),
      one('/rest/system/routerboard'),
      list('/rest/system/health'),
      list('/rest/ip/arp'),
      list('/rest/ip/dhcp-server/lease'),
      list('/rest/interface'),
      list('/rest/ip/address'),
      list('/rest/ip/firewall/nat'),
      list('/rest/ip/firewall/filter'),
      list('/rest/interface/wireguard/peers'),
      list('/rest/ip/neighbor'),
      list('/rest/ip/service'),
      list('/rest/user'),
      one('/rest/ip/dns'),
      list('/rest/log'),
      findWans(ctx, ctx.option('wan')),
      // Where each device sits. Routers without a bridge, or without Wi-Fi, answer with an error: that column is then
      // simply empty.
      list('/rest/interface/bridge/host'),
      list('/rest/interface/wifi/registration-table'),
      list('/rest/interface/wireless/registration-table'),
      list('/rest/ip/firewall/address-list'),
      list('/rest/user/group'),
    ])
    const lists = await interfaceLists(ctx)
    const ports = portIndex(bridgeHosts, [...wifiOld, ...wifiNew])
    const neighbourBy = neighbourIndex(neighbors)
    const routes = await list('/rest/ip/route')
    // Networks behind a LAN next hop belong to the router's side too: a device there is not a stray.
    const own = [...ownSubnets(addresses, wan), ...routedSubnets(routes, addresses, wan).map(r => r.subnet)]
    // Addresses that are not on any of the router's networks, so connection counting also looks at them.
    const strayIps = new Set<string>(arp
      .filter(a => isLanNeighbour(a, lists.lan) && !wan.includes(String(a.interface ?? '')) && isStrayAddress(String(a.address ?? ''), own))
      .map(a => String(a.address)))

    const namesByIp = new Map<string, string>()
    for (const l of leases) {
      const n = l['host-name'] || l.comment
      if (l.address && n) namesByIp.set(l.address, n)
    }
    // A statically addressed host has no DHCP lease and would otherwise be
    // nameless — an ARP comment is the only other label the router holds.
    for (const a of arp) {
      if (a.address && a.comment && !namesByIp.has(a.address)) namesByIp.set(a.address, a.comment)
    }
    const traffic = await opt(perDevice(ctx, namesByIp, strayIps), [] as DeviceTraffic[])

    const { down, up, perInterface: perWanRates } = await rates(ctx, wan)

    // A device is worth listing once, with everything known about it: the lease
    // knows its name, ARP knows whether it answered just now.
    const byMac = new Map<string, any>()
    for (const l of leases) {
      if (!l['mac-address']) continue
      byMac.set(l['mac-address'].toUpperCase(), {
        name:     l['host-name'] || l.comment || '—',
        address:  l.address ?? '—',
        mac:      l['mac-address'],
        kind:     l.dynamic === 'true' ? 'dynamic' : 'static',
        lastSeen: l['last-seen'] ?? '—',
        awake:    'no',
      })
    }
    for (const a of arp) {
      if (!isLanNeighbour(a, lists.lan) || !a['mac-address']) continue
      const key = a['mac-address'].toUpperCase()
      const existing = byMac.get(key)
      if (existing) {
        existing.awake = 'yes'
        existing.iface = a.interface ?? '—'
        existing.arp = a
      } else {
        byMac.set(key, {
          name: '—', address: a.address ?? '—', mac: a['mac-address'],
          kind: 'no lease', lastSeen: '—', awake: 'yes', iface: a.interface ?? '—', arp: a,
        })
      }
    }
    const devices = [...byMac.values()].sort((x, y) =>
      (y.awake === 'yes' ? 1 : 0) - (x.awake === 'yes' ? 1 : 0) || String(x.name).localeCompare(String(y.name)))

    // Port, neighbour and stray flags, from what the router already told us. Nothing here asks it for more.
    const connsByIp = new Map(traffic.map(t => [t.ip, t.conns]))
    for (const d of devices) {
      const k = String(d.mac).toUpperCase()
      const where = ports.get(k)
      d.port = portText(where)
      d.wifi = where?.wireless === true
      d.neighbour = neighbourBy.get(k) ?? ''
      d.stray = isStrayAddress(String(d.address ?? ''), own)
      if (d.stray) {
        d.softwareMade = isSoftwareMac(String(d.mac))
        d.connections = connsByIp.get(String(d.address)) ?? 0
        // ARP rows carry no times. The honest sources are the DHCP lease's last-seen and the bridge host table's age.
        d.lastSeenText = d.lastSeen !== '—' ? `${d.lastSeen} ago by DHCP` : where?.age ? `${where.age} ago on its port` : null
      }
    }

    const deviceCounts = new Map<string, number>()
    for (const d of devices) {
      const net = subnetOf(String(d.address ?? ''))
      if (net) deviceCounts.set(net, (deviceCounts.get(net) ?? 0) + 1)
    }
    const subnetCounts = [...deviceCounts.entries()].sort((a, b) => b[1] - a[1])
    const uplinks = await opt(subnetUplinks(ctx), new Map<string, string>())
    const subnets = bySubnet(traffic, uplinks, deviceCounts)

    const anyNeighbour = devices.some(d => d.neighbour)
    const isOwnNet = (net: string) => own.length === 0 || own.some(o => overlaps(o, net))
    const strayText = 'Address outside your networks'
    const deviceColumns = (hasStray: boolean) => [
      { key: 'awake',   label: 'Awake' },
      { key: 'name',    label: 'Name' },
      { key: 'address', label: 'Address' },
      { key: 'mac',     label: 'MAC' },
      { key: 'port',    label: 'Port' },
      { key: 'iface',   label: 'Interface' },
      { key: 'kind',    label: 'Lease' },
      ...(anyNeighbour ? [{ key: 'neighbour', label: 'Seen as' }] : []),
      ...(hasStray ? [{ key: 'warning', label: 'Warning' }, { key: 'detail', label: 'Detail' }] : []),
    ]
    const deviceRow = (d: any) => {
      const { arp: _a, wifi: _w, stray, softwareMade, connections, lastSeenText, ...row } = d
      return {
        ...row, iface: d.iface ?? '—', neighbour: d.neighbour || '—',
        warning: stray ? strayText : '—',
        detail: stray ? [
          softwareMade ? 'Software-made address' : 'Address burned into the hardware',
          connections ? `${connections} live connection${connections === 1 ? '' : 's'}` : 'No live connections',
          lastSeenText ? `last seen ${lastSeenText}` : null,
        ].filter(Boolean).join(' · ') : '—',
      }
    }
    const deviceGroups = new Map<string, any[]>()
    for (const d of devices) {
      const net = subnetOf(String(d.address ?? '')) ?? 'other'
      if (!deviceGroups.has(net)) deviceGroups.set(net, [])
      deviceGroups.get(net)!.push(d)
    }
    const deviceTables = deviceGroups.size <= 1 && [...deviceGroups.keys()].every(n => n === 'other' || isOwnNet(n))
      ? [{
          title: 'Devices',
          empty: 'No devices found — the router returned neither ARP entries nor DHCP leases.',
          columns: deviceColumns(devices.some(d => d.stray)),
          rows: devices.map(deviceRow),
        }]
      : [...deviceGroups.entries()]
          .sort((a, b) => b[1].length - a[1].length)
          .map(([net, list]) => {
            const up = uplinks.get(net)
            const notYours = net !== 'other' && !isOwnNet(net)
            return {
              title: notYours ? `Devices · Not one of your networks (${net})` : `Devices · ${net}${up ? ` → ${up}` : ''}`,
              empty: 'No devices on this subnet.',
              columns: deviceColumns(list.some(d => d.stray)),
              rows: list.map(deviceRow),
            }
          })

    // Addresses belong beside the interface they are on, not in a table of
    // their own that the reader has to cross-reference.
    const addrByIface = new Map<string, string[]>()
    for (const a of addresses) {
      const key = a['actual-interface'] || a.interface
      if (!key) continue
      if (!addrByIface.has(key)) addrByIface.set(key, [])
      addrByIface.get(key)!.push(a.address + (a.disabled === 'true' ? ' (disabled)' : ''))
    }

    const sensor = (name: string) => health.find(h => h.name === name)
    const temp   = Number(sensor('cpu-temperature')?.value ?? 0)
    const volts  = sensor('jack-voltage')?.value ?? sensor('poe-in-voltage')?.value
    const poeW   = Number(sensor('poe-out-consumption')?.value ?? 0)

    const memFree  = Number(resource['free-memory'] ?? 0)
    const memTotal = Number(resource['total-memory'] ?? 0)
    const memUsed  = memTotal - memFree
    const memPct   = memTotal ? Math.round((memUsed / memTotal) * 100) : 0
    const cpuLoad  = Number(resource['cpu-load'] ?? 0)

    // The RouterBOARD firmware and RouterOS are versioned separately and drift
    // apart silently — a router can run a current RouterOS on two-year-old
    // bootloader firmware and nothing on the dashboard would ever say so.
    const fwNow  = String(board['current-firmware'] ?? '')
    const fwNext = String(board['upgrade-firmware'] ?? '')
    const fwStale = Boolean(fwNow && fwNext && fwNow !== fwNext)

    const stats: PluginDetail['stats'] = [
      { label: 'Router',   value: String(identity.name ?? board.model ?? 'RouterOS') },
      { label: 'Model',    value: String(board.model ?? resource['board-name'] ?? '—') },
      { label: 'RouterOS', value: String(resource.version ?? '—').replace(/\s*\(stable\)/, '') },
      { label: 'Firmware', value: fwStale ? `${fwNow} → ${fwNext}` : (fwNow || '—'),
        tone: fwStale ? 'warn' : 'good' },
      { label: 'Uptime',   value: humaniseUptime(String(resource.uptime ?? '')) },
      // Summed across uplinks, with the split underneath — on a policy-routed
      // router the total alone hides the thing worth seeing, which is that one
      // link is carrying all of it.
      { label: 'Download', value: `${mbps(down)} Mbps`,
        hint: perWanRates.length > 1
          ? perWanRates.map(w => `${w.iface} ${mbps(w.rx)}`).join(' · ') : undefined },
      { label: 'Upload',   value: `${mbps(up)} Mbps`,
        hint: perWanRates.length > 1
          ? perWanRates.map(w => `${w.iface} ${mbps(w.tx)}`).join(' · ') : undefined },
      { label: 'CPU',      value: `${cpuLoad}% of ${resource['cpu-count'] ?? '?'} cores`,
        tone: cpuLoad > 80 ? 'bad' : cpuLoad > 50 ? 'warn' : 'good' },
      { label: 'Memory',   value: `${memPct}% · ${bytes(memFree)} free`,
        tone: memPct > 85 ? 'bad' : memPct > 70 ? 'warn' : 'good' },
      ...(temp ? [{ label: 'Temperature', value: `${temp} °C`,
        tone: (temp > 70 ? 'bad' : temp > 60 ? 'warn' : 'good') as 'bad' | 'warn' | 'good' }] : []),
      ...(volts ? [{ label: 'Input', value: `${volts} V` }] : []),
      ...(poeW ? [{ label: 'PoE draw', value: `${poeW} W` }] : []),
      // One card, not two: "awake" is only meaningful against the total, and a
      // bare total invites "that cannot be right" — so the subnet split rides
      // underneath, where the reader can check it against what they know they
      // own. A network with servers or virtual guests on their own segment sees
      // most of the count sitting there, which is correct and worth showing.
      { label: 'Devices', value: `${devices.filter(d => d.awake === 'yes').length} awake`,
        hint: [`${devices.length} known`,
               ...subnetCounts.map(([n, c]) => `${c} on ${n}`)].join(' · ') },
    ]

    const forwards = nat
      .filter(n => n.action === 'dst-nat')
      .map(n => ({
        comment: n.comment || '—',
        proto:   n.protocol ?? 'any',
        port:    n['dst-port'] ?? n['dst-address'] ?? 'any',
        to:      `${n['to-addresses'] ?? '—'}${n['to-ports'] ? ':' + n['to-ports'] : ''}`,
        iface:   n['in-interface'] ?? n['in-interface-list'] ?? 'any',
        state:   n.disabled === 'true' ? 'disabled' : 'active',
        hits:    bytes(n.bytes),
      }))
      .sort((a, b) => (a.state === 'active' ? 0 : 1) - (b.state === 'active' ? 0 : 1))

    // The management services someone configured, and only those. RouterOS also
    // reports its own internal listeners as dynamic entries — resolver, upnp,
    // detnet, one per interface — and eleven rows of those bury the one line
    // that matters, which is whether SSH or Winbox is reachable from anywhere.
    const openServices = services
      .filter(s => s.disabled !== 'true' && s.dynamic !== 'true')
      .map(s => ({
        name:  s.name ?? '—',
        port:  s.port ?? '—',
        proto: s.proto ?? '—',
        from:  s.address || 'anywhere',
        note:  s.address ? 'restricted' : 'reachable from any source',
      }))
      .sort((a, b) => (a.note === 'restricted' ? 1 : 0) - (b.note === 'restricted' ? 1 : 0))

    // Newest first, and errors/warnings ahead of chatter — a log table sorted
    // by time alone buries the one line that mattered under DHCP renewals.
    const interesting = (l: any) => /error|warn|critical|denied|failed|login/i.test(String(l.topics ?? '') + String(l.message ?? ''))
    const logRows = [...log].reverse()
    const recent  = [...logRows.filter(interesting).slice(0, 15), ...logRows.filter(l => !interesting(l)).slice(0, 25)]

    // HyperProx's own knowledge of which cluster guest has which address, to name what the router cannot.
    const guestNames = await import('../lib/guest-names')
      .then(m => m.clusterGuestNames())
      .catch(() => new Map<string, string>())
    // The LAN guard: what it would add, whether it is already there, and whether this login may write.
    const lanIface = ctx.option('lan') || await findLan(ctx, wan, { guard: true })
    const guard = guardView({ addresses, routes, wan, lan: lanIface, addressList, filter, users, groups, username: ctx.option('username') })
    const strays = devices.filter(d => d.stray).map(d => ({
      address: String(d.address), mac: String(d.mac), net: subnetOf(String(d.address)) ?? String(d.address),
      name: d.name !== '—' ? String(d.name) : null,
      port: d.port as string,
      lastSeen: (d.lastSeenText ?? null) as string | null,
      softwareMade: Boolean(d.softwareMade), connections: Number(d.connections ?? 0),
    }))
    const visual = buildRouterVisual({
      resource, identity, board, health, wanRates: perWanRates,
      subnets: subnets.map(sn => ({ ...sn, own: isOwnNet(sn.net) })), traffic, nat, log,
      routerNames: namesByIp, guestNames,
      lan: { strays, guard: guardForPage(guard) },
    })

    return {
      visual,
      stats,
      tables: [
        {
          title: 'Bandwidth by device',
          empty: 'Connection tracking returned nothing — the router may have it disabled.',
          columns: [
            { key: 'name',  label: 'Device' },
            { key: 'ip',    label: 'Address' },
            { key: 'down',  label: 'Down',  align: 'right' },
            { key: 'up',    label: 'Up',    align: 'right' },
            { key: 'data',  label: 'Data',  align: 'right' },
            { key: 'conns', label: 'Conns', align: 'right' },
          ],
          rows: traffic.slice(0, 40).map(t => ({
            name: t.name, ip: t.ip,
            down: `${mbps(t.down)} Mbps`, up: `${mbps(t.up)} Mbps`,
            data: bytes(t.bytes), conns: t.conns,
          })),
        },
        {
          title: 'Subnets',
          empty: 'No local traffic seen, so there is nothing to group by subnet.',
          columns: [
            { key: 'net',     label: 'Subnet' },
            { key: 'uplink',  label: 'Uplink' },
            { key: 'devices', label: 'Devices', align: 'right' },
            { key: 'down',    label: 'Down',    align: 'right' },
            { key: 'up',      label: 'Up',      align: 'right' },
            { key: 'data',    label: 'Data',    align: 'right' },
            { key: 'conns',   label: 'Conns',   align: 'right' },
          ],
          rows: subnets.map(sn => ({
            net: isOwnNet(sn.net) ? sn.net : `${sn.net} (not one of your networks)`, uplink: sn.uplink, devices: sn.devices,
            down: `${mbps(sn.down)} Mbps`, up: `${mbps(sn.up)} Mbps`,
            data: bytes(sn.bytes), conns: sn.conns,
          })),
        },
        // One table per subnet rather than one long list. A segmented network is
        // segmented for a reason — servers here, people's devices there — and a
        // single 69-row table makes the reader do that sorting by eye every
        // time. Each is independently collapsible and filterable; the busiest
        // subnet leads. A flat network gets exactly one table, as before.
        ...deviceTables,
        {
          title: 'Interfaces',
          empty: 'No interfaces returned.',
          columns: [
            { key: 'name',    label: 'Name' },
            { key: 'type',    label: 'Type' },
            { key: 'running', label: 'Running' },
            { key: 'addr',    label: 'Addresses' },
            { key: 'rx',      label: 'Received',    align: 'right' },
            { key: 'tx',      label: 'Transmitted', align: 'right' },
          ],
          rows: ifaces
            .slice()
            .sort((a, b) => (b.running === 'true' ? 1 : 0) - (a.running === 'true' ? 1 : 0))
            .map(i => ({
              name:    wan.includes(i.name) ? `${i.name} (WAN)` : i.name ?? '—',
              type:    i.type ?? '—',
              running: i.running === 'true' ? 'yes' : 'no',
              addr:    (addrByIface.get(i.name) ?? []).join(', ') || '—',
              rx:      bytes(i['rx-byte']),
              tx:      bytes(i['tx-byte']),
            })),
        },
        {
          title: `Port forwards (${forwards.filter(f => f.state === 'active').length} active)`,
          empty: 'No destination NAT rules — nothing is published from the internet.',
          columns: [
            { key: 'comment', label: 'Rule' },
            { key: 'proto',   label: 'Proto' },
            { key: 'port',    label: 'Public port' },
            { key: 'to',      label: 'Forwards to' },
            { key: 'iface',   label: 'On' },
            { key: 'state',   label: 'State' },
            { key: 'hits',    label: 'Traffic', align: 'right' },
          ],
          rows: forwards,
        },
        {
          title: 'WireGuard peers',
          empty: 'No WireGuard peers configured.',
          columns: [
            { key: 'name',      label: 'Peer' },
            { key: 'iface',     label: 'Interface' },
            { key: 'allowed',   label: 'Allowed' },
            { key: 'endpoint',  label: 'Endpoint' },
            { key: 'handshake', label: 'Last handshake' },
            { key: 'rx',        label: 'Received',    align: 'right' },
            { key: 'tx',        label: 'Transmitted', align: 'right' },
          ],
          rows: wgPeers.map(p => ({
            name:      p.comment || p.name || '—',
            iface:     p.interface ?? '—',
            allowed:   p['allowed-address'] ?? '—',
            endpoint:  p['current-endpoint-address']
              ? `${p['current-endpoint-address']}:${p['current-endpoint-port'] ?? ''}`
              : (p['endpoint-address'] || '—'),
            handshake: p['last-handshake'] ?? 'never',
            rx:        bytes(p.rx),
            tx:        bytes(p.tx),
          })),
        },
        {
          title: 'Neighbours',
          empty: 'Nothing discovered by LLDP, CDP or MNDP.',
          columns: [
            { key: 'identity', label: 'Identity' },
            { key: 'address',  label: 'Address' },
            { key: 'iface',    label: 'Seen on' },
            { key: 'platform', label: 'Platform' },
            { key: 'via',      label: 'Via' },
            { key: 'age',      label: 'Age', align: 'right' },
          ],
          rows: neighbors.map(n => ({
            identity: n.identity || n['mac-address'] || '—',
            address:  n.address || n.address4 || n['mac-address'] || '—',
            iface:    n.interface ?? '—',
            platform: [n.platform, n.board].filter(Boolean).join(' ') || '—',
            via:      n['discovered-by'] ?? '—',
            age:      n.age ?? '—',
          })),
        },
        {
          title: 'Services listening',
          empty: 'Every management service is disabled.',
          columns: [
            { key: 'name',  label: 'Service' },
            { key: 'proto', label: 'Proto' },
            { key: 'port',  label: 'Port' },
            { key: 'from',  label: 'Allowed from' },
            { key: 'note',  label: 'Exposure' },
          ],
          rows: openServices,
        },
        {
          title: 'Firewall',
          empty: 'No filter rules.',
          columns: [
            { key: 'chain',   label: 'Chain' },
            { key: 'action',  label: 'Action' },
            { key: 'comment', label: 'Comment' },
            { key: 'packets', label: 'Packets', align: 'right' },
            { key: 'bytes',   label: 'Bytes',   align: 'right' },
          ],
          rows: filter.map(f => ({
            chain:   f.chain ?? '—',
            action:  f.disabled === 'true' ? `${f.action} (disabled)` : f.action ?? '—',
            comment: f.comment || '—',
            packets: Number(f.packets ?? 0).toLocaleString(),
            bytes:   bytes(f.bytes),
          })),
        },
        {
          title: 'Recent log',
          empty: 'The log is empty.',
          columns: [
            { key: 'time',    label: 'Time' },
            { key: 'topics',  label: 'Topics' },
            { key: 'message', label: 'Message' },
          ],
          rows: recent.map(l => ({
            time:    l.time ?? '—',
            topics:  l.topics ?? '—',
            message: String(l.message ?? '').trim() || '—',
          })),
        },
        {
          title: 'Accounts',
          empty: 'No local users.',
          columns: [
            { key: 'name',   label: 'User' },
            { key: 'group',  label: 'Group' },
            { key: 'from',   label: 'Allowed from' },
            { key: 'last',   label: 'Last login' },
            { key: 'state',  label: 'State' },
          ],
          rows: users.map(u => ({
            name:  u.name ?? '—',
            group: u.group ?? '—',
            from:  u.address || 'anywhere',
            last:  u['last-logged-in'] ?? 'never',
            state: u.disabled === 'true' ? 'disabled' : 'enabled',
          })),
        },
        {
          title: 'DNS',
          empty: 'No DNS configuration returned.',
          columns: [
            { key: 'setting', label: 'Setting' },
            { key: 'value',   label: 'Value' },
          ],
          rows: [
            { setting: 'Upstream servers', value: String(dns.servers || '—') },
            { setting: 'Dynamic servers',  value: String(dns['dynamic-servers'] || '—') },
            { setting: 'Allow remote requests', value: String(dns['allow-remote-requests'] ?? '—') },
            { setting: 'Cache', value: `${dns['cache-used'] ?? '?'} of ${dns['cache-size'] ?? '?'} KiB used` },
            { setting: 'DoH server', value: String(dns['use-doh-server'] || 'not configured') },
          ],
        },
      ],
    }
  },

  async metrics(ctx: PluginContext): Promise<PluginMetric[]> {
    const [resource, arp, leases, wans, lists] = await Promise.all([
      ctx.get('/rest/system/resource'),
      ctx.get('/rest/ip/arp').catch(() => [] as any[]),
      ctx.get('/rest/ip/dhcp-server/lease').catch(() => [] as any[]),
      findWans(ctx, ctx.option('wan')),
      interfaceLists(ctx),
    ])

    // Per uplink, not summed: a single series cannot show that one link is
    // saturated while another idles, which on a policy-routed router is the
    // thing worth alerting on.
    let perWan: Array<{ iface: string; rx: number; tx: number }> = []
    try {
      if (wans.length) {
        const res = await ctx.post('/rest/interface/monitor-traffic',
          { interface: wans.join(','), once: '' }, { timeoutMs: 15_000 })
        const rows = Array.isArray(res) ? res : [res]
        perWan = wans.map(name => {
          const r = rows.find((x: any) => x?.name === name)
          return { iface: name,
                   rx: Number(r?.['rx-bits-per-second'] ?? 0),
                   tx: Number(r?.['tx-bits-per-second'] ?? 0) }
        })
      }
    } catch { /* a missing rate is better than a fabricated zero-with-confidence */ }

    const arpList: any[] = Array.isArray(arp) ? arp : []
    const lanArp = arpList.filter(a => isLanNeighbour(a, lists.lan))
    const awake = lanArp.length
    const leaseCount = (Array.isArray(leases) ? leases : []).filter(l => l.status === 'bound').length
    const totalMem = Number(resource['total-memory'] ?? 0)
    const freeMem  = Number(resource['free-memory'] ?? 0)

    // Per-device series, capped: a label per device is fine for a home network
    // and would be a cardinality problem on anything larger, so only the ten
    // busiest are published.
    const names = new Map<string, string>()
    for (const l of (Array.isArray(leases) ? leases : [])) {
      const n = l['host-name'] || l.comment
      if (l.address && n) names.set(l.address, n)
    }
    const allTraffic = await perDevice(ctx, names)
    const traffic = allTraffic.slice(0, 10)

    // Per-subnet series. Bounded cardinality by construction — a network has a
    // handful of subnets, not a row per host — so unlike the per-device series
    // these are published in full.
    const subnetDevices = new Map<string, number>()
    for (const a of lanArp) {
      const n = subnetOf(String(a.address ?? ''))
      if (n) subnetDevices.set(n, (subnetDevices.get(n) ?? 0) + 1)
    }
    const uplinks = await subnetUplinks(ctx).catch(() => new Map<string, string>())
    const subnetMetrics: PluginMetric[] = bySubnet(allTraffic, uplinks, subnetDevices)
      .flatMap((sn): PluginMetric[] => ([
        { name: 'subnet_bits_per_second', help: 'Per-subnet throughput from connection tracking.',
          type: 'gauge' as const, value: sn.down,
          labels: { subnet: sn.net, uplink: sn.uplink, direction: 'down' } },
        { name: 'subnet_bits_per_second', help: 'Per-subnet throughput from connection tracking.',
          type: 'gauge' as const, value: sn.up,
          labels: { subnet: sn.net, uplink: sn.uplink, direction: 'up' } },
        { name: 'subnet_devices', help: 'Devices seen on each subnet.',
          type: 'gauge' as const, value: sn.devices,
          labels: { subnet: sn.net, uplink: sn.uplink } },
      ]))
    const perDeviceMetrics: PluginMetric[] = traffic.flatMap(t => ([
      { name: 'device_bits_per_second', help: 'Per-device throughput from connection tracking.',
        type: 'gauge' as const, value: t.down, labels: { device: t.name !== '—' ? t.name : t.ip, direction: 'down' } },
      { name: 'device_bits_per_second', help: 'Per-device throughput from connection tracking.',
        type: 'gauge' as const, value: t.up, labels: { device: t.name !== '—' ? t.name : t.ip, direction: 'up' } },
    ]))

    return [
      ...perDeviceMetrics,
      ...subnetMetrics,
      ...perWan.flatMap(w => ([
        { name: 'network_bits_per_second', help: 'Throughput on each internet-facing interface.',
          type: 'gauge' as const, value: w.rx, labels: { direction: 'rx', interface: w.iface } },
        { name: 'network_bits_per_second', help: 'Throughput on each internet-facing interface.',
          type: 'gauge' as const, value: w.tx, labels: { direction: 'tx', interface: w.iface } },
      ])),
      { name: 'network_devices', help: 'Devices on the network.',
        type: 'gauge', value: awake,      labels: { state: 'awake' } },
      { name: 'network_devices', help: 'Devices on the network.',
        type: 'gauge', value: leaseCount, labels: { state: 'leased' } },
      { name: 'router_cpu_percent', help: 'Router CPU load.',
        type: 'gauge', value: Number(resource['cpu-load'] ?? 0) },
      { name: 'router_memory_bytes', help: 'Router memory.',
        type: 'gauge', value: totalMem - freeMem, labels: { state: 'used' } },
      { name: 'router_memory_bytes', help: 'Router memory.',
        type: 'gauge', value: freeMem, labels: { state: 'free' } },
    ]
  },
}
