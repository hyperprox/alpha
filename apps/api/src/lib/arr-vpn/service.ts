// =============================================================================
//  HyperProx — Arr Stack VPN (Gluetun) panel: reading, fixing, and the alert
//
//   status   the reading (lib/arr-vpn/parse.ts), shared for 10 s so several open pages cost one look inside the guest.
//   act      the fixes, each audited before it runs (no entry, nothing done) and read back after:
//              set-port      put Gluetun's forwarded port into qBittorrent (its listen_port), the same call Gluetun's
//                            own port-forwarding hook makes;
//              reconnect     ask Gluetun's control server to stop and start the tunnel (PUT /v1/vpn/status), which keeps
//                            qBittorrent's network. If the control server refuses (a later Gluetun wants a key), the
//                            container is restarted instead, then qBittorrent (it shares Gluetun's network and loses it
//                            when Gluetun restarts): downloads pause for about a minute;
//              restart-qbit  restart qBittorrent alone (it was left on a network that no longer exists, or stopped).
//   watch    every two minutes while HyperProx is unlocked: a tunnel that is down, or a port problem, that lasts more
//            than ten minutes raises one alert (the notification bus, type arr.vpn.*), and one all-clear when it ends.
//
//   servers   the provider's places that forward ports, each with its measured round-trip time from the guest, and the
//             live tunnel's own time and speed (lib/arr-vpn/servers.ts). Cached ten minutes; "Re-measure" forces one.
//   providers every provider Gluetun knows (with port forwarding and protocols), and which this stack can be pointed at;
//             a provider's login is saved in the vault (never shown) and written, as the keys it needs only, on a switch
//   switch    change the region or the provider: one key in the stack's .env (a copy kept), recreate Gluetun and what shares its network,
//             wait for the tunnel and the forwarded port, put the port into qBittorrent, read it back. If that does not
//             hold within about two minutes the old region is put back. Runs in the background (the page polls it).
//
//  The VPN's login is never read: the reading filters Gluetun's settings inside the guest, and a switch touches only
//  the one key the compose file takes the region from.
// =============================================================================

import type { CoreEndpointClient } from '../plugin-host'
import type { NotifyEventInput } from '../notify/types'
import type { GuestRef } from '../guest-id'
import { NO_PORT_WARNING, adapterFor, applyScript, buildRows, capsScript, credFields, parseApply, parseCaps, parseServers, providerPlan, providerRows, regionPlan, restoreScript, serversScript, tipFor, validRegion, vaultItem, MEASURE_TIMEOUT_MS, type ApplyOut, type Caps, type PlanEntry, type ProviderAdapter, type ProviderRow, type Protocol, type ServerList, type ServersReading } from './servers'
import { READ_SCRIPT, absent, alertStep, emptyAlertState, parseReading, port, vpnStatus, type AlertState, type FixName, type VpnStatus } from './parse'

export class VpnRefusal extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'VpnRefusal' }
}

export interface ExecOut { code: number; output: string; timedOut: boolean }

/**
 * Where the stack runs. `qbitProven`: the plug-in's saved qBittorrent address is this container's own address, so its
 * qBittorrent connection reaches the qBittorrent behind this Gluetun. Otherwise only the in-guest path is used.
 */
export interface Located { guest: GuestRef; name: string; qbitProven: boolean }

/** The alert state, kept where a restart does not lose it. */
export interface AlertStore { load(): Promise<AlertState | null>; save(s: AlertState): Promise<void> }

export interface VpnDeps {
  /** Which guest runs the Arr Stack. Null: HyperProx cannot tell. Throws a VpnRefusal when it will not guess (two match). */
  locate(): Promise<Located | null>
  /** Runs a script in that guest (the guest guard applies). */
  exec(g: GuestRef, script: string, timeoutMs: number): Promise<ExecOut>
  /** The plug-in's qBittorrent connection, when it has one. */
  qbit(): Promise<CoreEndpointClient | null>
  /** Throws when the entry cannot be written: the fix then does not run. */
  audit(action: string, details: Record<string, unknown>): Promise<void>
  publish(e: NotifyEventInput): Promise<void>
  now(): number
  unlocked(): boolean
  log?(m: string): void
  /** Default: memory only. */
  alerts?: AlertStore
  /** The vault, for a provider's saved login. Null/absent: no vault. `saved` is null while the vault is locked. */
  vault?: { saved(): Promise<Record<string, boolean> | null>; load(item: string): Promise<Record<string, string> | null>; save(item: string, values: Record<string, string>): Promise<void> }
  /** Waits between read-backs after a switch. Default: a real pause. */
  sleep?(ms: number): Promise<void>
}

