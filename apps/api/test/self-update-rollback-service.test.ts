// The API's side of "roll back to the previous version": what the preview lists from releases/, what refuses it
// (a run or plug-in job in progress, local changes, a database migration the older build lacks, no earlier
// build, a build that is not older than the live one), that a rollback is audited before it launches, and that
// the confirmed, admin-only, never-a-token rules cover it. Also the jobs guard on a normal update. Nothing real runs.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SelfUpdateService, RefusedError, type SelfUpdateDeps } from '../src/lib/self-update/service'
import type { Shell } from '../src/lib/self-update/shell'
import type { UpdateJob } from '../src/lib/self-update/state'
import { requiredRole, needsReconfirm } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'

const A = 'a'.repeat(40), B = 'b'.repeat(40)
const OLD = '20261110-010203-aaaaaaa', NEW = '20261120-010203-bbbbbbb'
const dirs: string[] = []
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

interface W { dirty: string; migrations: number; head: string; jobs: string[] | null }

function build(over: Partial<W> = {}, setup?: (releases: string) => void, deps: Partial<SelfUpdateDeps> = {}) {
  const w: W = { dirty: '', migrations: 0, head: B, jobs: [], ...over }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpx-su-rb-')); dirs.push(dir)
  fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"0.9.1-beta"}')
  fs.writeFileSync(path.join(dir, '.env'), 'POSTGRES_PASSWORD=pw-not-real-123456\n')
  const lockFile = path.join(dir, 'deploy.lock'); fs.writeFileSync(lockFile, '')
  const rel = path.join(dir, 'releases')
  for (const id of [OLD, NEW]) { fs.mkdirSync(path.join(rel, id, 'frontend'), { recursive: true }); fs.mkdirSync(path.join(rel, id, 'api-dist'), { recursive: true }) }
  fs.symlinkSync(path.join(rel, NEW), path.join(rel, 'current'))
  fs.writeFileSync(path.join(rel, 'previous'), OLD + '\n')
  setup?.(rel)
  const sh: Shell = {
    async run(cmd, args) {
      const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
      if (cmd === 'git') {
        args = args.filter((x, i) => !(x === '-c' || args[i - 1] === '-c'))
        if (args[0] === 'rev-parse') {
          const r = args[args.length - 1]
          if (r === 'HEAD') return ok(w.head + '\n')
          if (r.startsWith('aaaaaaa')) return ok(A + '\n')
          if (r.startsWith('bbbbbbb')) return ok(B + '\n')
          return { code: 1, stdout: '', stderr: '' }
        }
        if (args[0] === 'symbolic-ref') return ok('main\n')
        if (args[0] === 'describe') return ok((args[args.length - 1] === A ? 'v0.9.0-beta' : 'v0.9.1-beta') + '\n')
        if (args[0] === 'show') return ok(JSON.stringify({ version: args[1].startsWith(A) ? '0.9.0-beta' : '0.9.1-beta' }))
        if (args[0] === 'status') return ok(w.dirty)
        if (args[0] === 'diff') return ok(Array.from({ length: w.migrations }, (_, i) => `apps/api/prisma/migrations/2026112${i}_x/migration.sql`).join('\n'))
      }
      if (cmd === 'df') return ok('h\n/dev/x 1 1 50000000 1% /\n')
      if (cmd === 'flock') return ok()
      if (cmd === 'systemctl') return ok()
      return { code: 1, stdout: '', stderr: 'unexpected' }
    },
  }
  const audits: Array<[string, any]> = [], launched: UpdateJob[] = []
  const d: SelfUpdateDeps = {
    dir, dataDir: path.join(dir, 'data', 'self-update'), sh,
    config: { repoUrl: 'https://github.com/example/hyperprox.git', mirrorUrl: null, trustedKeys: null, allowInsecure: false },
    upstreams: () => [], isUnlocked: () => true, publish: async () => undefined, audit: async (a, x) => { audits.push([a, x]) },
    launch: async j => { launched.push(j) }, lockFile, backupDir: path.join(dir, 'bk'), runningSha: 'bbbbbbb',
    runningJobs: async () => w.jobs, ...deps,
  }
  return { svc: new SelfUpdateService(d), w, audits, launched, dir }
}

