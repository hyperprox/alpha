// The Arr Stack's "Find a better copy" and VPN pieces, rendered to HTML: a release card per verdict (the profile takes
// it, only the slow download objects, refused with its reason and no button), the slow flag, what was left out, the
// confirm wording, and the VPN panel (tunnel, ports side by side, the address hidden from viewers, a fix button per
// problem for admins only). All titles and addresses are made up.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import "./css-stub"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { BetterCard, BetterList, FoundRow } from '../components/plugins/arr/BetterCopy'
import { VpnView } from '../components/plugins/arr/Vpn'
import { ProviderForm, ProvidersView, ServersView } from '../components/plugins/arr/VpnServers'
import { betterConfirm, betterHidden, betterSummary, fixConfirm, portWord, queueTarget, type BetterAnswer, type BetterRelease, type ProviderList, type ProviderRow, type ServerList, type VpnStatus } from '../components/plugins/arr/better-view'

const noop = () => {}
const rel = (o: Partial<BetterRelease> = {}): BetterRelease => ({
  id: 'a'.repeat(24), title: 'Paper.Lanterns.2011.1080p.BluRay.x265-GRPA', quality: 'Bluray-1080p', resolution: 1080, source: 'BluRay', codec: 'HEVC',
  size: 5.1 * 1024 ** 3, protocol: 'torrent', seeders: 42, peers: 3, ageDays: 40, grabs: null, indexer: 'Indexer A', languages: ['English'],
  approved: true, reasons: [], slow: false, verdict: 'ok', ...o,
})
const answer = (o: Partial<BetterAnswer> = {}): BetterAnswer => ({
  rows: [rel()], found: 10, accepted: 2, hidden: { av1: 1, threeD: 1, hfr: 0, zeroSeed: 1, executable: 1 },
  target: 'radarr:7', label: 'Paper Lanterns (2011)', have: 'WEBDL-1080p', swap: null,
  searchedAt: '2026-11-16T12:00:00Z', reused: false, nextSearchAt: '2026-11-16T12:10:00Z', ...o,
})
const vpn = (o: Partial<VpnStatus> = {}): VpnStatus => ({
  present: true, guest: 'arr-stack', tunnel: 'up', health: 'healthy', provider: 'example vpn', vpnType: 'WireGuard', location: 'Amsterdam, North Holland, Netherlands',
  chosen: 'Netherlands', publicIp: '198.51.100.23', portForwarding: true, forwardedPort: 40123, listenPort: 40123, portMatch: 'ok',
  downBps: 10_625_762, upBps: 1_722_791, connection: 'connected', startedAt: '2026-11-14T17:33:21Z', uptimeSec: 152_000, problems: [], readAt: '2026-11-16T12:00:00Z', ...o,
})

test('a release the profile takes: the quality big, the swarm, one button', () => {
  const html = renderToStaticMarkup(<BetterCard r={rel()} canGrab onGrab={noop} />)
  assert.match(html, /1080p/); assert.match(html, /BluRay · HEVC/); assert.match(html, /Your profile accepts it/); assert.match(html, /42 seeders · 3 peers/)
  assert.match(html, /Get this one/); assert.ok(!/Slow/.test(html))
  const slow = renderToStaticMarkup(<BetterCard r={rel({ seeders: 2, slow: true })} canGrab onGrab={noop} />)
  assert.match(slow, /Slow: 2 seeds/)
})