/** A region switch, running or finished. */
export type SwitchRequest = { kind: 'region'; region: string } | { kind: 'provider'; provider: string; protocol: Protocol; place: string | null }
export interface SwitchJob {
  kind: 'region' | 'provider'
  to: string
  from: string | null
  phase: 'applying' | 'checking' | 'reverting' | 'done'
  startedAt: string
  finishedAt?: string
  result?: SwitchResult
}
export interface SwitchResult { ok: boolean; reverted: boolean; summary: string; notes: string[] }

const CACHE_MS = 10_000
/** How long a server measurement is reused, and the shortest gap before "Re-measure" runs another. */
export const SERVERS_TTL_MS = 10 * 60_000
const REMEASURE_GAP_MS = 20_000
/** How long a switch waits for the tunnel and the port, and how often it reads qBittorrent back afterwards. */
const SWITCH_WAIT_S = 100
const msg = (e: any) => String(e?.message ?? e).slice(0, 200)

/** Reconnect: the control server first; a container restart only if it refuses. Prints @@via and @@after. */
export const RECONNECT_SCRIPT = String.raw`set -u
ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' gluetun 2>/dev/null | awk '{print $1}')
put() {
  if command -v curl >/dev/null 2>&1 && [ -n "$ip" ]; then
    curl -s -m 15 -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: application/json' --data "{\"status\":\"$1\"}" "http://$ip:8000/v1/vpn/status"
  else echo none; fi
}
b=none
a=$(put stopped)
if [ "$a" = 200 ]; then sleep 3; b=$(put running); fi
if [ "$a" = 200 ] && [ "$b" = 200 ]; then
  echo "@@via control"
else
  echo "@@via restart $a $b"
  docker restart gluetun >/dev/null
  for i in $(seq 1 36); do [ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' gluetun 2>/dev/null)" = healthy ] && break; sleep 5; done
  docker restart qbittorrent >/dev/null 2>&1
fi
for i in $(seq 1 24); do
  s=$(docker exec gluetun wget -qO- -T 5 http://127.0.0.1:8000/v1/vpn/status 2>/dev/null)
  case "$s" in *running*) break;; esac
  sleep 5
done
echo "@@after $(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' gluetun 2>/dev/null)"
`

export const RESTART_QBIT_SCRIPT = String.raw`set -u
docker restart qbittorrent >/dev/null && echo '@@restarted' || echo '@@failed'
`

/** Gluetun's own port-forwarding hook, run by hand: qBittorrent answers it from inside Gluetun's network. */
export function setPortScript(p: number): string {
  if (port(p) !== p) throw new Error('bad port')
  return `docker exec gluetun wget -qO- -T 10 --post-data 'json={"listen_port":${p}}' http://127.0.0.1:8080/api/v2/app/setPreferences >/dev/null 2>&1 && echo '@@set' || echo '@@failed'\n`
}

export interface ActResult { action: FixName; done: boolean; summary: string; notes: string[]; status: VpnStatus }

const APPLY_WHY: Record<string, string> = {
  nodocker: 'Docker is not installed in the container', nogluetun: 'there is no VPN container', nocompose: 'the stack\'s compose file or settings file could not be found',
  nosetting: 'the compose file does not take the region from a setting', nobackup: 'the safety copy of the settings is missing', backup: 'a safety copy of the settings file could not be made', edit: 'the settings file could not be written',
}

/** 'pending' while the promise has not settled, so a running measurement is shared rather than repeated. */
async function settled(p: Promise<unknown>): Promise<'pending' | 'done'> {
  const tag = {}
  return (await Promise.race([p.then(() => 'done' as const, () => 'done' as const), Promise.resolve(tag).then(() => 'pending' as const)]))
}

