// Rolling HyperProx back to the kept previous build, against a pretend install (fakes/self-update.ts): the
// success path (no build, no migration, git put in step with the build), a refusal when the running version
// added a database migration, a failed switch being undone, a dirty tree or an incomplete build refused before
// anything changes, and the database never being restored by a rollback.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runRollback } from '../src/lib/self-update/rollback'
import { MemoryStateSink, initialState, type UpdateState } from '../src/lib/self-update/state'
import { redactorForInstall } from '../src/lib/self-update/redact'
import type { RunOptions, RunResult } from '../src/lib/self-update/shell'
import { FakeInstall, FROM, TO, type FakeOptions } from './fakes/self-update'

const RELEASE = '20261110-010203-bbbbbbb'

/** The pretend install, plus a releases/ folder and a hyperprox-release that switches (or fails to). */
class RollbackInstall extends FakeInstall {
  switchFails = false
  constructor(o: FakeOptions = {}, whole = true) {
    super(o)
    fs.mkdirSync(path.join(this.dir, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(this.dir, 'bin', 'hyperprox-release'), '#!/usr/bin/env bash\n')
    fs.mkdirSync(path.join(this.dir, 'releases', RELEASE, 'frontend'), { recursive: true })
    if (whole) fs.mkdirSync(path.join(this.dir, 'releases', RELEASE, 'api-dist'), { recursive: true })
    this.head = FROM; this.deployed = FROM
  }
  async run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
    if (cmd === 'bash' && path.basename(args[0]) === 'hyperprox-release') {
      this.calls.push(['bash', 'hyperprox-release', ...args.slice(1)].join(' '))
      opts.onLine?.('  switching')
      if (this.switchFails) { opts.onLine?.('✗ did not come up healthy'); return { code: 1, stdout: '', stderr: '' } }
      this.deployed = this.head
      return { code: 0, stdout: '', stderr: '' }
    }
    return super.run(cmd, args, opts)
  }
}

async function go(f: RollbackInstall) {
  const job = f.job({ kind: 'rollback', releaseId: RELEASE, target: { sha: TO, channel: 'stable', ref: RELEASE, label: 'v0.2.0-beta', version: '0.2.0-beta' } })
  const sink = new MemoryStateSink(initialState(job))
  const end = await runRollback(job, { sh: f, http: f.http, state: sink, redact: redactorForInstall(f.dir), sleep: async () => undefined })
  return { end, sink }
}
const step = (s: UpdateState, id: string) => s.steps.find(x => x.id === id)!.status

test('rollback: backs up, checks out the older commit, switches the kept build, builds and migrates nothing', async () => {
  const f = new RollbackInstall()
  try {
    const { end } = await go(f)
    assert.equal(end.status, 'succeeded', end.summary)
    for (const id of ['preflight', 'backup', 'fetch', 'restart', 'health']) assert.equal(step(end, id), 'done', id)
    for (const id of ['build', 'migrate', 'rollback']) assert.equal(step(end, id), 'skipped', id)
    assert.equal(f.head, TO, 'git is in step with the build that is live')
    assert.ok(f.calls.some(c => c === `bash hyperprox-release activate ${RELEASE}`))
    assert.ok(!f.calls.some(c => /deploy\.sh/.test(c)), 'nothing is rebuilt')
    assert.equal(f.restored, false, 'a rollback never restores the database')
    assert.ok(end.backupFile && fs.existsSync(end.backupFile) && /-rollback\.sql$/.test(end.backupFile), 'a database backup is taken first')
    assert.match(end.summary!, /back on v0\.2\.0-beta/i)
    assert.equal(end.kind, 'rollback')
  } finally { f.cleanup() }
})

test('rollback: refused, with nothing changed, when the running version added a database migration', async () => {
  const f = new RollbackInstall({ migrationsAdded: 1 })
  try {
    const { end } = await go(f)
    assert.equal(end.status, 'failed')
    assert.match(end.summary!, /added 1 database migration/)
    assert.equal(f.head, FROM, 'not checked out')
    assert.ok(!f.calls.some(c => c.startsWith('bash ')), 'nothing was switched')
    assert.equal(step(end, 'rollback'), 'skipped')
  } finally { f.cleanup() }
})

test('rollback: a switch that does not come up is undone, and git goes back to the running commit', async () => {
  const f = new RollbackInstall()
  f.switchFails = true
  try {
    const { end } = await go(f)
    assert.equal(end.status, 'rolled-back', end.summary)
    assert.equal(f.head, FROM, 'git is back on what was running')
    assert.equal(step(end, 'restart'), 'failed')
    assert.equal(step(end, 'rollback'), 'done')
    assert.match(end.summary!, /still 0\.2\.0-alpha/)
  } finally { f.cleanup() }
})

test('rollback: local changes or an incomplete kept build are refused before anything changes', async () => {
  const dirty = new RollbackInstall({ failAt: 'dirty' })
  const partial = new RollbackInstall({}, false)
  try {
    const a = await go(dirty)
    assert.equal(a.end.status, 'failed'); assert.match(a.end.summary!, /local changes/); assert.equal(dirty.head, FROM)
    const b = await go(partial)
    assert.equal(b.end.status, 'failed'); assert.match(b.end.summary!, /not whole/); assert.equal(partial.head, FROM)
    assert.ok(!partial.calls.some(c => c.includes('pg_dump')), 'no backup is taken for a rollback that cannot happen')
  } finally { dirty.cleanup(); partial.cleanup() }
})

test('rollback: a folder name that is not a release is refused', async () => {
  const f = new RollbackInstall()
  try {
    const job = f.job({ kind: 'rollback', releaseId: '../../etc', target: { sha: TO, channel: 'stable', ref: 'x', label: 'x', version: null } })
    const sink = new MemoryStateSink(initialState(job))
    const end = await runRollback(job, { sh: f, http: f.http, state: sink, redact: redactorForInstall(f.dir), sleep: async () => undefined })
    assert.equal(end.status, 'failed'); assert.match(end.summary!, /not a release folder name/)
  } finally { f.cleanup() }
})
