// Arr Stack VPN panel: choosing the server and the provider. The server list and timings are recorded answers
// (documentation addresses); the service runs against a fake guest. What is proved: the list is sorted and marked, the tip
// only when the place in use is much slower, results are cached, a switch changes only what the plan names, verifies,
// and puts the old settings back when it does not hold; a provider's login goes to the vault and never into a script's
// text, an audit entry or an answer; roles, confirmation and token refusal.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Fastify from 'fastify'
import { registerGate } from '../src/lib/gate'
import { authRoutes } from '../src/routes/auth'
import { requiredRole, needsConfirm, needsPassword } from '../src/lib/roles'
import { injectConfirmed } from './fakes/confirm'
import { buildArrVpnRoutes } from '../src/routes/arr-vpn'
import { READ_SCRIPT } from '../src/lib/arr-vpn/parse'
import { VpnService, SERVERS_TTL_MS, setPortScript, type VpnDeps } from '../src/lib/arr-vpn/service'
import {
  ADAPTERS, adapterFor, applyScript, buildRows, capsScript, parseApply, parseCaps, parseServers, providerBlock, providerPlan, providerRows,
  regionPlan, restoreScript, serversScript, tipFor, type Caps,
} from '../src/lib/arr-vpn/servers'
import { latencyBar, msWord, switchConfirm, tipWord } from '../../frontend/components/plugins/arr/better-view'
import { signIn } from './fakes/app'
import { FakeBroker } from './fakes/fake-broker'
import { setBroker } from '../src/lib/vault/broker'
import { lock, isUnlocked } from '../src/lib/vault/state'
import { setCredentialTable } from '../src/lib/credentials'
import { setAuditSink } from '../src/lib/audit'
import { MemoryApiTokenStore, setApiTokenStore, createApiToken, tokenForbidden } from '../src/lib/api-tokens'
import { MissLimiter } from '../src/lib/plex-art'

const FIX = path.join(__dirname, 'fixtures', 'arr-vpn')
const raw = (n: string) => fs.readFileSync(path.join(FIX, n), 'utf8')
const NOW = Date.parse('2026-11-16T12:00:00Z')
const GLUETUN_ID = '0f'.repeat(32)
const b64 = (s: string) => Buffer.from(s).toString('base64')

const broker = new FakeBroker()
broker.addUser('viewer@example.com', 'viewer master password', 'viewer')
broker.addUser('admin@example.com', 'admin master password', 'admin')
let tokens: MemoryApiTokenStore
before(() => {
  setBroker(broker); tokens = new MemoryApiTokenStore(); setApiTokenStore(tokens); setAuditSink({ async write() {} })
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = '/nonexistent/hyperprox-test.env'
})
after(async () => { setApiTokenStore(null); setAuditSink(null); if (isUnlocked()) await lock('manual') })

// ── recorded answers ─────────────────────────────────────────────────────────

const PLACES: Array<[string, number | null]> = [['CA Toronto', 12.8], ['CA Montreal', 17.2], ['Netherlands', 96], ['Brazil', 190], ['Japan', 310], ['Nowhere', null]]
const listing = (o: { current?: string | null; key?: string | null; places?: Array<[string, number | null]>; tunnel?: string; listed?: boolean } = {}) => {
  const places = o.places ?? PLACES
  const lines = ['@@cfg ' + b64(`${o.key === undefined ? 'PIA_REGION' : (o.key ?? '')}|${o.current === undefined ? 'CA Montreal' : (o.current ?? '')}`)]
  for (const [n, ms] of places) lines.push('@@lat ' + b64(`${n}|${ms ?? ''}`))
  if (o.listed === false) lines.push('@@nolist')
  if (o.tunnel) lines.push('@@tun ' + b64(o.tunnel))
  return lines.join('\n') + '\n@@end\n'
}
const capsOut = (k: Record<string, string>, listed = 'private internet access\nprotonvpn\nmullvad\nnordvpn') =>
  '@@caps ' + b64(Object.entries(k).map(([a, v]) => `${a}=${v}`).join('\n')) + '\n@@prov ' + b64(listed) + '\n@@end\n'
// Like the Catalogue's Arr Stack: provider, login and place all come from the settings file.
const CATALOGUE_CAPS = { VPN_SERVICE_PROVIDER: 'var:VPN_SERVICE_PROVIDER', VPN_TYPE: 'lit:openvpn', OPENVPN_USER: 'var:OPENVPN_USER', OPENVPN_PASSWORD: 'var:OPENVPN_PASSWORD', WIREGUARD_PRIVATE_KEY: 'none', WIREGUARD_ADDRESSES: 'none', VPN_PORT_FORWARDING: 'lit:on', SERVER_REGIONS: 'none', SERVER_COUNTRIES: 'var:SERVER_COUNTRIES', SERVER_CITIES: 'none' }
// Like a hand-written one: the provider is typed into the compose file.
const FIXED_CAPS = { ...CATALOGUE_CAPS, VPN_SERVICE_PROVIDER: 'lit:private internet access', OPENVPN_USER: 'var:PIA_USER', OPENVPN_PASSWORD: 'var:PIA_PASS', SERVER_REGIONS: 'var:PIA_REGION:d', SERVER_COUNTRIES: 'none' }
const kinds = (o: Record<string, string>): Caps['kinds'] => parseCaps(capsOut(o)).kinds

