// Per-plug-in app updates: the changelog, the compose scripts (run against a pretend docker), Plex, the programs that are
// only shown, the Updates card and its "update all" plan. Every name, address and version is generic; every fetch is mocked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { annotateNotes, breakingLines, cachedFetch, clearChangelogCache, githubChanges, plainVersion, versionOfTag } from '../src/lib/app-updates/changelog'
import { applyScript, detectScript, installsFrom, parseDetect, planUpgrade, tagForVersion, tagSource, type ComposeFacts } from '../src/lib/app-updates/compose-app'
import { ARRSTACK_APP } from '../src/lib/app-updates/app-sources'
import { identityScript, parseDownloads, noteOf, plexProvider, plexVersion, upgradeScript as plexScript } from '../src/lib/app-updates/plex-app'
import { asusUpdates, homeAssistantUpdates, parseRosChangelog, qnapUpdates, rosCandidates, routerOsUpdate } from '../src/lib/app-updates/show-only'
import { buildAllPlanView, buildCard, providerIdsOf } from '../src/lib/updates/plugin-card'
import { appUpdateProviders } from '../src/lib/plugin-host'
import { PLUGINS } from '../src/plugins'
import { compareVersions, isVersion } from '../src/lib/app-updates/versions'
import type { AppContext } from '../src/lib/plugin-host'

// --- versions and the changelog ---------------------------------------------------------------------------

test('versions: a fourth build number is a version and ranks after the patch', () => {
  assert.ok(isVersion('1.43.5.11079'))
  assert.ok(compareVersions('1.43.5.11080', '1.43.5.11079') > 0)
  assert.ok(compareVersions('1.43.5.1', '1.43.5') > 0)
  assert.ok(compareVersions('1.43.6', '1.43.5.99999') > 0)
})

test('tags: stable releases reduce to major.minor.patch; suffixes are not stable', () => {
  assert.equal(versionOfTag('v4.0.20.3014'), '4.0.20')
  assert.equal(versionOfTag('release-5.3.1'), '5.3.1')
  assert.equal(versionOfTag('2026.11'), '2026.11.0')
  assert.equal(versionOfTag('v3.41.4-rc2'), null)
  assert.equal(versionOfTag('5.3.0beta1'), null)
  assert.equal(plainVersion('4.0.20.3014-ls290'), '4.0.20')
  assert.equal(plainVersion('v3.41.3'), '3.41.3')
})

test('breaking changes: an addition that mentions a migration or a maintenance response is not flagged (Plex 1.43.6 notes)', () => {
  const plex = '- (API) Report database migration progress in the 503 maintenance response (PM-6391)\n- (Transcoder) Fixed a hang while decoding HEVC\n- Added a new maintenance page'
  assert.deepEqual(breakingLines(plex), [])
  assert.equal(annotateNotes([{ version: '1.43.6', text: plex }])[0].breaking, false)
  assert.deepEqual(breakingLines('- Upgrading requires a one-way database migration\n- Support for the v1 API is no longer supported\n- Incompatible with Plex Web older than 4.0'),
    ['Upgrading requires a one-way database migration', 'Support for the v1 API is no longer supported', 'Incompatible with Plex Web older than 4.0'])
})

test('breaking changes: the keywords are found, "no breaking changes" is not', () => {
  const text = '## Changes\n- Fixes a crash\n- BREAKING: the old API route is removed\n- Database migration runs on first start\n- This release has no breaking changes\n- Old setting is deprecated'
  assert.deepEqual(breakingLines(text), ['BREAKING: the old API route is removed', 'Database migration runs on first start', 'Old setting is deprecated'])
  const [n] = annotateNotes([{ version: '2.0.0', text }])
  assert.equal(n.breaking, true)
  assert.equal(annotateNotes([{ version: '2.0.1', text: 'Fixes only.' }])[0].breaking, false)
})

const rels = [
  { tag_name: 'v3.0.0.5', prerelease: false, draft: false, html_url: 'https://github.com/acme/app/releases/tag/v3.0.0.5', body: 'Major. BREAKING: config moved.' },
  { tag_name: 'v2.2.0.4', prerelease: true, draft: false, body: 'beta' },
  { tag_name: 'v2.1.1.3', prerelease: false, draft: false, html_url: 'https://github.com/acme/app/releases/tag/v2.1.1.3', body: 'Fix' },
  { tag_name: 'v2.1.0.2', prerelease: false, draft: false, body: 'Feature' },
  { tag_name: 'v2.0.9.1', prerelease: false, draft: false, body: 'Old' },
]