export class VpnService {
  private memo: { at: number; p: Promise<VpnStatus> } | null = null
  /** The last reading that came back, for a fix's confirmation (lib/confirm-text.ts). */
  private last: VpnStatus | null = null
  private alerts: AlertState | null = null
  private busy = false
  private watching = false
  private measuring = new Map<string, { at: number; p: Promise<ServersReading & { at: number }> }>()
  private capsMemo: { at: number; v: Caps } | null = null
  private job: SwitchJob | null = null

  constructor(private d: VpnDeps) {}

  /** The panel's reading, shared for a few seconds. `fresh` skips the shared one. */
  status(fresh = false): Promise<VpnStatus> {
    const now = this.d.now()
    if (!fresh && this.memo && now - this.memo.at < CACHE_MS) return this.memo.p
    const p = this.read()
    const mine = { at: now, p }
    this.memo = mine
    p.then(st => { this.last = st }, () => { if (this.memo === mine) this.memo = null })
    return p
  }

  /** The port the VPN forwarded at the last reading, or null. Never reads anything. */
  lastForwardedPort(): number | null {
    return this.last?.present ? this.last.forwardedPort : null
  }

  private async read(): Promise<VpnStatus> {
    const now = this.d.now()
    let where: Located | null
    try { where = await this.d.locate() } catch (e) { return absent(now, e instanceof VpnRefusal ? e.message : `The Arr Stack's container could not be found: ${msg(e)}`) }
    if (!where) return absent(now, 'HyperProx does not know which container runs your Arr Stack yet, so the VPN cannot be checked. Pick it from the list below; HyperProx remembers it.')
    let out: ExecOut
    try { out = await this.d.exec(where.guest, READ_SCRIPT, 45_000) } catch (e) { return absent(now, `The Arr Stack's container could not be read: ${msg(e)}`) }
    const r = parseReading(out.output)
    if (!r.complete && r.docker && !out.output.includes('@@nogluetun')) return absent(now, out.timedOut ? 'Reading the VPN took too long.' : 'The VPN could not be read.', r.present)
    // qBittorrent through the plug-in's own connection only when that is provably the one behind this Gluetun; the
    // in-guest reading (from inside Gluetun's network) otherwise.
    const qb = r.present && where.qbitProven ? await this.d.qbit().catch(() => null) : null
    const [prefs, transfer] = qb ? await Promise.all([qb.get('/api/v2/app/preferences', 10_000).catch(() => null), qb.get('/api/v2/transfer/info', 10_000).catch(() => null)]) : [null, null]
    return vpnStatus(r, this.d.now(), { guest: where.name, prefs, transfer })
  }

