// Ollama in a Docker compose project: the tag is swapped and a digest pin is re-pinned, the version label (the Ubuntu
// release) is not trusted, the API is asked for the version and the models; a failed check puts the old version back by
// itself, and a person can put it back on request. Run against a pretend docker.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { applyScript, installsFrom, parseDetect, planUpgrade, restoreScript, parseRecord, recordCheckScript, tagSource, composeProvider, type ComposeFacts } from '../src/lib/app-updates/compose-app'
import { OLLAMA_DOCKER, ollamaProvider, parsePublished } from '../src/lib/app-updates/ollama-app'
import { runAppStep, restoreApp, appStepDetail, type AppEnv } from '../src/lib/updates/apps'
import type { AppContext, AppInstall } from '../src/lib/plugin-host'

const OLD_DIG = 'sha256:' + '5d3a2f25'.repeat(8)
const NEW_DIG = 'sha256:' + 'ab12cd34'.repeat(8)
const ID = 'e'.repeat(12)
const LINE = `    image: ollama/ollama:0.40.5@${OLD_DIG}`

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'hp-ollama-'))
  const bin = join(dir, 'bin'); const proj = join(dir, 'proj'); const rec = join(dir, 'rec')
  for (const d of [bin, proj, rec]) spawnSync('mkdir', ['-p', d])
  writeFileSync(join(proj, 'docker-compose.yml'), `services:\n  ollama:\n${LINE}\n    ports:\n      - "127.0.0.1:11434:11434"\n  nginx:\n    image: nginx:1.30.7\n`)
  const log = join(dir, 'calls.log')
  writeFileSync(join(bin, 'docker'), `#!/bin/bash
echo "$@" >> "${log}"
case "$*" in
  "compose version") exit 0 ;;
  pull*) [ "\${FAIL_PULL:-0}" = 1 ] && exit 1; exit 0 ;;
  *"image inspect"*"RepoDigests"*) echo "ollama/ollama@${NEW_DIG}"; exit 0 ;;
  *"image inspect"*"Labels"*) echo "24.04"; exit 0 ;;
  *"image inspect"*) echo "sha256:${'0'.repeat(64)}"; exit 0 ;;
  inspect*"{{.Id}}"*) echo ${'f'.repeat(64)}; exit 0 ;;
  inspect*) echo sha256:${'1'.repeat(64)}; exit 0 ;;
  *" config -q"*) exit 0 ;;
  *" up "*) n=$(cat "${dir}/ups" 2>/dev/null || echo 0); echo $((n+1)) > "${dir}/ups"; [ "\${FAIL_UP:-0}" = 1 ] && [ "$n" = 0 ] && exit 1; exit 0 ;;
  tag*) exit 0 ;;
  *) exit 0 ;;
esac
`)
  chmodSync(join(bin, 'docker'), 0o755)
  const run = (script: string, env2: Record<string, string> = {}) => {
    const r = spawnSync('bash', ['-c', script.replaceAll('/var/lib/hyperprox/app-updates', rec)], { env: { PATH: `${bin}:/usr/bin:/bin`, ...env2 }, encoding: 'utf8' })
    return { code: r.status, out: r.stdout + r.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' }
  }
  return { dir, proj, rec, run, read: (f: string) => readFileSync(join(proj, f), 'utf8') }
}

const facts = (proj: string, over: Partial<ComposeFacts> = {}): ComposeFacts => ({
  id: ID, name: 'hyperprox-ollama', ref: 'ollama/ollama:0.40.5', repo: 'ollama/ollama', tag: '0.40.5', state: 'running', project: 'hyperprox',
  service: 'ollama', workdir: proj, file: `${proj}/docker-compose.yml`, labelVersion: '24.04', tagVar: null, companions: [], def: 0, digest: OLD_DIG, ...over,
})

test('a digest-pinned image line is read: the tag, and the digest it is pinned to', () => {
  const s = tagSource([LINE], 'ollama/ollama')
  assert.deepEqual(s, { literal: '0.40.5', digest: OLD_DIG })
  const raws = parseDetect([`@@c ${ID}|hyperprox-ollama|ollama/ollama:0.40.5|running|hyperprox|ollama|/opt/hyperprox|/opt/hyperprox/docker-compose.yml|24.04`, `@@l ${ID}|${LINE}`].join('\n'))
  const [i] = installsFrom(raws, OLLAMA_DOCKER.services)
  assert.equal(i.version, '0.40.5', 'the version is the tag, not the 24.04 label')
  assert.equal(i.facts.digest, OLD_DIG)
})