test('github releases: notes after the installed version, newest first, no prereleases', () => {
  const c = githubChanges(rels, '2.1.0')
  assert.equal(c.latest, '3.0.0')
  assert.deepEqual(c.notes.map(n => n.version), ['3.0.0', '2.1.1'])
  assert.equal(c.notes[0].url, 'https://github.com/acme/app/releases/tag/v3.0.0.5')
  const same = githubChanges(rels, '2.0.9', { sameMajor: true })
  assert.equal(same.latest, '2.1.1')
  assert.deepEqual(githubChanges([], '1.0.0'), { latest: null, notes: [] })
})

test('cache: kept for an hour, stale notes served when the source fails', async () => {
  clearChangelogCache()
  let calls = 0, fail = false
  let t = 1_000_000
  const get = async () => { calls++; if (fail) throw new Error('down'); return { n: calls } }
  assert.deepEqual(await cachedFetch(get, 'u', () => t), { n: 1 })
  t += 30 * 60_000
  assert.deepEqual(await cachedFetch(get, 'u', () => t), { n: 1 })
  assert.equal(calls, 1)
  t += 40 * 60_000; fail = true
  assert.deepEqual(await cachedFetch(get, 'u', () => t), { n: 1 })
  t += 25 * 3600_000
  await assert.rejects(cachedFetch(get, 'u', () => t), /down/)
  clearChangelogCache()
})

// --- compose ------------------------------------------------------------------------------------------------------

const ID = 'a'.repeat(12)
const DETECT = [
  `@@c ${ID}|sonarr|lscr.io/linuxserver/sonarr:4.0.20|running|stack|sonarr|/opt/stack|/opt/stack/docker-compose.yml|4.0.20.3014-ls290`,
  `@@l ${ID}|    image: lscr.io/linuxserver/sonarr:4.0.20`,
  `@@c ${'b'.repeat(12)}|svr|ghcr.io/acme/photos-server:v1.2.3|running|photos|server|/opt/photos|/opt/photos/docker-compose.yml|v1.2.3`,
  `@@l ${'b'.repeat(12)}|    image: ghcr.io/acme/photos-server:\${PHOTOS_VERSION:-release}`,
  `@@c ${'c'.repeat(12)}|ml|ghcr.io/acme/photos-ml:v1.2.3|running|photos|ml|/opt/photos|/opt/photos/docker-compose.yml|v1.2.3`,
  `@@c ${'d'.repeat(12)}|loose|josh5/unmanic:0.4.1|running|||||0.4.1`,
  '@@c zzzz|bad name|x|running|||||',
].join('\n')

test('compose: containers are read, checked, and told apart by how their tag is written', () => {
  const raws = parseDetect(DETECT)
  assert.equal(raws.length, 4)
  const arr = installsFrom(raws, ARRSTACK_APP.services)
  assert.equal(arr.length, 1)
  assert.equal(arr[0].version, '4.0.20')
  const photos = installsFrom(raws, [{ label: 'Photos', image: 'acme/photos-server', repo: 'acme/photos', lockstep: ['acme/photos-ml'] }])[0]
  assert.equal(photos.facts.tagVar, 'PHOTOS_VERSION')
  assert.deepEqual(photos.facts.companions.map(c => c.service), ['ml'])
  const loose = installsFrom(raws, [{ label: 'Unmanic', image: 'josh5/unmanic', repo: 'Unmanic/Unmanic' }])[0]
  assert.ok('refuse' in planUpgrade(loose.facts, '0.4.2', false))
  assert.equal(tagSource(['  image: x/y:1.2.3'], 'x/y') && 'literal' in tagSource(['  image: x/y:1.2.3'], 'x/y')!, true)
  assert.throws(() => detectScript(['bad image; rm']), /not an image name/)
})

