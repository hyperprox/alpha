// =============================================================================
//  HyperProx — self-update: roll back to the previous version
//
//  Runs in the updater process (updater-main.ts), like an update, so the API can restart under it.
//
//  deploy.sh keeps the newest few builds in releases/. A rollback does not rebuild anything: it switches to the
//  build that was live before (releases/previous) with bin/hyperprox-release, the same one-restart switch and
//  health gate an update ends with, and checks out that build's commit so git, the version shown and the next
//  check all agree with what runs.
//
//    1 preflight  disk space; the tree is clean; HEAD is still what was previewed; the release is whole
//    2 backup     pg_dump, as before an update (a rollback is a change too)
//    3 fetch      (shown as "check out") the release's commit exists locally and adds no database
//                 migration the current version has: code older than the database it runs on is refused
//    4 restart    bin/hyperprox-release activate <release>: switch, restart once, health gate
//    5 health     the API answers with the previous commit, the web app and the sign-in page answer
//
//  If the switch fails, hyperprox-release puts the build that was running back by itself; the commit is checked
//  out again to match, and the state says "rolled back" (the rollback did not happen). The database is never
//  restored by a rollback: it refuses instead when the database would not fit the older code.
//
//  Builtins only (see state.ts).
// =============================================================================

import fs from 'fs'
import path from 'path'
import type { RunOptions } from './shell'
import { healthCheck, pruneBackups, readEnv, type RunnerDeps } from './runner'
import { type StepId, type UpdateJob, type UpdateState } from './state'

const SHA = /^[0-9a-f]{40}$/
const MIGRATIONS = 'apps/api/prisma/migrations'
const RELEASE_ID = /^\d{8}-\d{6}-[0-9a-f]{7,40}$/

class Failure extends Error { constructor(public step: StepId, message: string) { super(message) } }

