// deploy.sh: nothing that can still fail (typecheck, API build, frontend build, the static-asset check) runs
// after the live database is migrated. A failed build must leave the database as the running API expects it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const lines = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'deploy.sh'), 'utf8').split('\n')
const at = (re: RegExp): number => {
  const i = lines.findIndex(l => !l.trim().startsWith('#') && re.test(l))
  assert.ok(i >= 0, `deploy.sh has no line matching ${re}`)
  return i
}

test('deploy.sh builds and checks everything before it migrates the database, and migrates before it restarts', () => {
  const generate = at(/prisma generate/)
  const tsc = at(/npx tsc -p tsconfig\.json/)
  const next = at(/npx next build/)
  const staticCheck = at(/The build is incomplete/)
  const migrate = at(/prisma migrate deploy/)
  const restart = at(/hyperprox-release activate/)
  assert.ok(generate < tsc, 'the Prisma client is generated before the API is compiled against it')
  for (const [name, i] of [['the API build', tsc], ['the frontend build', next], ['the static-asset check', staticCheck]] as const) {
    assert.ok(i < migrate, `${name} (line ${i + 1}) runs before prisma migrate deploy (line ${migrate + 1})`)
  }
  assert.ok(migrate < restart, 'the database is migrated before the new API starts')
  assert.equal(lines.filter(l => !l.trim().startsWith('#') && /prisma migrate deploy/.test(l)).length, 1)
  assert.ok(lines.some(l => /^set -euo pipefail/.test(l)), 'any failing step stops the deploy')
})

// The busy check runs again after the build and immediately before the restart: a build takes minutes, and a job
// that started meanwhile must be waited for, not cut off by the restart.
test('deploy.sh asks whether HyperProx is busy before the build, after it, and immediately before the restart', () => {
  const calls = lines.map((l, i) => (!l.trim().startsWith('#') && /^wait_until_idle\b/.test(l.trim()) ? i : -1)).filter(i => i >= 0)
  assert.ok(calls.length >= 3, `wait_until_idle is called ${calls.length} times, expected 3`)
  const restart = at(/hyperprox-release activate/)
  const build = at(/npx next build/)
  const liveDeps = at(/Updating the live dependencies/)
  assert.ok(calls[0] < build, 'asked before the build')
  assert.ok(calls.some(i => i > build && i < liveDeps), 'asked again after the build, before anything live changes')
  const last = calls[calls.length - 1]
  assert.ok(last < restart && restart - last <= 3, `asked again right before the restart (line ${last + 1} vs ${restart + 1})`)
})

test('the busy check refuses while a job is registered, with nothing restarted', () => {
  const src = lines.join('\n')
  const start = src.indexOf('busy_report() {')
  const end = src.indexOf('\nwait_until_idle\n')
  assert.ok(start > 0 && end > start)
  const dir = fs.mkdtempSync(path.join(process.env.HPX_TEST_TMP_BASE ?? require('node:os').tmpdir(), 'busy-'))
  const busy = path.join(dir, 'busy'); fs.mkdirSync(busy)
  const run = () => require('node:child_process').spawnSync('bash', ['-c', `set -euo pipefail; cd "${dir}"; BUSY_DIR="${busy}"; ${src.slice(start, end)}\nwait_until_idle; echo idle`], { encoding: 'utf8', env: { ...process.env, HYPERPROX_DEPLOY_WAIT_MIN: '0' } })
  assert.match(run().stdout, /idle/)
  fs.writeFileSync(path.join(busy, 'plex-update.json'), '{"label":"app update (Plex)","detached":true}')
  const r = run()
  assert.equal(r.status, 1)
  assert.match(r.stderr, /Not deploying: HyperProx is busy[\s\S]*app update \(Plex\)[\s\S]*Nothing live was restarted/)
})

// The flag that makes the API start nothing new is raised BEFORE the last look at what is running, held through the
// switch, and lowered when the script ends however it ends.
test('deploy.sh holds the "updating" flag from the look after the build through the switch and its health check', () => {
  const holds = lines.map((l, i) => (!l.trim().startsWith('#') && /^wait_until_idle hold\b/.test(l.trim()) ? i : -1)).filter(i => i >= 0)
  assert.equal(holds.length, 2, 'the check after the build and the check right before the restart both hold the flag')
  const build = at(/npx next build/)
  const liveDeps = at(/Updating the live dependencies/)
  const migrate = at(/prisma migrate deploy/)
  const restart = at(/hyperprox-release activate/)
  assert.ok(holds[0] > build && holds[0] < liveDeps && holds[0] < migrate, 'the flag is up before anything live changes')
  assert.ok(holds[1] < restart && restart - holds[1] <= 3)
  const lower = lines.findIndex((l, i) => i > restart && /^lower_flag\b/.test(l.trim()))
  assert.ok(lower > restart, 'the flag comes down after the switch and its health check')
  assert.ok(lines.some(l => /^trap .*lower_flag.* EXIT/.test(l.trim())), 'and on any exit: a failed build, a rollback, a signal')
})

test('the flag is up while idle is confirmed, down while waiting, and always gone when the script ends', () => {
  const src = lines.join('\n')
  const start = src.indexOf('busy_report() {')
  const end = src.indexOf('\nwait_until_idle\n')
  const dir = fs.mkdtempSync(path.join(process.env.HPX_TEST_TMP_BASE ?? require('node:os').tmpdir(), 'flagdeploy-'))
  const busy = path.join(dir, 'busy'); fs.mkdirSync(busy)
  const flag = path.join(dir, 'deploying')
  const run = (extra: string) => require('node:child_process').spawnSync('bash', ['-c', `set -euo pipefail; cd "${dir}"; BUSY_DIR="${busy}"; ${src.slice(start, end)}\n${extra}`], { encoding: 'utf8', env: { ...process.env, HYPERPROX_DEPLOY_FLAG: flag, HYPERPROX_DEPLOY_WAIT_MIN: '0' } })
  const idle = run('wait_until_idle hold; [ -f "$DEPLOY_FLAG" ] && echo flag-up')
  assert.match(idle.stdout, /flag-up/)
  assert.equal(fs.existsSync(flag), false, 'gone once the script ends')
  fs.writeFileSync(path.join(busy, 'job.json'), '{"label":"an Updates run","detached":true}')
  const busyRun = run('wait_until_idle hold; echo not-reached')
  assert.equal(busyRun.status, 1)
  assert.doesNotMatch(busyRun.stdout, /not-reached/)
  assert.equal(fs.existsSync(flag), false, 'down while it refuses: a running job can still be finished or resumed')
  const failing = run('wait_until_idle hold 2>/dev/null; false')
  assert.notEqual(failing.status, 0)
  assert.equal(fs.existsSync(flag), false)
})