test('compose: tags keep their style; odd tags are refused', () => {
  assert.equal(tagForVersion('v3.41.3', '3.41.4'), 'v3.41.4')
  assert.equal(tagForVersion('4.0.20', '4.0.21'), '4.0.21')
  assert.equal(tagForVersion('4.0.20.3014', '4.0.21'), null)
  assert.equal(tagForVersion('latest', '4.0.21'), null)
})

function sandbox(compose: string, env?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'hp-compose-'))
  const bin = join(dir, 'bin'); const proj = join(dir, 'proj')
  for (const d of [bin, proj]) spawnSync('mkdir', ['-p', d])
  writeFileSync(join(proj, 'docker-compose.yml'), compose)
  if (env !== undefined) writeFileSync(join(proj, '.env'), env)
  const log = join(dir, 'calls.log')
  writeFileSync(join(bin, 'docker'), `#!/bin/bash
echo "$@" >> "${log}"
case "$*" in
  "compose version") exit 0 ;;
  pull*) [ "\${FAIL_PULL:-0}" = 1 ] && exit 1; exit 0 ;;
  *"image inspect"*"Labels"*) echo "\${LABEL:-}"; exit 0 ;;
  *"image inspect"*) echo "sha256:old@digest"; exit 0 ;;
  inspect*"{{.Id}}"*) echo ${'f'.repeat(64)}; exit 0 ;;
  inspect*) echo sha256:oldimage; exit 0 ;;
  *" config -q"*)
    # What real compose does: a project name must be plain, and a VAR reference with no default must be in the .env beside the file.
    p=""; f=""; prev=""
    for a in "$@"; do [ "$prev" = -p ] && p="$a"; [ "$prev" = -f ] && f="$a"; prev="$a"; done
    case "$p" in ""|*[!a-z0-9_-]*) echo "invalid project name \"$p\": must consist only of lowercase alphanumeric characters, hyphens, and underscores" >&2; exit 1 ;; esac
    for v in $(grep -o '[$][{][A-Za-z_][A-Za-z0-9_]*[}]' "$f" | tr -d '$\{\}'); do grep -q "^$v=" "$(dirname "$f")/.env" 2>/dev/null || { echo "required variable $v is missing a value" >&2; exit 1; }; done
    exit 0 ;;
  *" up "*) n=$(cat "${dir}/ups" 2>/dev/null || echo 0); echo $((n+1)) > "${dir}/ups"; [ "\${FAIL_UP:-0}" = 1 ] && [ "$n" = 0 ] && exit 1; exit 0 ;;
  *) exit 0 ;;
esac
`)
  chmodSync(join(bin, 'docker'), 0o755)
  const run = (script: string, env2: Record<string, string> = {}) => {
    const r = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:/usr/bin:/bin`, ...env2 }, encoding: 'utf8' })
    return { code: r.status, out: r.stdout + r.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' }
  }
  return { dir, proj, run, read: (f: string) => readFileSync(join(proj, f), 'utf8'), files: () => readdirSync(proj) }
}

const facts = (proj: string, over: Partial<ComposeFacts> = {}): ComposeFacts => ({
  id: ID, name: 'sonarr', ref: 'lscr.io/linuxserver/sonarr:4.0.20', repo: 'lscr.io/linuxserver/sonarr', tag: '4.0.20', state: 'running', project: 'stack',
  service: 'sonarr', workdir: proj, file: `${proj}/docker-compose.yml`, labelVersion: '', tagVar: null, companions: [], def: 0, ...over,
})

test('compose update: pull, keep copies, change one line, recreate one service', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n  radarr:\n    image: lscr.io/linuxserver/radarr:7.0.3\n')
  const p = planUpgrade(facts(sb.proj), '4.0.21', false)
  assert.ok('plan' in p)
  const r = sb.run(applyScript((p as any).plan, '20261201-030000'), { LABEL: '4.0.21.3100-ls295' })
  assert.equal(r.code, 0, r.out)
  const after = sb.read('docker-compose.yml')
  assert.match(after, /sonarr:4\.0\.21/)
  assert.match(after, /radarr:7\.0\.3/)
  assert.match(sb.read('docker-compose.yml.hp-before-20261201-030000'), /sonarr:4\.0\.20/)
  assert.match(r.calls, /pull lscr\.io\/linuxserver\/sonarr:4\.0\.21/)
  assert.match(r.calls, /up -d --no-deps sonarr/)
  assert.doesNotMatch(r.calls, /radarr/)
})

test('compose update: a pull that fails changes nothing', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { FAIL_PULL: '1' })
  assert.equal(r.code, 1)
  assert.match(r.out, /nothing was changed/)
  assert.match(sb.read('docker-compose.yml'), /4\.0\.20/)
  assert.ok(!sb.files().some(f => f.includes('hp-before')))
})

test('compose update: an image that is not the version asked for changes nothing', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { LABEL: '4.0.19.1' })
  assert.equal(r.code, 1)
  assert.match(r.out, /not 4\.0\.21/)
  assert.match(sb.read('docker-compose.yml'), /4\.0\.20/)
})

test('compose update: a service that will not come up gets its old file back', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { FAIL_UP: '1', LABEL: '4.0.21' })
  assert.equal(r.code, 1)
  assert.match(sb.read('docker-compose.yml'), /4\.0\.20/)
  assert.match(r.out, /putting the old files back/)
})

test('compose update: a version kept in .env moves with its companion in one step', () => {
  const sb = sandbox('services:\n  server:\n    image: ghcr.io/acme/photos-server:${PHOTOS_VERSION:-release}\n  ml:\n    image: ghcr.io/acme/photos-ml:${PHOTOS_VERSION:-release}\n', 'OTHER=1\nPHOTOS_VERSION=v1.2.3\n')
  const f = facts(sb.proj, { id: 'b'.repeat(12), repo: 'ghcr.io/acme/photos-server', ref: 'ghcr.io/acme/photos-server:v1.2.3', tag: 'v1.2.3', service: 'server', project: 'photos', tagVar: 'PHOTOS_VERSION', companions: [{ service: 'ml', repo: 'ghcr.io/acme/photos-ml', tag: 'v1.2.3' }] })
  const p = (planUpgrade(f, '1.3.0', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { LABEL: 'v1.3.0' })
  assert.equal(r.code, 0, r.out)
  assert.match(sb.read('.env'), /PHOTOS_VERSION=v1\.3\.0/)
  assert.match(sb.read('.env'), /OTHER=1/)
  assert.match(sb.read('docker-compose.yml'), /\$\{PHOTOS_VERSION:-release\}/)
  assert.match(r.calls, /up -d --no-deps server ml/)
})

test('compose update: when the old version is not in the file exactly once, nothing is edited', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n  twin:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { LABEL: '4.0.21' })
  assert.equal(r.code, 1)
  assert.equal((sb.read('docker-compose.yml').match(/4\.0\.20/g) ?? []).length, 2)
})

test('compose update: values that are not plain are refused before any script exists', () => {
  const sb = sandbox('x')
  const bad = (planUpgrade(facts(sb.proj, { service: 'a; rm -rf /' }), '4.0.21', false) as any).plan
  assert.throws(() => applyScript(bad, '20261201-030000'), /compose facts|service/)
  assert.throws(() => applyScript((planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan, 'now'), /stamp/)
})

// --- plex -------------------------------------------------------------------------------------------------------------

const PLEX_JSON = { computer: { Linux: { version: '1.43.6.11200-abcdef123', release_date: 1795173070, items_added: '(Music) Added a thing\n(TV) Another', items_fixed: '(DVR) Fixed it',
  releases: [{ build: 'linux-x86_64', distro: 'debian', url: 'https://downloads.plex.tv/plex-media-server-new/1.43.6.11200-abcdef123/debian/plexmediaserver_1.43.6.11200-abcdef123_amd64.deb', checksum: 'a0a0b8fa92aeea65128af07b7c6cffc994ab8795' }] } } }

function ctxOf(outputs: Array<(script: string) => string>): AppContext {
  let i = 0
  return {
    guest: { vmid: 100, name: 'media', node: 'n1', type: 'lxc' },
    run: async (script: string) => ({ code: 0, output: (outputs[Math.min(i++, outputs.length - 1)])(script), timedOut: false }),
    option: () => undefined, fetchJson: async () => PLEX_JSON, http: async () => { throw new Error('x') }, wsProbe: async () => { throw new Error('x') },
    proxiedUrls: async () => [], log: () => {}, now: () => 0, sleep: async () => {},
  } as unknown as AppContext
}

test('plex: the release, its notes and its package address are read from plex.tv', () => {
  assert.equal(plexVersion('1.43.5.11079-b3b13e506'), '1.43.5.11079')
  assert.equal(plexVersion('1.43'), null)
  const r = parseDownloads(PLEX_JSON)!
  assert.equal(r.version, '1.43.6.11200')
  assert.ok(r.deb)
  assert.match(noteOf(r).text, /Added[\s\S]*Fixed/)
  assert.equal(parseDownloads({ computer: { Linux: { version: 'x' } } }), null)
})

test('plex: viewers are counted and offered as "update anyway or wait until idle"', async () => {
  clearChangelogCache()
  const install = { key: 'k', name: 'Plex', installed: '1.43.5.11079', location: '/', runAs: 'root', service: 'plexmediaserver.service', running: true, how: '', facts: { full: '1.43.5.11079-b3b13e506', repo: true } }
  const busy = await plexProvider.preflight(install, '1.43.6.11200', ctxOf([() => 'HP_SESSIONS=2\nHP_FREE_KB=9999999\nHP_CURL=1']))
  assert.equal(busy.length, 1)
  assert.equal(busy[0].busy, true)
  assert.equal(busy[0].blocking, false)
  assert.match(busy[0].message, /2 people are watching/)
  const idle = await plexProvider.preflight(install, '1.43.6.11200', ctxOf([() => 'HP_SESSIONS=0\nHP_FREE_KB=9999999\nHP_CURL=1']))
  assert.equal(idle.length, 0)
  const rel = await plexProvider.latest(install, ctxOf([() => '']))
  assert.equal(rel.latest, '1.43.6.11200')
  assert.equal(rel.notes.length, 1)
})

test('plex: the scripts pin one package and refuse to change anything else', () => {
  const apt = plexScript('1.43.6.11200', { apt: true })
  assert.match(apt, /--only-upgrade/)
  assert.match(apt, /refusing, so nothing but Plex is touched/)
  assert.match(apt, /systemctl stop plexmediaserver/)
  assert.doesNotMatch(apt, /nvidia|dkms|headers/i)
  const deb = plexScript('1.43.6.11200', { deb: parseDownloads(PLEX_JSON)!.deb! })
  assert.match(deb, /sha1sum/)
  assert.match(deb, /checksum mismatch/)
  assert.throws(() => plexScript('1.43; reboot', { apt: true }), /not a Plex version/)
})

test('plex: the check fails when the guest NVIDIA packages changed', async () => {
  const install = { key: 'k', name: 'Plex', installed: '1.43.5.11079', location: '/', runAs: 'root', service: 'x.service', running: true, how: '', facts: { full: 'x', repo: true } }
  const outs = [
    () => 'HP_VER=1.43.6.11200-abcdef123\nHP_ACTIVE=active\nHP_REPO=1',
    () => '1.43.6.11200-abcdef123',
    () => 'active\n1.43.6.11200-abcdef123',
    () => `HP_NV=${'1'.repeat(32)}`,
  ]
  const bad = await plexProvider.verify(install, '1.43.6.11200', ctxOf(outs.map(f => (s: string) => (s.includes('HP_NV') ? f() : f()))), { nvidia: '2'.repeat(32) })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /NVIDIA/)
})

// --- programs that are only shown --------------------------------------------------------------------------------------

const fetchers = (texts: Record<string, string>, jsons: Record<string, unknown> = {}) => ({
  json: async (u: string) => { if (u in jsons) return jsons[u]; throw new Error('offline') },
  text: async (u: string) => { if (u in texts) return texts[u]; throw new Error('offline') },
})

test('routeros: the changelog is read per version between installed and latest; a missing one is skipped', async () => {
  assert.deepEqual(rosCandidates('7.24.5', '7.25.2'), ['7.25.2', '7.25.1', '7.25'])
  assert.deepEqual(rosCandidates('7.25.2', '7.25.2'), [])
  const n = parseRosChangelog("What's new in 7.25.2 (2026-11-20):\n\n*) bgp - fix it;\n", '7.25.2')
  assert.match(n!.text, /bgp - fix it/)
  const u = await routerOsUpdate('7.24.5 (stable)', 'main router', fetchers({
    'https://upgrade.mikrotik.com/routeros/NEWESTa7.stable': '7.25.2 1795173070\n',
    'https://upgrade.mikrotik.com/routeros/7.25.2/CHANGELOG': "What's new in 7.25.2 (2026-11-20):\n\n*) bgp - fix it;\n",
  }))
  assert.equal(u.updateAvailable, true)
  assert.equal(u.latest, '7.25.2')
  assert.equal(u.notes.length, 1)
  assert.match(u.why, /not updated from here/)
  clearChangelogCache()
  const offline = await routerOsUpdate('7.24.5 (stable)', 'r', fetchers({}))
  assert.equal(offline.latest, null)
  assert.equal(offline.updateAvailable, false)
  assert.ok(offline.notesUrl)
})

test('home assistant, qnap, asus: shown with where to update and why not here', async () => {
  const states = [
    { entity_id: 'update.home_assistant_core_update', state: 'on', attributes: { title: 'Home Assistant Core', installed_version: '2026.11.1', latest_version: '2026.11.3', release_url: 'https://www.home-assistant.io/blog/x' } },
    { entity_id: 'update.some_addon_update', state: 'off', attributes: { title: 'Some add-on', installed_version: '1.0', latest_version: '1.0' } },
    { entity_id: 'light.lamp', state: 'on', attributes: {} },
  ]
  const ghUrl = 'https://api.github.com/repos/home-assistant/core/releases?per_page=100'
  clearChangelogCache()
  const ha = await homeAssistantUpdates(states, 'http://ha.example:8123/', fetchers({}, { [ghUrl]: [
    { tag_name: '2026.11.3', prerelease: false, body: 'Fixes' }, { tag_name: '2026.11.2', prerelease: false, body: 'More fixes' }, { tag_name: '2026.11.1', prerelease: false, body: 'old' }] }))
  assert.equal(ha.length, 2)
  assert.equal(ha[0].name, 'Home Assistant Core')
  assert.deepEqual(ha[0].notes.map(x => x.version), ['2026.11.3', '2026.11.2'])
  assert.equal(ha[0].updateUrl, 'http://ha.example:8123/config/updates')
  assert.equal(ha[1].updateAvailable, false)
  clearChangelogCache()
  const down = await homeAssistantUpdates(states, null, fetchers({}))
  assert.deepEqual(down[0].notes, [])
  assert.ok(down[0].notesUrl)
  const q = qnapUpdates([{ name: 'nas', reading: { firmware: { version: '5.2.1', build: '2026' }, update: { available: true, version: '5.2.2' } } }, { name: 'gone', reading: null }])
  assert.equal(q.length, 1)
  assert.equal(q[0].updateAvailable, true)
  assert.match(q[0].why, /NAS firmware is not updated from here/)
  const a = asusUpdates([{ name: 'ap', reading: { firmware: { version: '3.0.0.6', flavour: 'merlin' }, update: { available: null, version: null } } }])
  assert.match(a[0].name, /Merlin/)
  assert.ok(a[0].unknown)
})

// --- the card and "update all" -----------------------------------------------------------------------------------------------

const entry = (over: any = {}) => ({
  vmid: 700, guestName: 'stack', node: 'n1', guestType: 'lxc' as const, snapshotCapable: true, targetId: 'app:700:k', updateAvailable: true,
  app: { provider: 'arrstack', name: 'Sonarr', key: 'k', installed: '4.0.20', latest: '4.0.21', location: '/', runAs: 'root', service: null, running: true, how: '', mode: 'manual', isSecurity: false, notes: [], issues: [], rollback: '', approvalId: 'app:700:arrstack:k@4.0.21', ...over },
})

test('card: every program with versions, blocked ones say why, show-only ones say where', () => {
  const entries: any[] = [entry(), entry({ name: 'Radarr', key: 'r', approvalId: 'app:700:arrstack:r@7.0.4' }), entry({ name: 'Unmanic', key: 'u', issues: [{ message: 'started with docker run', blocking: true }], approvalId: null }), { ...entry({ name: 'Lidarr', key: 'l' }), updateAvailable: false }]
  const card = buildCard('arrstack', entries, [], '2026-12-01T00:00:00Z')
  assert.equal(card.programs.length, 4)
  assert.equal(card.updatable, 2)
  assert.equal(card.updateAll, true)
  assert.equal(card.programs.find(p => p.name === 'Unmanic')!.blocked, 'started with docker run')
  assert.equal(card.programs.find(p => p.name === 'Lidarr')!.blocked, null)
  assert.equal(card.checkedAt, '2026-12-01T00:00:00Z')
  const plan: any = { steps: [{ action: 'app' }], refused: [], warnings: [], planHash: 'a'.repeat(64) }
  const all = buildAllPlanView('arrstack', entries, plan, ['x'], ['y'])
  assert.equal(all.programs.length, 2)
  assert.equal(all.skipped.length, 1)
  assert.equal(all.canStart, true)
  assert.match(all.confirm, /one at a time/)
  assert.equal(buildAllPlanView('arrstack', [], { steps: [], refused: [], warnings: [] } as any, [], []).canStart, false)
})

test('registry: every updatable plug-in declares its providers, ids are unique', () => {
  const regs = appUpdateProviders(PLUGINS)
  assert.deepEqual(providerIdsOf(regs, 'arrstack').sort(), ['arrstack', 'tunarr'])
  for (const [plugin, id] of [['immich', 'immich'], ['openwebui', 'open-webui'], ['unmanic', 'unmanic'], ['nextcloud', 'nextcloud'], ['plex', 'plex'], ['ollama', 'ollama'], ['meshcentral', 'meshcentral']]) {
    assert.ok(providerIdsOf(regs, plugin).includes(id), `${plugin} declares ${id}`)
  }
  for (const id of ['home-assistant', 'qnap', 'mikrotik', 'asus']) {
    const p = PLUGINS.find(x => x.manifest.id === id)
    assert.ok(p?.updateInfo, `${id} shows its versions`)
    assert.equal(providerIdsOf(regs, id).length, 0, `${id} has no one-click update`)
  }
})


test('compose update: the file check names the project plainly and reads ${VAR} from the .env beside the file (the quoted-name bug)', () => {
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n    environment:\n      - TZ=${TZ}\n', 'TZ=UTC\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { LABEL: '4.0.21' })
  assert.equal(r.code, 0, r.out)
  assert.match(r.calls, /compose -p stack -f \S+docker-compose\.yml config -q/, 'the project name has no quotes in it')
  assert.match(sb.read('docker-compose.yml'), /sonarr:4\.0\.21/)
  assert.match(r.calls, /up -d --no-deps sonarr/)
})

test('compose update: a file that really does not read is put back, and the failure says what state things are in', async () => {
  // ${TZ} has no value (no .env), so compose refuses the file: the change is undone and the script says so in a marker line.
  const sb = sandbox('services:\n  sonarr:\n    image: lscr.io/linuxserver/sonarr:4.0.20\n    environment:\n      - TZ=${TZ}\n')
  const p = (planUpgrade(facts(sb.proj), '4.0.21', false) as any).plan
  const r = sb.run(applyScript(p, '20261201-030000'), { LABEL: '4.0.21' })
  assert.equal(r.code, 1)
  assert.match(r.out, /HP_RESTORED=1/)
  assert.match(sb.read('docker-compose.yml'), /sonarr:4\.0\.20/, 'the file is back as it was')
  assert.doesNotMatch(r.calls, / up /, 'nothing was started')
  const { composeProvider } = await import('../src/lib/app-updates/compose-app')
  const prov = composeProvider((await import('../src/lib/app-updates/app-sources')).ARRSTACK_APP)
  const res = await prov.apply({ key: 'k', name: 'Sonarr', installed: '4.0.20', location: sb.proj, runAs: 'root', service: null, running: true, how: '', facts: facts(sb.proj) as any }, '4.0.21',
    { run: async (script: string) => { const x = sb.run(script, { LABEL: '4.0.21' }); return { code: x.code ?? 1, output: x.out, timedOut: false } }, log: () => {} } as any)
  assert.equal(res.ok, false)
  assert.equal(res.restored, true)
  assert.match(res.message, /Your compose file is back to how it was; Sonarr is still on 4\.0\.20 and running\./)
  assert.doesNotMatch(res.message, /Nothing was rolled back|restore it by hand/i)
})

// --- plex: idle only, the kept package, the GPU check -------------------------------------------------------------------

const PLEX_INSTALL = { key: 'k', name: 'Plex', installed: '1.43.5.11079', location: '/', runAs: 'root', service: 'plexmediaserver.service', running: true, how: '', facts: { full: '1.43.5.11079-b3b13e506', repo: true } }

test('plex: someone watching makes the update idle-only, and apply refuses without touching Plex', async () => {
  const pre = await plexProvider.preflight(PLEX_INSTALL, '1.43.6.11200', ctxOf([() => 'HP_SESSIONS=1\nHP_FREE_KB=9999999\nHP_CURL=1']))
  assert.equal(pre[0].idleOnly, true)
  assert.match(pre[0].message, /Update when idle/)
  const ran: string[] = []
  const ctx = ctxOf([(s) => { ran.push(s); return 'HP_SESSIONS=3' }])
  const r = await plexProvider.apply(PLEX_INSTALL, '1.43.6.11200', ctx)
  assert.equal(r.ok, false)
  assert.equal(r.restored, true)
  assert.match(r.message, /3 people are watching/)
  assert.equal(ran.length, 1)
  assert.doesNotMatch(ran[0], /systemctl stop/)
})

test('plex: the previous package is kept before anything stops, and the update is refused when no copy can be had', () => {
  const apt = plexScript('1.43.6.11200', { apt: true })
  assert.ok(apt.indexOf('hyperprox-plex-previous') < apt.indexOf('systemctl stop'))
  assert.match(apt, /could not keep a copy of the installed package/)
  assert.match(apt, /previous\.txt/)
  const deb = plexScript('1.43.6.11200', { deb: parseDownloads(PLEX_JSON)!.deb! })
  assert.ok(deb.indexOf('hyperprox-plex-previous') < deb.indexOf('systemctl stop'))
  assert.doesNotMatch(apt + deb, /nvidia|dkms|headers|lxc/i)
})

test('plex: the check fails when nvidia-smi no longer lists the GPU', async () => {
  const outs: Array<(s: string) => string> = [
    () => 'HP_VER=1.43.6.11200-abcdef123\nHP_ACTIVE=active\nHP_REPO=1',
    () => '1.43.6.11200-abcdef123',
    () => 'active\n1.43.6.11200-abcdef123',
    () => `HP_NV=${'2'.repeat(32)}`,
    () => 'HP_GPUS=0',
  ]
  const bad = await plexProvider.verify(PLEX_INSTALL, '1.43.6.11200', ctxOf(outs), { nvidia: '2'.repeat(32), gpus: 1 })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /nvidia-smi lists 0 of the 1 GPU/)
  const good = await plexProvider.verify(PLEX_INSTALL, '1.43.6.11200', ctxOf([...outs.slice(0, 4), () => 'HP_GPUS=1']), { nvidia: '2'.repeat(32), gpus: 1 })
  assert.equal(good.ok, true)
  assert.match(good.output ?? '', /nvidia-smi still lists 1 GPU/)
})

test('plex: the kept package is reported as the one to go back to', async () => {
  const none = await plexProvider.previous!(PLEX_INSTALL, ctxOf([() => '']))
  assert.equal(none, null)
  const kept = await plexProvider.previous!(PLEX_INSTALL, ctxOf([() => 'HP_PREV=1.43.5.11079-b3b13e506 2026-12-02T20:00:00Z']))
  assert.deepEqual(kept, { version: '1.43.5.11079', at: '2026-12-02T20:00:00Z' })
})

test('plex: /identity is read from the MediaContainer, not the XML declaration', async () => {
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<MediaContainer size="0" apiVersion="1.2.0" claimed="1" machineIdentifier="abc" version="1.43.5.11079-b3b13e506">\n</MediaContainer>\n'
  const { execSync } = await import('node:child_process')
  const cmd = identityScript.replace(/^curl[^|]*\|/, 'printf %s "$B" |')
  const out = execSync(cmd, { env: { ...process.env, B: body }, shell: '/bin/bash' }).toString().trim()
  assert.equal(out, '1.43.5.11079-b3b13e506')
  assert.equal(plexVersion(out), '1.43.5.11079')
})