  async act(action: FixName, by: string): Promise<ActResult> {
    if (this.busy) throw new VpnRefusal(409, 'busy', 'A VPN fix is already running. Wait for it to finish.')
    this.busy = true
    try {
      const where = await this.d.locate()
      if (!where) throw new VpnRefusal(409, 'no_guest', 'HyperProx does not know which container runs your Arr Stack yet. Pick it from the list on the Arr Stack page.')
      const before = await this.status(true)
      if (!before.present) throw new VpnRefusal(409, 'no_vpn', 'This Arr Stack has no VPN container.')
      const notes: string[] = []
      const audit = async (d: Record<string, unknown>) => {
        try { await this.d.audit('arrstack.vpn.fix', { action, by, guest: where.name, ...d }) } catch { throw new VpnRefusal(503, 'audit_unavailable', 'The audit log could not be written, so nothing was changed.') }
      }
      let done = false
      let summary = ''
      if (action === 'set-port') {
        const p = before.forwardedPort
        if (p === null) throw new VpnRefusal(409, 'no_port', 'The VPN has not handed out a port yet, so there is nothing to put into qBittorrent. Try "Reconnect the tunnel".')
        if (before.listenPort === p) throw new VpnRefusal(409, 'already', `qBittorrent already listens on ${p}.`)
        await audit({ port: p, was: before.listenPort })
        // The qBittorrent that shares this Gluetun's network, in the guest that supplied the port: from inside that
        // network first. The plug-in's saved connection only when it is provably the same qBittorrent.
        let set = /@@set/.test((await this.d.exec(where.guest, setPortScript(p), 30_000)).output)
        if (!set && where.qbitProven) {
          const qb = await this.d.qbit().catch(() => null)
          if (qb?.postForm) set = await qb.postForm('/api/v2/app/setPreferences', { json: JSON.stringify({ listen_port: p }) }, 15_000).then(() => true, () => false)
        }
        if (!set && !where.qbitProven) notes.push('qBittorrent did not answer from inside the VPN\'s network, and HyperProx cannot prove that the qBittorrent in the plug-in\'s settings is the one behind this VPN, so it did not use that one.')
        const after = await this.status(true)
        done = after.listenPort === p
        summary = done ? `qBittorrent now listens on ${p}, the port the VPN forwards.` : set ? `qBittorrent was told to listen on ${p}, but still reports ${after.listenPort ?? 'no port'}.` : 'qBittorrent did not accept the new port.'
        await this.d.audit('arrstack.vpn.fix.done', { action, by, ok: done }).catch(e => this.d.log?.(`[arr-vpn] audit failed: ${msg(e)}`))
        return { action, done, summary, notes, status: after }
      }
      if (action === 'reconnect') {
        await audit({ tunnel: before.tunnel })
        const out = await this.d.exec(where.guest, RECONNECT_SCRIPT, 5 * 60_000)
        const via = /@@via (\w+)/.exec(out.output)?.[1]
        if (via === 'restart') notes.push('Gluetun\'s control server did not accept the request, so the VPN container was restarted, then qBittorrent.')
        const after = await this.status(true)
        done = after.tunnel === 'up'
        summary = done ? `The tunnel is up again${after.location ? ` (${after.location})` : ''}.` : 'The tunnel did not come back up. Check the VPN provider\'s status and the Gluetun log.'
        if (after.problems.some(p => p.code === 'mismatch')) notes.push('The forwarded port changed and qBittorrent has not caught up: use "Put the forwarded port into qBittorrent".')
        await this.d.audit('arrstack.vpn.fix.done', { action, by, ok: done, via: via ?? 'unknown' }).catch(e => this.d.log?.(`[arr-vpn] audit failed: ${msg(e)}`))
        return { action, done, summary, notes, status: after }
      }
      if (action === 'restart-qbit') {
        await audit({})
        const out = await this.d.exec(where.guest, RESTART_QBIT_SCRIPT, 2 * 60_000)
        const after = await this.status(true)
        done = /@@restarted/.test(out.output) && !after.problems.some(p => p.code === 'qbit-stale' || p.code === 'qbit-down')
        summary = done ? 'qBittorrent restarted on the VPN\'s network.' : 'qBittorrent did not come back cleanly. Check its log in the container.'
        await this.d.audit('arrstack.vpn.fix.done', { action, by, ok: done }).catch(e => this.d.log?.(`[arr-vpn] audit failed: ${msg(e)}`))
        return { action, done, summary, notes, status: after }
      }
      throw new VpnRefusal(400, 'bad_request', 'Unknown fix.')
    } finally {
      this.busy = false
    }
  }


  // ── choosing the provider and the server ──────────────────────────────────

  private vpnKey(st: VpnStatus): Protocol | null {
    return st.vpnType === 'OpenVPN' ? 'openvpn' : st.vpnType === 'WireGuard' ? 'wireguard' : null
  }

  /** How the stack's compose file takes each setting, and the providers Gluetun's list holds. Read once in ten minutes. */
  private async caps(where: Located): Promise<Caps> {
    const now = this.d.now()
    if (this.capsMemo && now - this.capsMemo.at < SERVERS_TTL_MS) return this.capsMemo.v
    const v = parseCaps((await this.d.exec(where.guest, capsScript(), 45_000)).output)
    this.capsMemo = { at: now, v }
    return v
  }