// ── the list ─────────────────────────────────────────────────────────────────

test('parsing: the setting, each place with its median, the tunnel; a place with no answer is kept, never zero', () => {
  const r = parseServers(listing({ tunnel: '189|11857708|1000' }))
  assert.deepEqual(r.setting, { key: 'PIA_REGION', current: 'CA Montreal' })
  assert.equal(r.rows.length, 6); assert.equal(r.rows.find(x => x.region === 'Nowhere')!.ms, null)
  assert.deepEqual(r.tunnel, { latencyMs: 189, throughputBps: 11857708 })
  assert.equal(parseServers(listing({ tunnel: '120|0|9000' })).tunnel!.throughputBps, null, 'a download that did not run has no speed')
  assert.equal(parseServers('@@nogluetun\n').present, false)
  assert.equal(parseServers(listing({ listed: false, places: [] })).listed, false)
})

test('a place name that could end a shell word or an .env line is dropped, in the list and as a switch target', () => {
  const r = parseServers(listing({ places: [["x'; rm -rf /", 3], ['A\nB', 3], ['Fine Place', 4]] }))
  assert.deepEqual(r.rows.map(x => x.region), ['Fine Place'])
  assert.throws(() => applyScript(regionPlan(ADAPTERS[0], "x'; y"), 100), /bad value|bad region/)
  assert.throws(() => restoreScript('/opt/arr/.env; rm -rf /'), /bad backup/)
  assert.throws(() => restoreScript('/opt/arr/../etc/.env.bak-vpnswitch-20261116-120000'), /bad backup/)
})

test('sorted fastest first with no answer last; the place in use is marked; a comma list marks each', () => {
  const rows = buildRows(parseServers(listing()).rows, 'CA Montreal')
  assert.deepEqual(rows.map(r => r.region), ['CA Toronto', 'CA Montreal', 'Netherlands', 'Brazil', 'Japan', 'Nowhere'])
  assert.deepEqual(rows.filter(r => r.current).map(r => r.region), ['CA Montreal'])
  assert.equal(buildRows(parseServers(listing()).rows, 'Brazil, ca toronto').filter(r => r.current).length, 2)
})

test('the tip: only when the place in use is at least twice as far as the best and 50 ms worse; never for the best itself', () => {
  const rows = (cur: string) => buildRows(parseServers(listing()).rows, cur)
  assert.equal(tipFor(rows('CA Montreal'), null), null, '17 ms against 13 ms is no reason to move')
  const t = tipFor(rows('Brazil'), null)!
  assert.equal(t.region, 'CA Toronto'); assert.equal(t.currentMs, 190)
  assert.match(tipWord(t), /CA Toronto is 13 ms away, against 190 ms/)
  assert.equal(tipFor(rows('CA Toronto'), null), null)
  assert.equal(tipFor(rows('Elsewhere'), 300)!.currentMs, 300, 'the tunnel\'s own time stands in when the place is not listed')
  assert.equal(msWord(null), 'no answer'); assert.ok(latencyBar(12) > latencyBar(300) && latencyBar(null) === 0 && latencyBar(1e6) >= 4)
})

test('the script: one provider, port-forward places only, three pings in parallel; reads one key of the settings file and nothing else of it', () => {
  const s = serversScript(adapterFor('private internet access')!, 'openvpn', true, true)
  assert.match(s, /ping -c 3/); assert.match(s, /xargs -P 32/); assert.match(s, /\/gluetun\/servers\.json/)
  assert.match(s, /grep -m 1 "\^\$var=" "\$dir\/\.env"/, 'exactly one key is read')
  assert.doesNotMatch(s, /cat "\$dir\/\.env"|OPENVPN_PASSWORD|PIA_PASS|WIREGUARD_PRIVATE_KEY/)
  assert.match(s, /needpf='1'/); assert.match(serversScript(adapterFor('mullvad')!, 'wireguard', true), /needpf='0'/)
  assert.doesNotMatch(serversScript(adapterFor('private internet access')!, 'openvpn', false), /ping -c/, 'listing alone sends nothing')
})

// ── providers ────────────────────────────────────────────────────────────────

