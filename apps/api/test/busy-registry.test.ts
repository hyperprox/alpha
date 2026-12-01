// "Is anything running?" is one question with one answer (lib/busy.ts + the /run/hyperprox-busy markers), and every kind
// of job must be part of it: a deploy that restarts the API under an install leaves a half-made container. These tests
// fail when a new kind of job forgets to register.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DB_JOB_TABLES, NOT_JOBS, RESTART_RECOVERY_COVERED, currentBusy, dbJobsSource, registerBusySource, syncBusy } from '../src/lib/busy'
import { busyJobs } from '../src/lib/long-jobs'

const API = path.join(__dirname, '..')
const withDir = async (fn: (dir: string) => Promise<void> | void) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpx-busy-'))
  const was = process.env.HYPERPROX_BUSY_DIR
  process.env.HYPERPROX_BUSY_DIR = dir
  try { await fn(dir) } finally { if (was === undefined) delete process.env.HYPERPROX_BUSY_DIR; else process.env.HYPERPROX_BUSY_DIR = was; fs.rmSync(dir, { recursive: true, force: true }) }
}

test('every database model that is a job is counted, or says why it is not', () => {
  const schema = fs.readFileSync(path.join(API, 'prisma', 'schema.prisma'), 'utf8')
  const jobLike = [...schema.matchAll(/^model (\w+) \{/gm)].map(m => m[1]).filter(n => /(Job|Move|Plan|Step|Lock)$/.test(n))
  const counted = new Set(DB_JOB_TABLES.map(t => t.table))
  const missing = jobLike.filter(n => !counted.has(n) && !(n in NOT_JOBS))
  assert.deepEqual(missing, [], `a new job table must go in DB_JOB_TABLES (lib/busy.ts), or in NOT_JOBS with the reason: ${missing.join(', ')}`)
  for (const t of DB_JOB_TABLES) assert.match(schema, new RegExp(`^model ${t.table} \\{[\\s\\S]*?\\b${t.column}\\b`, 'm'), `${t.table}.${t.column} exists`)
})

test('every module that recovers from a restart is covered by the registry', () => {
  const found: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.ts$/.test(e.name) && /interrupted by (a |the )?(HyperProx )?restart/i.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(path.join(API, 'src'), p))
    }
  }
  walk(path.join(API, 'src'))
  const uncovered = found.filter(f => !(f in RESTART_RECOVERY_COVERED) && f !== 'index.ts' && f !== 'lib/busy.ts')
  assert.deepEqual(uncovered, [], `these recover from a restart, so a restart cuts their work short; register them in lib/busy.ts: ${uncovered.join(', ')}`)
  const index = fs.readFileSync(path.join(API, 'src', 'index.ts'), 'utf8')
  assert.match(index, /registerBusySource\('database-jobs'/)
  assert.match(index, /registerBusySource\('catalogue-installs'/)
  assert.match(index, /startBusyMirror\(/)
})

test('the mirror writes a marker while a source has work, names it, and removes it when idle', () => withDir(async dir => {
  let work: string[] = ['an install of wordpress']
  const off = registerBusySource('unit-test', () => work)
  try {
    await syncBusy()
    assert.deepEqual(busyJobs('busy-sources').map(j => j.label), ['an install of wordpress'])
    assert.ok(fs.existsSync(path.join(dir, 'src-unit-test.json')))
    work = []
    await syncBusy()
    assert.deepEqual(busyJobs('busy-sources'), [])
  } finally { off() }
  await syncBusy()
}))

test('a source that cannot answer counts as busy, not idle', async () => {
  const off = registerBusySource('broken', () => { throw new Error('db down') })
  try { assert.match((await currentBusy()).find(b => b.source === 'broken')!.labels[0], /could not be read.*counted as running/) } finally { off() }
})

test('database jobs: each table is asked, and a running one is named', async () => {
  const asked: string[] = []
  const db = { $queryRawUnsafe: async (q: string) => { asked.push(q); return [{ n: /FileCopyJob/.test(q) ? 2 : 0 }] } }
  const labels = await dbJobsSource(db)()
  assert.equal(asked.length, DB_JOB_TABLES.length)
  assert.deepEqual(labels, ['2 × a file copy are running'])
})

test('deploy.sh refuses while a source marker is there and names what is running', () => withDir(dir => {
  fs.writeFileSync(path.join(dir, 'src-catalogue-installs.json'), JSON.stringify({ id: 'src-catalogue-installs', owner: 'busy-sources', label: 'an install of wordpress', pid: process.pid, detached: false, at: '' }))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hpx-deploy-'))
  const r = spawnSync('bash', [path.join(API, '..', '..', 'deploy.sh')], { env: { ...process.env, HYPERPROX_DIR: tmp, HYPERPROX_DEPLOY_LOCK: path.join(tmp, 'lock'), HYPERPROX_BUSY_DIR: dir }, encoding: 'utf8', timeout: 30_000 })
  fs.rmSync(tmp, { recursive: true, force: true })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /an install of wordpress/)
  assert.match(r.stderr, /HYPERPROX_DEPLOY_WAIT_MIN/)
}))