  /**
   * A provider's places with their measured times (the current provider when none is named). `fresh` measures again, at
   * most every 20 s. Only the current provider's answer carries the live tunnel and the current place.
   */
  async servers(fresh = false, providerId?: string): Promise<ServerList> {
    const st = await this.status()
    const now = this.d.now()
    const base: ServerList = { present: st.present, provider: st.provider, providerLabel: null, field: null, switchable: false, chosen: st.chosen, measuredAt: new Date(now).toISOString(), rows: [], tunnel: null, tip: null }
    if (!st.present) return { ...base, ...(st.unavailable ? { unavailable: st.unavailable } : {}) }
    const ofCurrent = !providerId || providerId.toLowerCase() === (st.provider ?? '').toLowerCase()
    const adapter = adapterFor(ofCurrent ? st.provider : providerId)
    const id = adapter?.id ?? (ofCurrent ? st.provider : providerId) ?? null
    if (!adapter) return { ...base, provider: id, switchNote: `Latency is not available for ${id ?? 'this provider'} yet.`, ...(ofCurrent ? {} : { chosen: null }) }
    const m = this.measuring.get(adapter.id)
    let reading: ServersReading & { at: number }
    if (m && (now - m.at < SERVERS_TTL_MS && (!fresh || now - m.at < REMEASURE_GAP_MS) || await settled(m.p) === 'pending')) reading = await m.p
    else {
      const where = await this.d.locate().catch(() => null)
      if (!where) return { ...base, unavailable: 'HyperProx does not know which container runs your Arr Stack yet. Pick it from the list on the Arr Stack page.' }
      if (this.busy && this.job && this.job.phase !== 'done') return { ...base, unavailable: 'The VPN is being switched. Measure again when it has finished.' }
      const p = this.d.exec(where.guest, serversScript(adapter, adapter.protocols.includes(this.vpnKey(st) ?? 'openvpn') ? this.vpnKey(st) : adapter.protocols[0], true, ofCurrent), MEASURE_TIMEOUT_MS).then(o => ({ ...parseServers(o.output), at: this.d.now() }))
      const mine = { at: now, p }
      this.measuring.set(adapter.id, mine)
      p.catch(() => { if (this.measuring.get(adapter.id) === mine) this.measuring.delete(adapter.id) })
      reading = await p
    }
    const rows = buildRows(reading.rows, ofCurrent ? st.chosen : null)
    const out: ServerList = {
      ...base, provider: adapter.id, providerLabel: adapter.label, field: adapter.field, measuredAt: new Date(reading.at).toISOString(), rows,
      chosen: ofCurrent ? st.chosen : null,
      tunnel: ofCurrent && reading.tunnel ? { ...reading.tunnel, qbitDownBps: st.downBps } : null,
      switchable: ofCurrent && !!reading.setting.key,
      tip: ofCurrent && reading.setting.key ? tipFor(rows, reading.tunnel?.latencyMs ?? null) : null,
    }
    if (!reading.listed) out.unavailable = 'Gluetun\'s own server list has nothing for this provider, so there is nothing to measure.'
    else if (ofCurrent && !reading.setting.key) out.switchNote = 'This stack\'s place is written straight into its compose file, not taken from a setting, so HyperProx cannot change it here.'
    return out
  }

  /** Every provider Gluetun knows, what each can do, and whether this stack can be pointed at it. */
  async providers(): Promise<{ present: boolean; unavailable?: string; current: string | null; protocol: Protocol | null; providers: ProviderRow[] }> {
    const st = await this.status()
    if (!st.present) return { present: false, ...(st.unavailable ? { unavailable: st.unavailable } : {}), current: st.provider, protocol: null, providers: [] }
    const where = await this.d.locate().catch(() => null)
    const caps = where ? await this.caps(where).catch(() => null) : null
    const saved = await this.d.vault?.saved().catch(() => null) ?? null
    const proto = this.vpnKey(st)
    return { present: true, current: st.provider, protocol: proto, providers: providerRows({ current: st.provider, caps, vpnType: proto, saved }) }
  }

  /** Save a provider's login in the vault. Never read back out to the page, never logged. */
  async saveLogin(provider: string, protocol: Protocol, values: Record<string, unknown>, by: string): Promise<void> {
    const a = adapterFor(provider)
    if (!a || !a.protocols.includes(protocol)) throw new VpnRefusal(400, 'bad_request', 'Choose a provider and how to connect.')
    if (!this.d.vault) throw new VpnRefusal(503, 'not_ready', 'The vault is not available.')
    const out: Record<string, string> = {}
    for (const f of credFields(a, protocol)) {
      const v = typeof values[f.key] === 'string' ? (values[f.key] as string).replace(/[\r\n\0]/g, '').trim() : ''
      if (!v && !f.optional) throw new VpnRefusal(400, 'bad_request', `Fill in the ${f.label.toLowerCase()}.`)
      if (v.length > 400) throw new VpnRefusal(400, 'bad_request', `The ${f.label.toLowerCase()} is too long.`)
      if (v) out[f.key] = v
    }
    try { await this.d.audit('arrstack.vpn.login.saved', { by, provider: a.id, protocol }) } catch { throw new VpnRefusal(503, 'audit_unavailable', 'The audit log could not be written, so nothing was saved.') }
    try { await this.d.vault.save(vaultItem(a), out) } catch (e) {
      if (e instanceof VpnRefusal) throw e
      throw new VpnRefusal(503, 'vault_locked', 'The vault is locked or could not be written. Sign in again and retry.')
    }
  }