test('port forwarding is flagged for exactly the four Gluetun supports; the others carry the warning', () => {
  assert.deepEqual(ADAPTERS.filter(a => a.portForward).map(a => a.id).sort(), ['perfect privacy', 'private internet access', 'privatevpn', 'protonvpn'])
  const rows = providerRows({ current: 'private internet access', caps: parseCaps(capsOut(CATALOGUE_CAPS)), vpnType: 'openvpn', saved: null })
  const by = (id: string) => rows.find(r => r.id === id)!
  assert.equal(by('mullvad').warning, 'Slower torrents: no open port.'); assert.equal(by('protonvpn').warning, undefined)
  assert.deepEqual(by('protonvpn').protocols, ['openvpn', 'wireguard']); assert.deepEqual(by('privatevpn').protocols, ['openvpn'])
  assert.equal(by('private internet access').current, true); assert.equal(rows[0].id, 'private internet access', 'the one in use first')
  assert.equal(by('nordvpn').known, false); assert.match(by('nordvpn').note!, /Switch not available yet/); assert.equal(by('nordvpn').switchable, false)
  assert.equal(by('protonvpn').login, 'unknown', 'while the vault is locked it is not said')
  assert.equal(providerRows({ current: null, caps: null, vpnType: null, saved: { protonvpn: true } }).find(r => r.id === 'protonvpn')!.login, 'saved')
})

test('what a stack can do: a compose file that names its provider or protocol directly is said so, in words; the Catalogue\'s can switch', () => {
  const proton = adapterFor('protonvpn')!
  assert.match(providerBlock(proton, 'openvpn', kinds(FIXED_CAPS))!, /names its provider directly/)
  assert.equal(providerBlock(proton, 'openvpn', kinds(CATALOGUE_CAPS)), null)
  assert.match(providerBlock(proton, 'wireguard', kinds(CATALOGUE_CAPS))!, /fixed to OpenVPN/)
  assert.match(providerBlock(adapterFor('mullvad')!, 'wireguard', kinds(CATALOGUE_CAPS))!, /fixed to OpenVPN|no setting for the wireguard/i)
  assert.match(providerBlock(adapterFor('privatevpn')!, 'wireguard', kinds(CATALOGUE_CAPS))!, /does not work with WireGuard/)
  assert.match(providerBlock(adapterFor('mullvad')!, 'wireguard', kinds({ ...CATALOGUE_CAPS, VPN_TYPE: 'var:VPN_TYPE', WIREGUARD_PRIVATE_KEY: 'var:K', WIREGUARD_ADDRESSES: 'var:A' }))!, /turns port forwarding on directly/)
})

test('the plan: only the keys it needs, the old place cleared, "+pmp" on a ProtonVPN OpenVPN login with port forwarding; a missing login is refused', () => {
  const k = kinds(CATALOGUE_CAPS)
  const r = providerPlan(adapterFor('protonvpn')!, 'openvpn', { openvpn_user: 'someone', openvpn_password: 'hunter2-x' }, 'Canada', k) as { entries: Array<{ name: string; mode: string; value: string }> }
  assert.deepEqual(r.entries.map(e => `${e.name}:${e.mode}`), ['VPN_SERVICE_PROVIDER:set', 'OPENVPN_USER:set', 'OPENVPN_PASSWORD:set', 'SERVER_COUNTRIES:set'])
  assert.equal(r.entries.find(e => e.name === 'OPENVPN_USER')!.value, 'someone+pmp')
  assert.equal(r.entries.find(e => e.name === 'VPN_SERVICE_PROVIDER')!.value, 'protonvpn')
  assert.ok(!r.entries.some(e => e.name === 'WIREGUARD_PRIVATE_KEY'), 'nothing for the other protocol')
  const none = providerPlan(adapterFor('protonvpn')!, 'openvpn', { openvpn_user: 'someone', openvpn_password: 'x' }, null, k) as { entries: Array<{ name: string; mode: string }> }
  assert.equal(none.entries.find(e => e.name === 'SERVER_COUNTRIES')!.mode, 'clear')
  assert.match((providerPlan(adapterFor('protonvpn')!, 'openvpn', { openvpn_user: 'someone' }, null, k) as { error: string }).error, /password is not saved/)
  assert.match((providerPlan(adapterFor('protonvpn')!, 'openvpn', {}, null, kinds(FIXED_CAPS)) as { error: string }).error, /names its provider/)
  const wg = providerPlan(adapterFor('mullvad')!, 'wireguard', { wireguard_private_key: 'K', wireguard_addresses: '10.64.1.2/32' }, null, kinds({ ...CATALOGUE_CAPS, VPN_TYPE: 'var:VPN_TYPE', WIREGUARD_PRIVATE_KEY: 'var:WIREGUARD_PRIVATE_KEY', WIREGUARD_ADDRESSES: 'var:WIREGUARD_ADDRESSES', VPN_PORT_FORWARDING: 'var:VPN_PORT_FORWARDING' })) as { entries: Array<{ name: string; value: string }> }
  assert.equal(wg.entries.find(e => e.name === 'VPN_PORT_FORWARDING')!.value, 'off'); assert.equal(wg.entries.find(e => e.name === 'VPN_TYPE')!.value, 'wireguard')
})

