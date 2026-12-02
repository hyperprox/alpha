// The Updates header never shows numbers read before the last update finished, and the finished-run line counts the
// machines from the run's report (a job read from the list has no steps), however the run paused or restarted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { olderThanJob, statusLine, finishedLine, outcomeCounts, RECHECK_TEXT } from '../lib/updates-simple'

const row: any = { cluster: { id: 'home', name: 'Home', kind: 'home' }, at: '2026-01-10T02:25:00Z', result: 'ok', lastOkAt: '2026-01-10T02:25:00Z', targets: [{ kind: 'node', name: 'node-a', packages: 3, security: ['x'], kernel: false, rebootNeeded: false, held: 0 }], unread: [], available: 25, packages: 90, security: 4 }
const job = (extra: object = {}): any => ({ id: 'j1', trigger: 'manual', status: 'done', plan: { items: [] }, steps: [], startedAt: '2026-01-10T02:38:00Z', finishedAt: '2026-01-10T03:51:00Z',
  report: { summary: 'Updates finished: 5 ok', changed: [{ target: '216', packages: 7 }, { target: '231', packages: 3 }, { target: 'node-a', packages: 39 }], skipped: [], rebootsPending: [], items: [{ id: 'guest:216', label: 'a', status: 'ok' }, { id: 'node:node-a:reboot', label: 'Reboot', status: 'ok' }] }, ...extra })

test('numbers read before the job finished are stale; later ones are not', () => {
  assert.equal(olderThanJob(row.at, job()), true)
  assert.equal(olderThanJob('2026-01-10T03:55:00Z', job()), false)
  assert.equal(olderThanJob(row.at, job({ trigger: 'dry-run' })), false)
  assert.equal(olderThanJob(row.at, null), false)
})

test('a stale check shows re-checking, never a count', () => {
  const s = statusLine({ row, checking: false, phase: null, job: null, loaded: true, staleAfterJob: true })
  // Shown, stamped as being from before the update, never as a current count; the page re-checks behind it.
  assert.match(s.text, /25 machines had updates .* ago/)
  assert.match(s.sub, /before the last update/)
  assert.ok(!/machines? (have|has) updates/.test(s.text))
  const ok = statusLine({ row, checking: false, phase: null, job: null, loaded: true })
  assert.match(ok.text, /25 machines have updates/)
})

test('machines updated come from the report, not the empty steps of a listed job', () => {
  assert.deepEqual(outcomeCounts(job()), { ok: 3, failed: 0 })
  assert.match(finishedLine(job())!, /3 machines updated, no failures/)
  assert.doesNotMatch(finishedLine(job())!, /\b0 machines updated/)
})

test('without a report the steps still count', () => {
  const j: any = { ...job({ report: null }), steps: [{ target: '216', status: 'ok', seq: 1 }, { target: 'cluster', status: 'ok', seq: 2 }] }
  assert.deepEqual(outcomeCounts(j), { ok: 1, failed: 0 })
})

test('a failed item in the report is counted as needing a look', () => {
  const j = job({ status: 'failed', report: { ...job().report, items: [{ id: 'guest:216', label: 'a', status: 'failed' }] } })
  assert.match(finishedLine(j)!, /3 machines updated, 1 needs a look/)
})