  /** The switch now running, or the last one. */
  switchJob(): SwitchJob | null { return this.job }

  /**
   * Start a switch: a place within the provider in use, or another provider. Everything that can be refused is refused
   * here, before anything changes; the rest runs in the background (up to ~3 minutes: the page polls switchJob()).
   */
  async startSwitch(req: SwitchRequest, by: string): Promise<SwitchJob> {
    if (this.busy) throw new VpnRefusal(409, 'busy', 'A VPN change is already running. Wait for it to finish.')
    this.busy = true
    try {
      if (req.kind === 'region' && !validRegion(req.region)) throw new VpnRefusal(400, 'bad_request', 'Name a server from the list.')
      if (req.kind === 'provider' && req.place !== null && !validRegion(req.place)) throw new VpnRefusal(400, 'bad_request', 'Name a server from the list.')
      const where = await this.d.locate()
      if (!where) throw new VpnRefusal(409, 'no_guest', 'HyperProx does not know which container runs your Arr Stack yet. Pick it from the list on the Arr Stack page.')
      const before = await this.status(true)
      if (!before.present) throw new VpnRefusal(409, 'no_vpn', 'This Arr Stack has no VPN container.')
      const cur = adapterFor(before.provider)
      let entries: PlanEntry[]
      let adapter: ProviderAdapter
      let label: string
      let from: string | null
      let pfWanted = before.portForwarding
      if (req.kind === 'region') {
        if (!cur) throw new VpnRefusal(409, 'unsupported', `Switching the server is not available yet for ${before.provider ?? 'this provider'}.`)
        adapter = cur
        const rd = parseServers((await this.d.exec(where.guest, serversScript(cur, this.vpnKey(before), false), 45_000)).output)
        if (!rd.present) throw new VpnRefusal(409, 'no_vpn', 'This Arr Stack has no VPN container.')
        if (!rd.setting.key) throw new VpnRefusal(409, 'no_setting', 'This stack\'s region is written straight into its compose file, so HyperProx cannot change it.')
        if (!rd.listed || !rd.rows.some(r => r.region === req.region)) throw new VpnRefusal(400, 'unknown_region', 'That is not a server this VPN offers with port forwarding.')
        from = rd.setting.current ?? before.chosen
        if ((from ?? '').toLowerCase() === req.region.toLowerCase()) throw new VpnRefusal(409, 'already', `The VPN is already set to ${req.region}.`)
        entries = regionPlan(cur, req.region)
        label = req.region
      } else {
        const a = adapterFor(req.provider)
        if (!a) throw new VpnRefusal(409, 'unsupported', 'Switch not available yet for that provider.')
        if (a.id === (before.provider ?? '').toLowerCase()) throw new VpnRefusal(409, 'already', `The VPN already uses ${a.label}.`)
        adapter = a
        const caps = await this.caps(where)
        if (!this.d.vault) throw new VpnRefusal(503, 'not_ready', 'The vault is not available.')
        const creds = await this.d.vault.load(vaultItem(a)).catch(() => { throw new VpnRefusal(503, 'vault_locked', 'The vault is locked. Sign in again and retry.') })
        if (!creds) throw new VpnRefusal(409, 'no_login', `Save the ${a.label} login first.`)
        if (req.place !== null) {
          const rd = parseServers((await this.d.exec(where.guest, serversScript(a, req.protocol, false), 45_000)).output)
          if (!rd.listed || !rd.rows.some(r => r.region === req.place)) throw new VpnRefusal(400, 'unknown_region', 'That is not a server this provider offers.')
        }
        const plan = providerPlan(a, req.protocol, creds, req.place, caps.kinds)
        if ('error' in plan) throw new VpnRefusal(409, 'unsupported', plan.error)
        entries = plan.entries
        label = a.label + (req.place ? ` (${req.place})` : '')
        from = before.provider
        pfWanted = a.portForward && before.portForwarding
      }
      try { await this.d.audit('arrstack.vpn.switch', { by, guest: where.name, kind: req.kind, from, to: label, protocol: req.kind === 'provider' ? req.protocol : undefined, settings: entries.map(e => e.name) }) } catch { throw new VpnRefusal(503, 'audit_unavailable', 'The audit log could not be written, so nothing was changed.') }
      const job: SwitchJob = { kind: req.kind, to: label, from, phase: 'applying', startedAt: new Date(this.d.now()).toISOString() }
      this.job = job
      void this.runSwitch(job, where, entries, pfWanted, adapter, by)
        .catch(e => { job.phase = 'done'; job.finishedAt = new Date(this.d.now()).toISOString(); job.result = { ok: false, reverted: false, summary: `The switch stopped unexpectedly: ${msg(e)}. Check the VPN panel.`, notes: [] } })
        .finally(() => { this.busy = false; this.measuring.clear(); this.capsMemo = null })
      return job
    } catch (e) { this.busy = false; throw e }
  }