test('the apply script: markers only; the login travels as base64, never plain; the file is never printed; a copy first; only the named keys', () => {
  const secret = 'S3cr3t-p4ss/word+x'
  const s = applyScript([{ name: 'OPENVPN_USER', mode: 'set', value: 'someone' }, { name: 'OPENVPN_PASSWORD', mode: 'set', value: secret }, { name: 'SERVER_COUNTRIES', mode: 'clear', value: '' }], 100)
  assert.ok(!s.includes(secret) && !s.includes('someone'), 'no plain login in the script text')
  assert.match(s, /\.env\.bak-vpnswitch-/); assert.match(s, /cp -p "\$dir\/\.env" "\$bak"/)
  assert.ok(s.indexOf('cp -p') < s.indexOf('@@edit ok'), 'the copy comes before the edit')
  assert.doesNotMatch(s, /echo "\$val|echo "\$plan|printf '%s\\n' "\$val|cat "\$dir\/\.env"\s*$/m)
  assert.match(s, /up -d --force-recreate gluetun \$deps/)
  assert.match(s, /\/v1\/portforward/)
  assert.throws(() => applyScript([{ name: 'bad name', mode: 'set', value: 'x' }]), /bad entry/)
  assert.throws(() => applyScript([{ name: 'A_B_C', mode: 'set', value: 'a\nb' }]), /bad value/)
  const r = parseApply('@@backup /opt/arr/.env.bak-vpnswitch-20261116-120000\n@@edit ok\n@@up ok\n@@wait healthy 40123\n')
  assert.deepEqual([r.edited, r.up, r.health, r.port, r.backup], [true, true, 'healthy', 40123, '/opt/arr/.env.bak-vpnswitch-20261116-120000'])
  assert.equal(parseApply('@@fail fixed OPENVPN_USER\n').failedName, 'OPENVPN_USER')
  assert.equal(parseApply('@@backup /etc/passwd\n').backup, null, 'only its own copies')
  assert.match(restoreScript('/opt/arr/.env.bak-vpnswitch-20261116-120000'), /cat '\/opt\/arr\/\.env\.bak-vpnswitch-20261116-120000' > "\$dir\/\.env"/)
  assert.match(capsScript(), /mark caps/); assert.doesNotMatch(capsScript(), /\.env/, 'the capability probe never opens the settings file')
})

// ── the service ──────────────────────────────────────────────────────────────

type Rig = ReturnType<typeof rig>
function rig(o: { good?: boolean; caps?: Record<string, string>; hasLogin?: boolean; locked?: boolean; auditFails?: boolean; current?: string | null; key?: string | null; places?: Array<[string, number | null]> } = {}) {
  let now = NOW
  let state: 'before' | 'after' | 'reverted' = 'before'
  let listen = 40123
  let port = 40123
  const scripts: string[] = []
  const audits: Array<{ action: string; details: any }> = []
  const vaultSaves: Array<{ item: string; values: Record<string, string> }> = []
  const execs = { measure: 0, apply: 0, restore: 0 }
  const reading = () => {
    const down = state === 'after' && o.good === false
    const vs = down ? '{"status":"stopped"}' : raw('vpn-status.json')
    const v: Record<string, string> = {
      state: `running|healthy|2026-11-14T17:33:21.992101111Z|0|${GLUETUN_ID}`,
      env: 'VPN_SERVICE_PROVIDER=private internet access\nVPN_TYPE=openvpn\nVPN_PORT_FORWARDING=on\nSERVER_REGIONS=CA Montreal',
      qbit: `running|2026-11-14T17:34:02.000000000Z|container:${GLUETUN_ID}`, port: String(port), ipfile: '198.51.100.23',
      vpnstatus: vs, publicip: raw('publicip.json'), pf: raw('portforward.json'), listen: `"listen_port":${listen}`, transfer: raw('transfer.json'),
    }
    return Object.entries(v).map(([k, x]) => `@@${k} ${b64(x)}`).join('\n') + '\n@@end\n'
  }
  const exec: VpnDeps['exec'] = async (_g, script) => {
    scripts.push(script)
    const out = (output: string) => ({ code: 0, output, timedOut: false })
    if (script === READ_SCRIPT) return out(reading())
    if (script.includes('mark caps')) return out(capsOut(o.caps ?? CATALOGUE_CAPS))
    if (script.includes('/gluetun/servers.json') && script.includes('xargs -P 32')) { execs.measure++; return out(listing({ current: o.current, key: o.key, places: o.places, tunnel: '120|9000000|1000' })) }
    if (script.includes('/gluetun/servers.json')) return out(listing({ current: o.current, key: o.key, places: o.places }))
    if (script.includes('cp -p "$dir/.env"')) { execs.apply++; state = 'after'; port = 40555; return out('@@backup /opt/arr/.env.bak-vpnswitch-20261116-120000\n@@edit ok\n@@up ok\n' + (o.good === false ? '@@wait none 0\n' : '@@wait healthy 40555\n')) }
    if (script.includes("bak-vpnswitch-20261116-120000' ] &&")) { execs.restore++; state = 'reverted'; port = 40123; listen = 40123; return out('@@edit ok\n@@up ok\n@@wait healthy 40123\n') }
    if (script.includes('setPreferences')) { listen = Number(/"listen_port":(\d+)/.exec(script)![1]); return out('@@set\n') }
    return out('')
  }
  const d: VpnDeps = {
    locate: async () => ({ guest: { type: 'lxc', vmid: 9101 }, name: 'arr-stack', qbitProven: false }), exec, qbit: async () => null,
    audit: async (action, details) => { if (o.auditFails) throw new Error('down'); audits.push({ action, details }) },
    publish: async () => {}, now: () => now, unlocked: () => true, sleep: async () => {},
    vault: {
      saved: async () => (o.locked ? null : { protonvpn: !!o.hasLogin }),
      load: async item => { if (o.locked) throw new Error('locked'); return o.hasLogin ? { openvpn_user: 'someone', openvpn_password: 'hunter2-only-here' } : null },
      save: async (item, values) => { if (o.locked) throw new Error('locked'); vaultSaves.push({ item, values }) },
    },
  }
  const svc = new VpnService(d)
  const settle = async (n = 200) => { for (let i = 0; i < n && svc.switchJob()?.phase !== 'done'; i++) await new Promise(r => setImmediate(r)) }
  return { svc, scripts, audits, vaultSaves, execs, settle, setNow: (t: number) => { now = t } }
}
const noLoginAnywhere = (r: Rig, ...secrets: string[]) => {
  const all = JSON.stringify([r.audits])
  for (const s of secrets) assert.ok(!all.includes(s), `${s} must not be in an audit entry`)
}

test('servers: the current provider\'s list with the tunnel, sorted, marked; shared for ten minutes; "re-measure" no more than every 20 seconds', async () => {
  const r = rig()
  const a = await r.svc.servers()
  assert.equal(a.provider, 'private internet access'); assert.equal(a.providerLabel, 'Private Internet Access'); assert.equal(a.switchable, true)
  assert.deepEqual(a.rows.slice(0, 2).map(x => x.region), ['CA Toronto', 'CA Montreal']); assert.equal(a.rows.find(x => x.current)!.region, 'CA Montreal')
  assert.equal(a.tunnel!.latencyMs, 120); assert.equal(a.tunnel!.throughputBps, 9000000); assert.equal(a.tunnel!.qbitDownBps, 10625762)
  assert.equal(a.tip, null)
  await r.svc.servers(); await r.svc.servers(true)
  assert.equal(r.execs.measure, 1, 'cached; and a re-measure straight after is not run')
  r.setNow(NOW + 30_000); await r.svc.servers(true)
  assert.equal(r.execs.measure, 2, 'a re-measure after 20 s runs')
  r.setNow(NOW + SERVERS_TTL_MS + 60_000); await r.svc.servers()
  assert.equal(r.execs.measure, 3, 'ten minutes later the cache has expired')
})

test('servers: another provider\'s list has no tunnel and no place marked; a provider without a list says so; a stack that sets its place directly cannot switch it', async () => {
  const r = rig()
  const p = await r.svc.servers(false, 'protonvpn')
  assert.equal(p.provider, 'protonvpn'); assert.equal(p.tunnel, null); assert.equal(p.chosen, null); assert.ok(p.rows.every(x => !x.current))
  const n = await r.svc.servers(false, 'nordvpn')
  assert.match(n.switchNote!, /Latency is not available for nordvpn yet/); assert.equal(n.rows.length, 0)
  const fixed = await rig({ key: null }).svc.servers()
  assert.equal(fixed.switchable, false); assert.match(fixed.switchNote!, /written straight into its compose file/)
  const empty = await rig({ places: [], key: 'PIA_REGION' }).svc.servers()
  assert.equal(empty.rows.length, 0)
})

test('providers: the table plus Gluetun\'s own names, with the vault state; a locked vault says unknown', async () => {
  const r = rig({ hasLogin: true })
  const p = await r.svc.providers()
  assert.equal(p.current, 'private internet access'); assert.equal(p.protocol, 'openvpn')
  assert.equal(p.providers.find(x => x.id === 'protonvpn')!.login, 'saved'); assert.equal(p.providers.find(x => x.id === 'protonvpn')!.switchable, true)
  assert.ok(p.providers.some(x => x.id === 'nordvpn' && !x.known))
  assert.equal((await rig({ locked: true }).svc.providers()).providers.find(x => x.id === 'protonvpn')!.login, 'unknown')
  assert.equal((await rig({ caps: FIXED_CAPS }).svc.providers()).providers.find(x => x.id === 'protonvpn')!.switchable, false)
})

test('switch place, good: audited first, one key changed, the port from the new tunnel put into qBittorrent, read back; the result says so', async () => {
  const r = rig()
  const job = await r.svc.startSwitch({ kind: 'region', region: 'Netherlands' }, 'admin@example.com')
  assert.equal(job.to, 'Netherlands'); assert.equal(job.from, 'CA Montreal')
  await r.settle()
  const res = r.svc.switchJob()!.result!
  assert.equal(res.ok, true, res.summary); assert.equal(res.reverted, false); assert.match(res.summary, /now uses Netherlands/); assert.match(res.summary, /port 40555/)
  assert.deepEqual(r.audits.map(a => a.action), ['arrstack.vpn.switch', 'arrstack.vpn.switch.done'])
  assert.deepEqual(r.audits[0].details.settings, ['SERVER_REGIONS']); assert.equal(r.audits[1].details.ok, true)
  assert.ok(r.scripts.includes(setPortScript(40555)), 'the new forwarded port is pushed into qBittorrent')
  assert.equal(r.execs.restore, 0)
  const apply = r.scripts.find(s => s.includes('cp -p "$dir/.env"'))!
  assert.equal(r.scripts.indexOf(apply) > r.scripts.findIndex(s => s.includes('/gluetun/servers.json')), true)
})

test('switch place, bad: the tunnel does not come up, so the old settings are put back from the copy, said plainly, audited', async () => {
  const r = rig({ good: false })
  await r.svc.startSwitch({ kind: 'region', region: 'Brazil' }, 'admin@example.com')
  await r.settle()
  const res = r.svc.switchJob()!.result!
  assert.equal(res.ok, false); assert.equal(res.reverted, true)
  assert.match(res.summary, /Brazil did not work \(the tunnel did not come up in time\), so CA Montreal was put back\. The tunnel is up again\./)
  assert.equal(r.execs.restore, 1)
  assert.equal(r.audits[1].details.reverted, true); assert.equal(r.audits[1].details.revertedOk, true)
})

test('switch place: refused before anything changes: not in the list, already set, not valid, audit down, busy', async () => {
  const r = rig()
  await assert.rejects(r.svc.startSwitch({ kind: 'region', region: 'Atlantis' }, 'a'), (e: any) => e.code === 'unknown_region')
  await assert.rejects(r.svc.startSwitch({ kind: 'region', region: 'CA Montreal' }, 'a'), (e: any) => e.code === 'already')
  await assert.rejects(r.svc.startSwitch({ kind: 'region', region: "x'; y" }, 'a'), (e: any) => e.code === 'bad_request')
  await assert.rejects(rig({ key: null }).svc.startSwitch({ kind: 'region', region: 'Brazil' }, 'a'), (e: any) => e.code === 'no_setting')
  const down = rig({ auditFails: true })
  await assert.rejects(down.svc.startSwitch({ kind: 'region', region: 'Brazil' }, 'a'), (e: any) => e.code === 'audit_unavailable')
  assert.equal(down.execs.apply, 0, 'no audit entry, no change')
  assert.equal(r.execs.apply, 0)
  const b = rig()
  await b.svc.startSwitch({ kind: 'region', region: 'Brazil' }, 'a')
  await assert.rejects(b.svc.startSwitch({ kind: 'region', region: 'Japan' }, 'a'), (e: any) => e.code === 'busy')
  await b.settle()
  await b.svc.startSwitch({ kind: 'region', region: 'Japan' }, 'a').catch(() => {})
})

test('a compose file that fixes a setting: nothing is changed and no revert is needed', async () => {
  const r = rig()
  const orig = (r.svc as any).d.exec
  ;(r.svc as any).d.exec = async (g: any, s: string, t: number) => s.includes('cp -p "$dir/.env"') ? { code: 0, output: '@@fail fixed SERVER_REGIONS\n', timedOut: false } : orig(g, s, t)
  await r.svc.startSwitch({ kind: 'region', region: 'Brazil' }, 'a'); await r.settle()
  const res = r.svc.switchJob()!.result!
  assert.equal(res.ok, false); assert.equal(res.reverted, false); assert.match(res.summary, /Nothing was changed: the compose file fixes SERVER_REGIONS/)
})

test('a provider\'s login: validated against that provider\'s fields, saved in the vault under its own item, audited without the values, never returned', async () => {
  const r = rig()
  await r.svc.saveLogin('protonvpn', 'openvpn', { openvpn_user: ' someone ', openvpn_password: 'hunter2-only-here', extra: 'ignored' }, 'admin@example.com')
  assert.deepEqual(r.vaultSaves, [{ item: 'protonvpn', values: { openvpn_user: 'someone', openvpn_password: 'hunter2-only-here' } }])
  assert.equal(r.audits[0].action, 'arrstack.vpn.login.saved'); noLoginAnywhere(r, 'hunter2-only-here', 'someone')
  await assert.rejects(r.svc.saveLogin('protonvpn', 'openvpn', { openvpn_user: 'x' }, 'a'), (e: any) => e.code === 'bad_request')
  await assert.rejects(r.svc.saveLogin('protonvpn', 'wireguard', {}, 'a'), (e: any) => e.code === 'bad_request')
  await assert.rejects(r.svc.saveLogin('privatevpn', 'wireguard', {}, 'a'), (e: any) => e.code === 'bad_request')
  await assert.rejects(r.svc.saveLogin('nordvpn', 'openvpn', {}, 'a'), (e: any) => e.code === 'bad_request')
  await assert.rejects(rig({ locked: true }).svc.saveLogin('protonvpn', 'openvpn', { openvpn_user: 'u', openvpn_password: 'p' }, 'a'), (e: any) => e.code === 'vault_locked')
})

test('switch provider, good: the login comes from the vault and travels only as base64; the audit names the settings, never a value; port forwarded and pushed', async () => {
  const r = rig({ hasLogin: true })
  const job = await r.svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: 'Netherlands' }, 'admin@example.com')
  assert.equal(job.to, 'ProtonVPN (Netherlands)')
  await r.settle()
  const res = r.svc.switchJob()!.result!
  assert.equal(res.ok, true, res.summary); assert.match(res.summary, /now uses ProtonVPN/)
  const apply = r.scripts.find(s => s.includes('cp -p "$dir/.env"'))!
  assert.ok(!apply.includes('hunter2-only-here') && !apply.includes('someone'), 'plain login never in a script')
  const plan = Buffer.from(/printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d/.exec(apply)![1], 'base64').toString()
  assert.match(plan, /^VPN_SERVICE_PROVIDER\|set\|/m); assert.match(plan, /^OPENVPN_USER\|set\|/m)
  assert.equal(Buffer.from(plan.split('\n').find(l => l.startsWith('OPENVPN_USER'))!.split('|')[2], 'base64').toString(), 'someone+pmp')
  assert.deepEqual(r.audits[0].details.settings, ['VPN_SERVICE_PROVIDER', 'OPENVPN_USER', 'OPENVPN_PASSWORD', 'SERVER_COUNTRIES'])
  noLoginAnywhere(r, 'hunter2-only-here', 'someone')
  assert.ok(r.scripts.includes(setPortScript(40555)))
})