test('update: the tag moves, the pin moves to the new image\'s digest, the Ubuntu label is not held against it', () => {
  const sb = sandbox()
  const p = (planUpgrade(facts(sb.proj), '0.40.19', false, false) as any).plan
  const r = sb.run(applyScript(p, '20261201-050000'))
  assert.equal(r.code, 0, r.out)
  const after = sb.read('docker-compose.yml')
  assert.match(after, new RegExp(`image: ollama/ollama:0\\.40\\.19@${NEW_DIG}`))
  assert.doesNotMatch(after, new RegExp(OLD_DIG))
  assert.match(after, /nginx:1\.30\.7/)
  assert.match(sb.read('docker-compose.yml.hp-before-20261201-050000'), new RegExp(`0\\.40\\.5@${OLD_DIG}`))
  assert.match(r.calls, /pull ollama\/ollama:0\.40\.19/)
  assert.match(r.calls, /up -d --no-deps ollama/)
  assert.doesNotMatch(r.calls, /nginx/)
  const record = JSON.parse(readFileSync(join(sb.rec, 'hyperprox-ollama.json'), 'utf8'))
  assert.equal(record.oldVersion, '0.40.5'); assert.deepEqual(record.services, ['ollama'])
})

test('update: when the new image\'s digest cannot be read, nothing is changed', () => {
  const sb = sandbox()
  const p = (planUpgrade(facts(sb.proj), '0.40.19', false, false) as any).plan
  const script = applyScript(p, '20261201-050000')
  // a docker that has no digest for the new image
  const r = sb.run(script.replace(/NEWDIG=\$\(.*\)\n/, 'NEWDIG=\n'))
  assert.equal(r.code, 1); assert.match(r.out, /could not read the digest/)
  assert.match(sb.read('docker-compose.yml'), /0\.40\.5@/)
})

test('the same version label that is the Ubuntu release would have refused the update when trusted', () => {
  const sb = sandbox()
  const p = (planUpgrade(facts(sb.proj), '0.40.19', false, true) as any).plan
  const bin = join(sb.dir, 'bin', 'docker')
  const r = sb.run(applyScript(p, '20261201-050000').replace(/\$LBL/g, '24.04'))
  assert.equal(r.code, 1); assert.match(r.out, /not 0\.40\.19/)
  assert.match(sb.read('docker-compose.yml'), /0\.40\.5@/)
  assert.ok(bin)
})

test('going back: the kept file and image are checked, the file put back, the old image named again, nothing pulled', () => {
  const sb = sandbox()
  const p = (planUpgrade(facts(sb.proj), '0.40.19', false, false) as any).plan
  assert.equal(sb.run(applyScript(p, '20261201-050000')).code, 0)
  const f = facts(sb.proj)
  const rec = parseRecord(readFileSync(join(sb.rec, 'hyperprox-ollama.json'), 'utf8'), f)!
  assert.ok(rec); assert.equal(rec.oldVersion, '0.40.5')
  const chk = sb.run(recordCheckScript(rec))
  assert.match(chk.out, /HP_IMG=1/); assert.match(chk.out, /HP_FILES=1/)
  const back = sb.run(restoreScript(f, rec, '20261201-051500'))
  assert.equal(back.code, 0, back.out)
  assert.match(sb.read('docker-compose.yml'), new RegExp(`ollama/ollama:0\\.40\\.5@${OLD_DIG}`))
  assert.match(back.calls, /tag sha256:1+ ollama\/ollama:0\.40\.5/)
  assert.match(back.calls, /up -d --no-deps --pull never ollama/)
  assert.ok(existsSync(join(sb.rec, 'hyperprox-ollama.json.rolled-back-20261201-051500')), 'the record is spent: the button goes away')
})

test('going back: a record that is not ours is refused; a missing copy changes nothing', () => {
  const f = facts('/opt/x')
  assert.equal(parseRecord('not json', f), null)
  assert.equal(parseRecord(JSON.stringify({ at: '20261201-050000', project: 'other', service: 'ollama', oldRef: 'a/b:1', oldImageId: 'sha256:' + 'a'.repeat(64), filesKept: ['/opt/x/f.hp-before-20261201-050000'] }), f), null)
  assert.equal(parseRecord(JSON.stringify({ at: '20261201-050000', project: 'hyperprox', service: 'ollama', oldRef: 'a/b:1', oldImageId: 'sha256:' + 'a'.repeat(64), filesKept: ['/etc/passwd'] }), f), null, 'only the copies HyperProx made')
  const sb = sandbox()
  const rec = parseRecord(JSON.stringify({ at: '20261201-050000', project: 'hyperprox', service: 'ollama', oldVersion: '0.40.5', oldRef: 'ollama/ollama:0.40.5', oldImageId: 'sha256:' + '1'.repeat(64), filesKept: [`${sb.proj}/docker-compose.yml.hp-before-20261201-050000`] }), facts(sb.proj))!
  const r = sb.run(restoreScript(facts(sb.proj), rec, '20261201-051500'))
  assert.equal(r.code, 1); assert.match(r.out, /saved copy .* is gone/)
  assert.match(sb.read('docker-compose.yml'), /0\.40\.5@/)
})