  private async runSwitch(job: SwitchJob, where: Located, entries: PlanEntry[], pfWanted: boolean, target: ProviderAdapter, by: string): Promise<void> {
    const run = async (script: string): Promise<ApplyOut> => parseApply((await this.d.exec(where.guest, script, 4 * 60_000)).output)
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
    const notes: string[] = []
    const verify = async (a: ApplyOut): Promise<{ ok: boolean; why: string; st: VpnStatus | null }> => {
      if (!a.up) return { ok: false, why: 'the stack did not restart', st: null }
      if (!a.health) return { ok: false, why: 'the tunnel did not come up in time', st: null }
      if (pfWanted && !a.port) return { ok: false, why: 'the VPN handed out no forwarded port', st: null }
      if (pfWanted && a.port) {
        let set = /@@set/.test((await this.d.exec(where.guest, setPortScript(a.port), 30_000)).output)
        if (!set && where.qbitProven) {
          const qb = await this.d.qbit().catch(() => null)
          if (qb?.postForm) set = await qb.postForm('/api/v2/app/setPreferences', { json: JSON.stringify({ listen_port: a.port }) }, 15_000).then(() => true, () => false)
        }
      }
      let st: VpnStatus | null = null
      let why = 'the tunnel is not up'
      for (let i = 0; i < 4; i++) {
        st = await this.status(true)
        const up = st.tunnel === 'up'
        const listening = !pfWanted || (st.forwardedPort !== null && st.listenPort === st.forwardedPort)
        const reaching = st.connection !== 'disconnected'
        if (up && listening && reaching) return { ok: true, why: '', st }
        why = !up ? 'the tunnel is not up' : !listening ? 'qBittorrent is not listening on the forwarded port' : 'qBittorrent has no connection'
        if (i < 3) await sleep(5000)
      }
      return { ok: false, why, st }
    }
    const finish = async (r: SwitchResult, ok: boolean, extra: Record<string, unknown> = {}) => {
      job.phase = 'done'; job.finishedAt = new Date(this.d.now()).toISOString(); job.result = r
      await this.d.audit('arrstack.vpn.switch.done', { by, kind: job.kind, from: job.from, to: job.to, ok, reverted: r.reverted, ...extra }).catch(e => this.d.log?.(`[arr-vpn] audit failed: ${msg(e)}`))
    }
    const closed = (st: VpnStatus | null) => { if (st?.connection === 'firewalled') notes.push('qBittorrent still reports the port as closed. It can take a minute or two to notice; if it does not, use "Reconnect the tunnel".') }

    job.phase = 'applying'
    const a = await run(applyScript(entries, SWITCH_WAIT_S))
    if (a.failed && !a.edited) {
      const why = a.failed === 'fixed' ? `the compose file fixes ${a.failedName ?? 'a setting'}` : APPLY_WHY[a.failed] ?? 'the VPN settings could not be changed'
      return finish({ ok: false, reverted: false, summary: `Nothing was changed: ${why}.`, notes }, false, { why: a.failed })
    }
    job.phase = 'checking'
    const v = await verify(a)
    if (v.ok) {
      closed(v.st)
      if (job.kind === 'provider' && !target.portForward) notes.push(`${target.label} has no port forwarding: ${NO_PORT_WARNING.toLowerCase()}`)
      return finish({ ok: true, reverted: false, summary: `The VPN now uses ${job.to}${v.st?.location ? ` (${v.st.location})` : ''}. The tunnel is up${a.port && pfWanted ? `, port ${a.port} is forwarded and qBittorrent listens on it` : ''}.`, notes }, true)
    }
    job.phase = 'reverting'
    const back = job.from ?? 'the old settings'
    if (!a.backup) return finish({ ok: false, reverted: false, summary: `${job.to} did not work (${v.why}), and the safety copy of the settings was not found, so nothing could be put back. Check the VPN panel.`, notes }, false, { why: v.why })
    const b = await run(restoreScript(a.backup, SWITCH_WAIT_S))
    const w = await verify(b)
    closed(w.st)
    return finish({
      ok: false, reverted: true,
      summary: w.ok
        ? `${job.to} did not work (${v.why}), so ${back} was put back. The tunnel is up again.`
        : `${job.to} did not work (${v.why}). ${back} was put back, but ${w.why}: use "Reconnect the tunnel" or check the Gluetun log.`,
      notes,
    }, false, { why: v.why, revertedOk: w.ok })
  }