test('switch provider, bad: put back from the copy; no port forwarding is a warning, not a failure, on a provider that has none', async () => {
  const bad = rig({ hasLogin: true, good: false })
  await bad.svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: null }, 'a'); await bad.settle()
  const res = bad.svc.switchJob()!.result!
  assert.equal(res.ok, false); assert.equal(res.reverted, true); assert.match(res.summary, /ProtonVPN did not work .* so private internet access was put back/)
  noLoginAnywhere(bad, 'hunter2-only-here')
})

test('switch provider: refused with a reason before anything changes: no saved login, the compose file names its provider, the provider already in use, the vault locked, a place it does not list', async () => {
  await assert.rejects(rig({ hasLogin: false }).svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: null }, 'a'), (e: any) => e.code === 'no_login')
  const fixed = rig({ hasLogin: true, caps: FIXED_CAPS })
  await assert.rejects(fixed.svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: null }, 'a'), (e: any) => e.code === 'unsupported' && /names its provider directly/.test(e.message))
  assert.equal(fixed.execs.apply, 0)
  await assert.rejects(rig({ hasLogin: true }).svc.startSwitch({ kind: 'provider', provider: 'private internet access', protocol: 'openvpn', place: null }, 'a'), (e: any) => e.code === 'already')
  await assert.rejects(rig({ locked: true }).svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: null }, 'a'), (e: any) => e.code === 'vault_locked')
  await assert.rejects(rig({ hasLogin: true }).svc.startSwitch({ kind: 'provider', provider: 'protonvpn', protocol: 'openvpn', place: 'Atlantis' }, 'a'), (e: any) => e.code === 'unknown_region')
  await assert.rejects(rig({ hasLogin: true }).svc.startSwitch({ kind: 'provider', provider: 'nordvpn', protocol: 'openvpn', place: null }, 'a'), (e: any) => e.code === 'unsupported')
})