test('the preview names the kept previous build, its commit and version, and lists what is kept', async () => {
  const { svc } = build()
  const p = await svc.rollbackPreview()
  assert.equal(p.refusals.length, 0, JSON.stringify(p.refusals))
  assert.equal(p.target?.id, OLD); assert.equal(p.target?.sha, A); assert.equal(p.target?.label, 'v0.9.0-beta')
  assert.equal(p.current?.id, NEW)
  assert.deepEqual(p.releases.map(r => [r.id, r.live, r.previous]), [[NEW, true, false], [OLD, false, true]])
  assert.match(p.steps.join('\n'), /Nothing is built and the database is not touched/)
})

test('refused: local changes, a running job, a migration the older build lacks, no earlier build, a locked HyperProx', async () => {
  const codes = async (b: ReturnType<typeof build>) => (await b.svc.rollbackPreview()).refusals.map(r => r.code)
  assert.ok((await codes(build({ dirty: ' M apps/api/src/index.ts\n' }))).includes('dirty'))
  assert.ok((await codes(build({ jobs: ['update job running'] }))).includes('job_running'))
  assert.ok((await codes(build({ jobs: ['file copy running'] }))).includes('job_running'), 'a file copy counts too')
  assert.ok((await codes(build({ jobs: null }))).includes('jobs_unreadable'), 'unreadable job tables refuse rather than guess')
  assert.ok((await codes(build({ migrations: 2 }))).includes('migrations'))
  assert.ok((await codes(build({}, rel => fs.rmSync(path.join(rel, 'previous'))))).includes('no_previous'))
  assert.ok((await codes(build({}, undefined, { isUnlocked: () => false }))).includes('locked'))
})

test('after a rollback "previous" names the newer build: that is an update, not a second rollback', async () => {
  const b = build({}, rel => { fs.rmSync(path.join(rel, 'current')); fs.symlinkSync(path.join(rel, OLD), path.join(rel, 'current')); fs.writeFileSync(path.join(rel, 'previous'), NEW + '\n') })
  const p = await b.svc.rollbackPreview()
  assert.equal(p.target, null)
  assert.ok(p.refusals.some(r => r.code === 'no_previous'))
})

test('rollback: audited before it launches; the job names the release, the older commit, and kind rollback', async () => {
  const b = build()
  const st = await b.svc.rollback('admin@example.com', OLD)
  assert.equal(b.audits[0][0], 'self-update.start'); assert.equal(b.audits[0][1].kind, 'rollback'); assert.equal(b.audits[0][1].release, OLD)
  assert.equal(b.launched.length, 1)
  const j = b.launched[0]
  assert.equal(j.kind, 'rollback'); assert.equal(j.releaseId, OLD); assert.equal(j.target.sha, A); assert.equal(j.from.sha, B)
  assert.equal(st.kind, 'rollback')
  assert.deepEqual(st.steps.filter(s => s.status === 'skipped').map(s => s.id), ['build', 'migrate'], 'nothing is built or migrated')
})

test('rollback: a release other than the one previewed, or any refusal, starts nothing', async () => {
  const b = build()
  await assert.rejects(() => b.svc.rollback('admin@example.com', NEW), (e: any) => e instanceof RefusedError && e.refusals.some(r => r.code === 'stale_target'))
  const c = build({ jobs: ['plug-in job running'] })
  await assert.rejects(() => c.svc.rollback('admin@example.com', OLD), (e: any) => e instanceof RefusedError && e.refusals.some(r => r.code === 'job_running'))
  assert.equal(b.launched.length + c.launched.length, 0)
  assert.equal(b.audits.length + c.audits.length, 0, 'a refused rollback leaves no start row')
})

test('the rollback route is admin only, re-confirmed on the page, and never an API token', () => {
  assert.equal(requiredRole('POST', '/api/self-update/rollback'), 'admin')
  assert.equal(needsReconfirm('POST', '/api/self-update/rollback'), true)
  assert.equal(tokenForbidden('POST', '/api/self-update/rollback'), true)
})