  /** One look for the alert. Does nothing while locked (the node logins are in the vault). */
  async watchTick(): Promise<void> {
    // One look at a time: a slow look is never overlapped by the next tick.
    if (this.watching || !this.d.unlocked()) return
    this.watching = true
    try { await this.look() } finally { this.watching = false }
  }

  private async look(): Promise<void> {
    if (!this.alerts) this.alerts = (await this.d.alerts?.load().catch(() => null)) ?? emptyAlertState()
    const s = await this.status(true).catch(() => null)
    if (!s || !s.present || s.unavailable) return
    const { state, fire, clear } = alertStep(this.alerts, s.problems, this.d.now())
    const changed = JSON.stringify(state) !== JSON.stringify(this.alerts)
    this.alerts = state
    // Saved before anything is sent: a restart then neither repeats an alert nor loses its all-clear.
    if (changed) await this.d.alerts?.save(state).catch(e => this.d.log?.(`[arr-vpn] the alert state could not be saved: ${msg(e)}`))
    for (const p of fire) {
      await this.d.publish({
        type: `arr.vpn.${p.code}`, severity: 'warning', fingerprint: `arr-vpn:${p.code}`,
        title: p.code === 'down' ? 'Arr Stack: the VPN tunnel is down' : 'Arr Stack: the VPN port is not reaching qBittorrent',
        lines: [p.text, 'It has lasted more than ten minutes. The Arr Stack page has a button that fixes it.'],
        link: '/plugins/arrstack', linkLabel: 'Open the Arr Stack', where: 'Arr Stack page',
      }).catch(e => this.d.log?.(`[arr-vpn] the alert could not be sent: ${msg(e)}`))
    }
    for (const code of clear) {
      await this.d.publish({
        type: `arr.vpn.${code}`, severity: 'info', fingerprint: `arr-vpn:${code}`, resolved: true,
        title: code === 'down' ? 'Arr Stack: the VPN tunnel is back up' : 'Arr Stack: the VPN port reaches qBittorrent again',
        link: '/plugins/arrstack', linkLabel: 'Open the Arr Stack', where: 'Arr Stack page',
      }).catch(e => this.d.log?.(`[arr-vpn] the all-clear could not be sent: ${msg(e)}`))
    }
  }
}

/** The watch: a look every two minutes, the first three minutes after start. Returns the stop. */
export function startVpnWatch(svc: { watchTick(): Promise<unknown> }, log?: (m: string) => void, everyMs = 2 * 60_000, firstMs = 3 * 60_000): () => void {
  const go = () => { svc.watchTick().catch(e => log?.(`[arr-vpn] watch failed: ${msg(e)}`)) }
  const first = setTimeout(go, firstMs)
  const every = setInterval(go, everyMs)
  first.unref?.(); every.unref?.()
  return () => { clearTimeout(first); clearInterval(every) }
}