test('refused: its reason, the arr\'s own words under Details, and a secondary "Download anyway"; never offered: why, and no button; only-the-slow-one: "Grab anyway"; a viewer sees no button at all', () => {
  const refused = renderToStaticMarkup(<BetterCard r={rel({ approved: false, verdict: 'refused', group: 'mild', reasons: ['Smaller than your size limit (likely a poor copy)'], rawReasons: ['WEBDL-1080p is smaller than minimum allowed 1.2 GB'], why: 'Radarr refuses it: Smaller than your size limit (likely a poor copy).' })} canGrab onGrab={noop} />)
  assert.match(refused, /Refused/); assert.match(refused, /Smaller than your size limit/)
  assert.match(refused, /<details[^>]*><summary>Details<\/summary><ul><li>WEBDL-1080p is smaller than minimum allowed 1\.2 GB<\/li>/)
  assert.equal((refused.match(/<button/g) ?? []).length, 1); assert.match(refused, /<button type="button" class="anyway">Download anyway<\/button>/, 'secondary warning style, not the main button')
  const never = renderToStaticMarkup(<BetterCard r={rel({ approved: false, verdict: 'never', group: 'never', why: "Not offered: A raw disc copy most players can't play.", rawReasons: [] })} canGrab onGrab={noop} />)
  assert.match(never, /Not offered/); assert.match(never, /raw disc copy most players can(&#x27;|')t play/); assert.ok(!/<button/.test(never)); assert.ok(!/<details/.test(never))
  const queued = renderToStaticMarkup(<BetterCard r={rel({ approved: false, verdict: 'refused', group: 'queue', why: 'Something as good is already downloading.' })} canGrab onGrab={noop} />)
  assert.match(queued, /Refused: already downloading/); assert.match(queued, /Download anyway/)
  const anyway = renderToStaticMarkup(<BetterCard r={rel({ approved: false, verdict: 'anyway', why: 'Only refused because the slow download is still in the queue; swapping it out resolves that.' })} canGrab onGrab={noop} />)
  assert.match(anyway, /Grab anyway/); assert.match(anyway, /Only refused because of the slow one/)
  assert.ok(!/<button/.test(renderToStaticMarkup(<BetterCard r={rel()} canGrab={false} onGrab={noop} />)))
})

test('the list: what you have, what was found, what was left out, and that nothing is deleted', () => {
  const html = renderToStaticMarkup(<BetterList a={answer()} app="radarr" canGrab onGrab={noop} />)
  assert.match(html, /You have/); assert.match(html, /WEBDL-1080p/)
  assert.match(html, /10 found, 2 your profile accepts/, 'an older answer without groups still reads')
  assert.match(html, /4 left out: 1 AV1, 1 3D, 1 with a program file, 1 with no seeders\. These are never offered\./)
  assert.match(html, /No file in your library is deleted/)
  const swap = renderToStaticMarkup(<BetterList a={answer({ swap: { name: 'Paper.Lanterns.2011.1080p.WEB-DL-SLOW' } })} app="radarr" canGrab onGrab={noop} />)
  assert.match(swap, /Replacing/); assert.match(swap, /WEB-DL-SLOW/)
  assert.equal(betterHidden({ av1: 0, threeD: 0, hfr: 0, zeroSeed: 0, executable: 0 }), null)
})

test('the summary line: every group, mildest first', () => {
  const groups = { accepted: 0, queue: 222, mild: 4, refused: 1, never: 3 }
  assert.equal(betterSummary({ found: 230, accepted: 0, groups, swap: null, hidden: { av1: 0, threeD: 0, hfr: 0, zeroSeed: 0, executable: 0 } }),
    '230 found: 0 accepted, 222 only refused because something is already downloading, 4 refused for a size, seeder, subtitle or custom format reason, 1 refused for other reasons, 3 never offered.')
  assert.match(betterSummary({ found: 230, accepted: 0, groups, swap: { name: 'x' }, hidden: { av1: 1, threeD: 0, hfr: 0, zeroSeed: 2, executable: 0 } }), /222 only refused because the slow one is still downloading.*6 never offered\.$/)
  assert.equal(betterSummary({ found: 0, accepted: 0, groups, swap: null, hidden: { av1: 0, threeD: 0, hfr: 0, zeroSeed: 0, executable: 0 } }), 'No release found at all on your indexers.')
  const html = renderToStaticMarkup(<BetterList a={answer({ groups: { accepted: 2, queue: 1, mild: 0, refused: 0, never: 0 } })} app="radarr" canGrab onGrab={noop} />)
  assert.match(html, /10 found: 2 accepted, 1 only refused because something is already downloading, 4 never offered\./)
})

test('download anyway: the confirm names the arr and its reasons in plain words', () => {
  const r = rel({ approved: false, verdict: 'refused', reasons: ['Smaller than your size limit (likely a poor copy)', 'Tagged low quality by your custom formats (LQ)', 'Something as good is already downloading'] })
  const t = betterConfirm(r, { label: 'Paper Lanterns (2011)', have: null, swap: null }, 'radarr')
  assert.match(t, /^Radarr refuses this because: smaller than your size limit \(likely a poor copy\); tagged low quality by your custom formats \(LQ\); something as good is already downloading\. Download it anyway\?/)
  const sw = betterConfirm(r, { label: 'Paper Lanterns (2011)', have: null, swap: { name: 'Old.Slow.Copy' } }, 'radarr')
  assert.doesNotMatch(sw, /already downloading/, 'in a swap, the queued one is what the swap resolves')
  assert.match(sw, /the slow download \(Old\.Slow\.Copy\) is removed and blocklisted/)
  const second = betterConfirm(rel({ approved: false, verdict: 'refused', group: 'queue', reasons: ['Something as good is already downloading'] }), { label: 'x', have: null, swap: null }, 'radarr')
  assert.match(second, /This starts a second download alongside the one already downloading\. To replace it, use Find a faster copy\./)
  assert.doesNotMatch(t, /second download/, 'only for a queue-only refusal')
})

test('the confirm says what happens: the top of the queue, the swap, grab anyway, what stays, slow', () => {
  const t = betterConfirm(rel({ verdict: 'anyway', slow: true, seeders: 2 }), { label: 'Paper Lanterns (2011)', have: 'WEBDL-1080p', swap: { name: 'Old.Slow.Copy' } }, 'radarr')
  assert.match(t, /move it to the top of qBittorrent's queue/)
  assert.match(t, /the slow download \(Old\.Slow\.Copy\) is removed and blocklisted/)
  assert.match(t, /Radarr only objects because the slow download is still queued; this grabs it anyway/)
  assert.match(t, /What you have now \(WEBDL-1080p\) stays until Radarr imports the new copy/)
  assert.match(t, /few seeders/)
  assert.doesNotMatch(betterConfirm(rel(), { label: 'x', have: null, swap: null }, 'sonarr'), /removed|anyway|stays|few seeders/)
})

test('queue downloads are searched by their download id only', () => {
  assert.equal(queueTarget('radarr', `d:${'a'.repeat(40)}`), `queue:radarr:d:${'a'.repeat(40)}`)
  assert.equal(queueTarget('radarr', 'i:12'), null); assert.equal(queueTarget('sonarr', 'n:0'), null)
})

test('a found item: what is on disk and the button', () => {
  const html = renderToStaticMarkup(<FoundRow f={{ target: 'radarr:7', title: 'Paper Lanterns', detail: '2011', have: 'WEBDL-1080p' }} onPick={noop} />)
  assert.match(html, /Paper Lanterns/); assert.match(html, /2011 · WEBDL-1080p/); assert.match(html, /Find a better copy/)
})

test('the VPN panel: where it comes out, the ports side by side, speeds and uptime', () => {
  const html = renderToStaticMarkup(<VpnView v={vpn()} canAct onFix={noop} />)
  assert.match(html, /Amsterdam, North Holland, Netherlands/); assert.match(html, /Tunnel up/); assert.match(html, /Public address 198\.51\.100\.23/)
  assert.match(html, /VPN forwards<\/span><b>40123/); assert.match(html, /qBittorrent listens<\/span><b>40123/)
  assert.match(html, /data-match="ok"/); assert.match(html, /10\.1 MB\/s/); assert.match(html, /1\.8d/)
  assert.ok(!/<button/.test(html), 'no problem, no button')
})

test('a viewer sees "hidden" for the address; problems carry their fix for an admin only', () => {
  const v = vpn({ publicIp: null, publicIpHidden: true, listenPort: 6881, portMatch: 'mismatch', problems: [{ code: 'mismatch', text: 'The VPN forwards port 40123, but qBittorrent listens on 6881.', fix: 'set-port' }] })
  const viewer = renderToStaticMarkup(<VpnView v={v} canAct={false} onFix={noop} />)
  assert.match(viewer, /Public address hidden/); assert.doesNotMatch(viewer, /198\.51/); assert.ok(!/<button/.test(viewer))
  assert.match(viewer, /data-match="mismatch"/)
  const admin = renderToStaticMarkup(<VpnView v={v} canAct onFix={noop} />)
  assert.match(admin, /Put the forwarded port into qBittorrent/)
  const down = renderToStaticMarkup(<VpnView v={vpn({ tunnel: 'down', location: null, publicIp: null, problems: [{ code: 'down', text: 'The tunnel is down.', fix: 'reconnect' }] })} canAct onFix={noop} />)
  assert.match(down, /Tunnel down/); assert.match(down, /Reconnect the tunnel/)
  const notBehind = renderToStaticMarkup(<VpnView v={vpn({ problems: [{ code: 'not-behind', text: 'qBittorrent is not using the VPN\'s network.' }] })} canAct onFix={noop} />)
  assert.match(notBehind, /not using the VPN/); assert.ok(!/<button/.test(notBehind), 'no button for what only the compose file can fix')
})

test('the fix confirms say what they do, and that a reconnect pauses downloads', () => {
  assert.match(fixConfirm('set-port', { forwardedPort: 40123, listenPort: 6881 }), /listen on 40123 \(it listens on 6881 now\)/)
  assert.match(fixConfirm('reconnect', { forwardedPort: null, listenPort: null }), /Downloads pause/)
  assert.match(portWord(vpn({ portMatch: 'no-port', forwardedPort: null })), /has not handed out a port/)
  assert.match(portWord(vpn({ portForwarding: false, portMatch: 'off' })), /off for this VPN/)
})

// ── choosing the server and the provider ─────────────────────────────────────

const srv = (o: Partial<ServerList> = {}): ServerList => ({
  present: true, provider: 'example vpn', providerLabel: 'Example VPN', field: 'region', switchable: true, chosen: 'Place B', measuredAt: '2026-11-16T12:00:00Z',
  rows: [{ region: 'Place A', latencyMs: 12.8, current: false }, { region: 'Place B', latencyMs: 190, current: true }, { region: 'Place C', latencyMs: null, current: false }],
  tunnel: { latencyMs: 120, throughputBps: 9_000_000, qbitDownBps: 1_000_000 }, tip: { region: 'Place A', latencyMs: 12.8, currentMs: 190 }, ...o,
})

test('the server list: nearest first with its time, the one in use marked, a Switch button per other place for an admin only, a tip, the live tunnel', () => {
  const admin = renderToStaticMarkup(<ServersView list={srv()} canAct onSwitch={noop} onMeasure={noop} />)
  assert.match(admin, /Place A<\/span>/); assert.match(admin, /13 ms/); assert.match(admin, /no answer/); assert.match(admin, /In use/)
  assert.match(admin, /Switch to Place A/); assert.ok(!/aria-label="Switch to Place B"/.test(admin), 'no switch for the one in use')
  assert.match(admin, /Place A is 13 ms away, against 190 ms/); assert.match(admin, /Re-measure/); assert.match(admin, /Through the tunnel/)
  assert.match(admin, /the distance, not the speed/)
  const viewer = renderToStaticMarkup(<ServersView list={srv()} canAct={false} onSwitch={noop} onMeasure={noop} />)
  assert.ok(!/<button/.test(viewer), 'a viewer sees the list and no buttons'); assert.ok(!/is 13 ms away/.test(viewer), 'no tip without a button to act on')
  const fixed = renderToStaticMarkup(<ServersView list={srv({ switchable: false, switchNote: 'Switch not available yet for Example VPN.' })} canAct onSwitch={noop} onMeasure={noop} />)
  assert.match(fixed, /Switch not available yet/); assert.ok(!/aria-label="Switch to/.test(fixed))
  const many = srv({ rows: Array.from({ length: 14 }, (_, i) => ({ region: `Place ${i}`, latencyMs: i + 1, current: false })), tip: null })
  assert.match(renderToStaticMarkup(<ServersView list={many} canAct onSwitch={noop} onMeasure={noop} onAll={noop} />), /Show all 14/)
})

const prov = (o: Partial<ProviderRow> = {}): ProviderRow => ({
  id: 'example', label: 'Example', known: true, protocols: ['openvpn'], portForward: true, current: false, switchable: true, hasServerList: true, login: 'none',
  fields: { openvpn: [{ key: 'openvpn_user', label: 'Username', secret: false, optional: false }, { key: 'openvpn_password', label: 'Password', secret: true, optional: false }], wireguard: [] }, ...o,
})

test('the providers: port forwarding and protocols for each, the warning where there is no open port, Use… only for an admin and only where it can work', () => {
  const data: ProviderList = { present: true, current: 'example', protocol: 'openvpn', providers: [
    prov({ id: 'example', current: true }),
    prov({ id: 'other', label: 'Other', portForward: false, warning: 'Slower torrents: no open port.', protocols: ['wireguard'] }),
    prov({ id: 'blocked', label: 'Blocked', switchable: false, note: 'This stack\'s compose file names its provider directly.' }),
    prov({ id: 'unknown', label: 'Unknown', known: false, protocols: [], switchable: false, note: 'Switch not available yet.' }),
  ] }
  const html = renderToStaticMarkup(<ProvidersView data={data} canAct onPick={noop} />)
  assert.match(html, /Port forwarding/); assert.match(html, /No port forwarding/); assert.match(html, /Slower torrents: no open port\./)
  assert.match(html, /WireGuard/); assert.match(html, /OpenVPN/); assert.match(html, /Use Other…/); assert.ok(!/Use Blocked…/.test(html) && !/Use Unknown…/.test(html) && !/Use Example…/.test(html))
  assert.match(html, /names its provider directly/); assert.match(html, /Switch not available yet/); assert.match(html, /ProtonVPN over WireGuard|ProtonVPN/)
  assert.ok(!/<button/.test(renderToStaticMarkup(<ProvidersView data={data} canAct={false} onPick={noop} />)))
})

test('the provider form: the login in password fields where secret, never pre-filled, the vault said, a warning where there is no port; switching needs a saved login', () => {
  const html = renderToStaticMarkup(<ProviderForm p={prov({ portForward: false, warning: 'Slower torrents: no open port.' })} places={['Place A']} busy={false} onSave={async () => true} onSwitch={noop} onCancel={noop} />)
  assert.match(html, /type="password"/); assert.match(html, /type="text"/); assert.ok(!/value="[^"]+"/.test(html.replace(/<option[^>]*>/g, '')), 'no value is ever pre-filled')
  assert.match(html, /kept in the HyperProx vault and is never shown again/); assert.match(html, /Slower torrents: no open port\./)
  assert.match(html, /autoComplete="off"|autocomplete="off"/i); assert.match(html, /Save the login/)
  assert.match(html, /<button[^>]*disabled=""[^>]*>Switch to Example…/, 'not until the login is saved')
  const saved = renderToStaticMarkup(<ProviderForm p={prov({ login: 'saved' })} places={[]} busy={false} onSave={async () => true} onSwitch={noop} onCancel={noop} />)
  assert.match(saved, /Update the saved login/); assert.ok(!/<button[^>]*disabled=""[^>]*>Switch to Example…/.test(saved))
})