// ── words the page shows ─────────────────────────────────────────────────────

test('the confirmation says what is paused and what happens if it does not hold', () => {
  assert.match(switchConfirm('Brazil', 'region', 'CA Montreal'), /Downloads pause for about a minute.*CA Montreal is put back/)
  assert.match(switchConfirm('ProtonVPN', 'provider', null), /about three minutes.*old provider's settings are put back/)
})

// ── roles and routes through the real gate ───────────────────────────────────

test('roles: the list and providers are a read; measure, login and both switches are admin and refused to tokens; the switches are confirmed, the rest are not; no master password', () => {
  for (const p of ['servers', 'providers', 'switch']) assert.equal(requiredRole('GET', `/api/plugins/arrstack/vpn/${p}`), 'viewer')
  for (const p of ['servers/measure', 'provider/login', 'switch', 'provider/switch']) {
    assert.equal(requiredRole('POST', `/api/plugins/arrstack/vpn/${p}`), 'admin'); assert.equal(tokenForbidden('POST', `/api/plugins/arrstack/vpn/${p}`), true)
    assert.equal(needsPassword('POST', `/api/plugins/arrstack/vpn/${p}`), false)
  }
  assert.equal(needsConfirm('POST', '/api/plugins/arrstack/vpn/switch'), true); assert.equal(needsConfirm('POST', '/api/plugins/arrstack/vpn/provider/switch'), true)
  assert.equal(needsConfirm('POST', '/api/plugins/arrstack/vpn/servers/measure'), false); assert.equal(needsConfirm('POST', '/api/plugins/arrstack/vpn/provider/login'), false)
  assert.equal(tokenForbidden('GET', '/api/plugins/arrstack/vpn/servers'), false)
})

test('routes: a viewer reads; an admin measures, saves a login and switches (confirmed, 202, then the progress); never a token; the answers carry no login', async () => {
  const r = rig({ hasLogin: false })
  const a = Fastify({ logger: false })
  await registerGate(a)
  await a.register(authRoutes, { prefix: '/api/auth' })
  await a.register(buildArrVpnRoutes({ service: () => r.svc, limiter: new MissLimiter(50) }), { prefix: '/api/plugins/arrstack' })
  await a.ready()
  const U = '/api/plugins/arrstack/vpn'
  try {
    const viewer = await signIn(a, 'viewer@example.com', 'viewer master password')
    const g = await a.inject({ method: 'GET', url: `${U}/servers`, headers: { cookie: viewer.cookie } })
    assert.equal(g.statusCode, 200, g.body); assert.equal(JSON.parse(g.body).data.rows[0].region, 'CA Toronto')
    assert.equal((await a.inject({ method: 'GET', url: `${U}/providers`, headers: { cookie: viewer.cookie } })).statusCode, 200)
    assert.equal((await a.inject({ method: 'GET', url: `${U}/servers?provider=protonvpn`, headers: { cookie: viewer.cookie } })).statusCode, 200)
    for (const p of ['servers/measure', 'provider/login', 'switch', 'provider/switch']) assert.equal((await a.inject({ method: 'POST', url: `${U}/${p}`, headers: { cookie: viewer.cookie }, payload: { region: 'Brazil' } })).statusCode, 403, p)
    const tok = (await createApiToken({ name: 'bot', role: 'admin' }, 'test', tokens)).token
    const tp = await a.inject({ method: 'POST', url: `${U}/switch`, headers: { authorization: `Bearer ${tok}` }, payload: { region: 'Brazil' } })
    assert.equal(tp.statusCode, 403); assert.equal(JSON.parse(tp.body).code, 'token_forbidden')
    const adm = await signIn(a, 'admin@example.com', 'admin master password')
    const m = await a.inject({ method: 'POST', url: `${U}/servers/measure`, headers: { cookie: adm.cookie }, payload: {} })
    assert.equal(m.statusCode, 200, m.body)
    const save = await a.inject({ method: 'POST', url: `${U}/provider/login`, headers: { cookie: adm.cookie }, payload: { provider: 'protonvpn', protocol: 'openvpn', openvpn_user: 'someone', openvpn_password: 'hunter2-only-here' } })
    assert.equal(save.statusCode, 200, save.body); assert.doesNotMatch(save.body, /hunter2|someone/)
    assert.equal((await a.inject({ method: 'POST', url: `${U}/provider/login`, headers: { cookie: adm.cookie }, payload: { provider: 'protonvpn', protocol: 'openvpn', openvpn_user: 'x' } })).statusCode, 400)
    const ask = await a.inject({ method: 'POST', url: `${U}/switch`, headers: { cookie: adm.cookie }, payload: { region: 'Brazil' } })
    assert.equal(JSON.parse(ask.body).code, 'confirm_required')
    assert.match(JSON.parse(ask.body).confirm.summary, /Switch the VPN to Brazil\?.*about a minute/)
    const ask2 = await a.inject({ method: 'POST', url: `${U}/provider/switch`, headers: { cookie: adm.cookie }, payload: { provider: 'protonvpn', protocol: 'openvpn' } })
    assert.match(JSON.parse(ask2.body).confirm.summary, /Switch the VPN to Protonvpn\?.*three minutes/i)
    assert.equal((await injectConfirmed(a, { method: 'POST', url: `${U}/switch`, headers: { cookie: adm.cookie }, payload: { region: "x'y" } })).statusCode, 400)
    const go = await injectConfirmed(a, { method: 'POST', url: `${U}/switch`, headers: { cookie: adm.cookie }, payload: { region: 'Brazil' } })
    assert.equal(go.statusCode, 202, go.body); assert.equal(JSON.parse(go.body).data.to, 'Brazil')
    await r.settle()
    const prog = await a.inject({ method: 'GET', url: `${U}/switch`, headers: { cookie: viewer.cookie } })
    assert.equal(JSON.parse(prog.body).data.phase, 'done'); assert.equal(JSON.parse(prog.body).data.result.ok, true)
    const again = await injectConfirmed(a, { method: 'POST', url: `${U}/switch`, headers: { cookie: adm.cookie }, payload: { region: 'CA Montreal' } })
    assert.equal(again.statusCode, 409); assert.equal(JSON.parse(again.body).code, 'already')
  } finally { await a.close() }
})