export async function runRollback(job: UpdateJob, d: RunnerDeps): Promise<UpdateState> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const now = d.now ?? (() => new Date())
  const st = d.state
  const say = (l: string) => st.line(d.redact(l))
  const short = (s: string) => s.slice(0, 7)
  const setStep = (id: StepId, status: 'running' | 'done' | 'failed' | 'skipped', detail?: string) => st.update(s => {
    const x = s.steps.find(y => y.id === id)!
    x.status = status
    if (status === 'running') x.startedAt = now().toISOString()
    else x.finishedAt = now().toISOString()
    if (detail !== undefined) x.detail = d.redact(detail)
  })
  const run = async (step: StepId, cmd: string, args: string[], opts: RunOptions & { quiet?: boolean; ok?: number[] } = {}) => {
    const r = await d.sh.run(cmd, args, { cwd: job.dir, ...opts, onLine: opts.onLine ?? (opts.quiet ? undefined : say) })
    if (!(opts.ok ?? [0]).includes(r.code)) {
      const why = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')
      throw new Failure(step, `${cmd} ${args[0] ?? ''} exited ${r.code}${why ? `: ${d.redact(why)}` : ''}`)
    }
    return r
  }
  const git = (step: StepId, args: string[], opts: RunOptions & { quiet?: boolean; ok?: number[] } = {}) =>
    run(step, 'git', ['-c', 'protocol.ext.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fileMode=false', ...args],
        { ...opts, env: { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false', ...(opts.env ?? {}) } })
  const checkout = (sha: string, step: StepId) => job.from.branch
    ? git(step, ['checkout', '--quiet', '-B', job.from.branch, sha], { quiet: true })
    : git(step, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', sha], { quiet: true })

  let checkedOut = false
  let current: StepId = 'preflight'
  let switchScript: string | null = null
  const releaseId = job.releaseId ?? ''
  const releases = path.join(job.dir, 'releases')

  say(`Rolling HyperProx back from ${job.from.version} (${short(job.from.sha)}) to ${job.target.label} (${short(job.target.sha)}), started by ${job.by}`)

  try {
    if (!SHA.test(job.target.sha) || !SHA.test(job.from.sha)) throw new Failure('preflight', 'The job names a commit that is not a full commit id.')
    if (!RELEASE_ID.test(releaseId)) throw new Failure('preflight', `"${releaseId}" is not a release folder name.`)

    // --- 1 preflight
    current = 'preflight'; setStep('preflight', 'running')
    const df = await run('preflight', 'df', ['-Pk', job.dir], { quiet: true })
    const freeMiB = Math.floor(Number((df.stdout.trim().split('\n').pop() ?? '').split(/\s+/)[3]) / 1024)
    if (!Number.isFinite(freeMiB)) throw new Failure('preflight', 'Could not read the free disk space.')
    if (freeMiB < job.minFreeMiB) throw new Failure('preflight', `Only ${freeMiB} MiB free where HyperProx is installed; a rollback needs ${job.minFreeMiB} MiB (a database backup and a restart).`)
    const dirty = (await git('preflight', ['status', '--porcelain', '--untracked-files=no'], { quiet: true })).stdout.trim()
    if (dirty) throw new Failure('preflight', `The install has local changes, so it was not rolled back: ${dirty.split('\n').slice(0, 10).map(l => l.trim()).join(', ')}`)
    const head = (await git('preflight', ['rev-parse', 'HEAD'], { quiet: true })).stdout.trim()
    if (head !== job.from.sha) throw new Failure('preflight', `The install is at ${short(head)}, not ${short(job.from.sha)} as when this rollback was previewed. Preview it again.`)
    for (const need of ['frontend', 'api-dist']) {
      if (!fs.existsSync(path.join(releases, releaseId, need))) throw new Failure('preflight', `The release ${releaseId} is not whole (no ${need}), so it cannot be switched to.`)
    }
    if (!fs.existsSync(path.join(job.dir, 'bin', 'hyperprox-release'))) throw new Failure('preflight', 'This install has no bin/hyperprox-release, so it cannot switch releases.')
    setStep('preflight', 'done', `${freeMiB} MiB free, no local changes, release ${releaseId} is whole`)

    // --- 2 backup
    current = 'backup'; setStep('backup', 'running')
    const env = readEnv(path.join(job.dir, '.env'))
    if (!env.POSTGRES_USER || !env.POSTGRES_DB) throw new Failure('backup', 'POSTGRES_USER and POSTGRES_DB are not in .env, so the database could not be backed up.')
    fs.mkdirSync(job.backupDir, { recursive: true, mode: 0o700 })
    fs.chmodSync(job.backupDir, 0o700)
    const safeVer = job.from.version.replace(/[^0-9A-Za-z.+-]/g, '_')
    const backupFile = path.join(job.backupDir, `hyperprox-pre-update-${safeVer}-${short(job.from.sha)}-rollback.sql`)
    const partial = `${backupFile}.partial`
    await run('backup', 'docker', ['exec', 'hyperprox-postgres', 'pg_dump', '-U', env.POSTGRES_USER, '-d', env.POSTGRES_DB, '--no-owner'], { stdoutFile: partial, quiet: true, timeoutMs: 15 * 60_000 })
    const size = fs.statSync(partial).size
    const fd = fs.openSync(partial, 'r')
    let tail = ''
    try { const len = Math.min(4096, size); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); tail = buf.toString('utf8') } finally { fs.closeSync(fd) }
    if (!/PostgreSQL database dump complete/.test(tail)) throw new Failure('backup', 'The database backup did not finish (no "dump complete" at its end).')
    fs.renameSync(partial, backupFile)
    fs.chmodSync(backupFile, 0o600)
    st.update(s => { s.backupFile = backupFile })
    pruneBackups(job.backupDir, job.keepBackups, backupFile)
    await git('backup', ['update-ref', 'refs/hyperprox-update/previous', job.from.sha], { quiet: true })
    setStep('backup', 'done', `${backupFile} (${size} bytes); current commit ${short(job.from.sha)} saved`)

    // --- 3 the commit, and whether the database fits it
    current = 'fetch'; setStep('fetch', 'running')
    await git('fetch', ['cat-file', '-e', `${job.target.sha}^{commit}`], { quiet: true })
    const added = (await git('fetch', ['diff', '--name-only', '--diff-filter=A', job.target.sha, job.from.sha, '--', MIGRATIONS], { quiet: true, ok: [0, 128] })).stdout
    const n = added.split('\n').filter(l => /\/migration\.sql$/.test(l)).length
    if (n > 0) throw new Failure('fetch', `The running version added ${n} database migration${n === 1 ? '' : 's'} that ${job.target.label} does not have. Migrations only go forward, so the older version could not run against this database, and a rollback does not restore the database. Nothing was changed.`)
    // The switch script of the version that is running now: the older checkout may not have one that works.
    const stage = path.join(job.dir, 'data', 'self-update', `rollback-${job.id}`)
    fs.mkdirSync(stage, { recursive: true, mode: 0o700 })
    switchScript = path.join(stage, 'hyperprox-release')
    fs.copyFileSync(path.join(job.dir, 'bin', 'hyperprox-release'), switchScript)
    fs.chmodSync(switchScript, 0o700)
    await checkout(job.target.sha, 'fetch')
    checkedOut = true
    setStep('fetch', 'done', `${job.target.label} checked out; no database migration differs`)

    // --- 4 switch (hyperprox-release restarts once and gates on health; it puts the old release back if it fails)
    current = 'restart'; setStep('restart', 'running')
    const r = await d.sh.run('bash', [switchScript, 'activate', releaseId], {
      cwd: job.dir, env: { HYPERPROX_DIR: job.dir, HPX_HEALTH_TIMEOUT: String(Math.max(30, Math.round(job.health.timeoutMs / 1000))), NO_COLOR: '1' },
      timeoutMs: 15 * 60_000, onLine: say,
    })
    if (r.code !== 0) throw new Failure('restart', `The switch to release ${releaseId} did not come up healthy (exit ${r.code}).`)
    setStep('restart', 'done')

    // --- 5 health
    current = 'health'; setStep('health', 'running')
    const h = await healthCheck(job, d, job.target.sha, sleep)
    if (!h.ok) throw new Failure('health', h.why)
    setStep('health', 'done', h.why)
    setStep('rollback', 'skipped')
    st.update(s => { s.status = 'succeeded'; s.finishedAt = now().toISOString(); s.summary = `HyperProx is back on ${job.target.label} (${short(job.target.sha)}). The database was not changed.` })
    say(`✓ ${st.get().summary}`)
    cleanup(switchScript)
    st.flush()
    return st.get()
  } catch (e: any) {
    const failedStep: StepId = e instanceof Failure ? e.step : current
    const why = d.redact(String(e?.message ?? e))
    setStep(failedStep, 'failed', why)
    for (const x of st.get().steps) if (x.status === 'pending' && x.id !== 'rollback') setStep(x.id, 'skipped')
    say(`✗ ${why}`)
    if (!checkedOut) {
      setStep('rollback', 'skipped', 'Nothing had been changed.')
      st.update(s => { s.status = 'failed'; s.finishedAt = now().toISOString(); s.summary = `The rollback stopped before anything was changed: ${why}` })
      cleanup(switchScript)
      st.flush()
      return st.get()
    }
  }

  // The switch failed: hyperprox-release has already put the release that was running back. Match git to it and check it.
  setStep('rollback', 'running')
  say(`↩ Undoing the rollback: back to ${job.from.version} (${short(job.from.sha)})`)
  try {
    await checkout(job.from.sha, 'rollback')
    const h = await healthCheck(job, d, job.from.sha, sleep)
    if (!h.ok) throw new Failure('rollback', `The version that was running is back in git but not healthy: ${h.why}`)
    setStep('rollback', 'done', `Back on ${job.from.version} (${short(job.from.sha)}); the database was not touched`)
    st.update(s => { s.status = 'rolled-back'; s.finishedAt = now().toISOString(); s.summary = `The rollback did not work and was undone: HyperProx is still ${job.from.version} (${short(job.from.sha)}). The database was not touched.` })
  } catch (e: any) {
    const why = d.redact(String(e?.message ?? e))
    setStep('rollback', 'failed', why)
    st.update(s => {
      s.status = 'rollback-failed'; s.finishedAt = now().toISOString()
      s.summary = `The rollback failed, and putting the running version back failed too: ${why} The commit that was running is saved as refs/hyperprox-update/previous` +
        (s.backupFile ? ` and the database backup is ${s.backupFile}.` : '.') + ' Run deploy.sh by hand once it is fixed.'
    })
  }
  cleanup(switchScript)
  say(`${st.get().status === 'rolled-back' ? '↩' : '✗'} ${st.get().summary}`)
  st.flush()
  return st.get()
}

function cleanup(script: string | null) {
  if (script) { try { fs.rmSync(path.dirname(script), { recursive: true, force: true }) } catch { /* left for the next run */ } }
}