test('the published port: read from docker, 127.0.0.1 unless it names an address, 11434 when it says nothing', () => {
  assert.deepEqual(parsePublished('127.0.0.1:11434'), { host: '127.0.0.1', port: 11434 })
  assert.deepEqual(parsePublished('0.0.0.0:8080'), { host: '127.0.0.1', port: 8080 })
  assert.deepEqual(parsePublished('192.0.2.5:9000'), { host: '192.0.2.5', port: 9000 })
  assert.deepEqual(parsePublished(''), { host: '127.0.0.1', port: 11434 })
})

// --- the step: automatic put-back, and the person's button ---------------------------------------------------------

/** A pretend guest the provider's scripts run in: just enough to answer the checks. */
function fakeEnv(state: { api: string; ok: boolean; restored: number; models: string[] }) {
  const provider = composeProvider(OLLAMA_DOCKER)
  const wrapped = {
    ...ollamaProvider,
    id: 'ollama',
    detect: async () => [{ key: 'a'.repeat(12), name: 'Ollama', installed: state.api, location: '/opt', runAs: 'root', service: null, running: true, how: '', facts: {} } as AppInstall],
    latest: async () => ({ latest: '0.40.19', notes: [], isSecurity: false }),
    preflight: async () => [],
    baseline: async () => ({}),
    apply: async () => { state.api = '0.40.19'; return { ok: true, message: 'recreated' } },
    verify: async () => (state.ok ? { ok: true, message: 'verified' } : { ok: false, message: 'the API says nothing' }),
    previous: async () => ({ version: '0.40.5', at: '2026-12-01T05:00:00Z' }),
    restore: async () => { state.restored++; state.api = '0.40.5'; return { ok: true, message: 'Ollama is back on 0.40.5' } },
  }
  void provider
  const env: AppEnv = { providers: [{ pluginId: 'ollama', provider: wrapped as any }], fetchJson: async () => ({}), http: async () => ({ status: 200, headers: {}, body: '' }), wsProbe: async () => ({ upgraded: false, status: 0, firstMessage: null }), options: async () => ({}), proxyHosts: async () => [] } as any
  const exec = { guestExec: async () => ({ code: 0, output: '', timedOut: false }), now: () => new Date(), sleep: async () => {} } as any
  return { env, exec }
}
const guestRef = { type: 'lxc', vmid: 751, name: 'hyperprox', node: 'n1' } as any

test('a failed check after the update puts the old version back by itself and says so', async () => {
  const state = { api: '0.40.5', ok: false, restored: 0, models: [] }
  const { env, exec } = fakeEnv(state)
  const r = await runAppStep(env, exec, guestRef, 'app', appStepDetail('ollama', '0.40.19', 'a'.repeat(12), 'Ollama 0.40.5 → 0.40.19'), null, () => {})
  assert.equal(r.status, 'failed'); assert.equal(state.restored, 1)
  assert.match(r.reason!, /put 0\.40\.5 back/); assert.match(r.reason!, /is back to how it was/)
  assert.doesNotMatch(r.reason!, /docker compose|docker tag|hyperprox-previous/, 'no manual docker commands')
})

test('a passing check does not touch the old version; a person\'s "Roll back" puts it back and names it', async () => {
  const state = { api: '0.40.5', ok: true, restored: 0, models: [] }
  const { env, exec } = fakeEnv(state)
  const ok = await runAppStep(env, exec, guestRef, 'app', appStepDetail('ollama', '0.40.19', 'a'.repeat(12), 'Ollama'), null, () => {})
  assert.equal(ok.status, 'ok'); assert.equal(state.restored, 0)
  const back = await restoreApp(env, exec, guestRef, 'ollama', 'a'.repeat(12), () => {})
  assert.equal(back.ok, true); assert.equal(back.version, '0.40.5'); assert.equal(state.restored, 1)
  assert.equal((await restoreApp(env, exec, guestRef, 'nope', 'a'.repeat(12), () => {})).ok, false)
})
