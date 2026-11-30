// "Update this app" on the page side: the words for each state of the flow, the plan query and the body that starts it,
// the refusals in plain words, which Catalogue apps get the button, and that the Ollama problem card now has the button
// instead of the "run the script yourself" text.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/app-update.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import type { UpdatesAppEntry, UpdatesJob, UpdatesStep } from '@hyperprox/types'
import { planQuery, startBody, startRefusal, updateLabel, viewOfJob } from '../lib/app-update'
import { entriesForRecipe } from '../components/catalogue/AppUpdates'
import { ProblemList } from '../components/plugins/ollama/OllamaPage'
import type { Problem } from '../components/plugins/ollama/logic'

const step = (seq: number, action: string, status: string, over: Partial<UpdatesStep> = {}): UpdatesStep =>
  ({ id: `s${seq}`, seq, target: '101', action, status, ...over } as UpdatesStep)
const job = (status: string, steps: UpdatesStep[], pauseReason?: string): UpdatesJob => ({ id: 'j1', status, steps, pauseReason } as unknown as UpdatesJob)

test('the button and the plan request name exactly one app', () => {
  assert.equal(updateLabel('Ollama', '0.40.19'), 'Update Ollama to 0.40.19')
  assert.equal(updateLabel('Ollama', null), 'Update Ollama')
  assert.equal(planQuery({ vmid: 101, provider: 'ollama' }), '/api/updates/apps/plan?vmid=101&provider=ollama&refresh=1')
  assert.equal(planQuery({ vmid: 101, provider: 'demo', key: 'abc123abc123', fix: ['fix:1:demo:abc123abc123:f1f1f1'] }), '/api/updates/apps/plan?vmid=101&provider=demo&refresh=1&key=abc123abc123&fix=fix%3A1%3Ademo%3Aabc123abc123%3Af1f1f1')
  assert.deepEqual(startBody({ select: ['guest:101:app:abc123abc123'], approve: ['app:101:demo:abc123abc123@1.2.0'], planHash: 'ab12' }), { mode: 'run', select: ['guest:101:app:abc123abc123'], approve: ['app:101:demo:abc123abc123@1.2.0'], planHash: 'ab12' })
  assert.deepEqual(Object.keys(startBody({ select: [], approve: [] })), ['mode', 'select', 'approve'], 'no hash, none sent')
})

test('a job, as the one app sees it: working, waiting, done, failed with the way back, rolled back', () => {
  assert.equal(viewOfJob(null, 101, 'Demo').stage, 'running')
  assert.equal(viewOfJob(job('awaiting-confirm', [step(1, 'snapshot', 'pending')]), 101, 'Demo').stage, 'awaiting')
  assert.match((viewOfJob(job('running', [step(1, 'snapshot', 'running')]), 101, 'Demo') as any).text, /Taking the snapshot/)
  assert.equal(viewOfJob(job('done', [step(1, 'snapshot', 'ok'), step(2, 'app', 'ok')]), 101, 'Demo').stage, 'done')
  const failed = viewOfJob(job('paused', [step(1, 'snapshot', 'ok', { detail: 'before updating' }), step(2, 'app', 'failed', { reason: 'updated, but the check failed' })]), 101, 'Demo')
  assert.deepEqual([failed.stage, (failed as any).canRollback, (failed as any).rolledBack], ['failed', true, false])
  assert.match((failed as any).text, /check failed/)
  const noSnap = viewOfJob(job('paused', [step(1, 'snapshot', 'ok', { detail: 'none possible: bind mounts' }), step(2, 'app', 'failed', { reason: 'x' })]), 101, 'Demo')
  assert.equal((noSnap as any).canRollback, false, 'no snapshot, no roll back button')
  const notPaused = viewOfJob(job('running', [step(1, 'snapshot', 'ok'), step(2, 'app', 'failed', { reason: 'x' })]), 101, 'Demo')
  assert.equal((notPaused as any).canRollback, false, 'only while the job is paused')
  const back = viewOfJob(job('paused', [step(1, 'snapshot', 'ok'), step(2, 'app', 'skipped', { reason: 'rolled back to hp-upd-1 by an admin' })]), 101, 'Demo')
  assert.deepEqual([back.stage, (back as any).rolledBack, (back as any).canRollback], ['failed', true, false])
})

test('refusals to start are in plain words, never the raw message', () => {
  assert.match(startRefusal({ status: 409, code: 'job_active' }), /Another update job is running/)
  assert.match(startRefusal({ status: 403, code: 'token_forbidden' }), /API token cannot/)
  assert.match(startRefusal({ status: 403 }), /admin role/)
  assert.equal(startRefusal({ status: 500, error: 'TypeError: x is not a function at foo.bar (file.js:1)' }), 'Could not start the update. Try again in a minute.')
})

const entry = (provider: string, name: string, over: Partial<UpdatesAppEntry> = {}): UpdatesAppEntry => ({
  vmid: 101, guestName: 'guest-101', node: 'node-a', guestType: 'lxc', snapshotCapable: true, targetId: `guest:101:app:abc123abc123`, updateAvailable: true,
  app: { provider, name, key: 'abc123abc123', installed: '1.0.0', latest: '1.2.0', location: '/opt/x', runAs: 'x', service: 'x.service', running: true, how: '', mode: 'manual', isSecurity: false, notes: [], issues: [], rollback: '', approvalId: null },
  ...over,
})

test('the Catalogue drawer offers the button only for this recipe\'s app, with a newer version, that the policy allows', () => {
  const r = { id: 'ollama', name: 'Ollama' }
  assert.equal(entriesForRecipe([entry('ollama', 'Ollama'), entry('meshcentral', 'MeshCentral')], r).length, 1)
  assert.equal(entriesForRecipe([entry('other', 'ollama')], r).length, 1, 'by name too')
  assert.equal(entriesForRecipe([entry('ollama', 'Ollama', { updateAvailable: false })], r).length, 0)
  const off = entry('ollama', 'Ollama'); off.app.mode = 'off'
  assert.equal(entriesForRecipe([off], r).length, 0)
})

test('the Ollama problem card has an Update button, and no longer tells you to run the script yourself', () => {
  const update: Problem = { id: 'update', severity: 'warn', title: 'Ollama 0.40.19 is available', detail: 'This Ollama runs 0.40.18. Update it here: a snapshot of its container is taken first where one is possible.',
    fix: null, help: null, app: { provider: 'ollama', vmid: 101, version: '0.40.19', label: 'Update to 0.40.19' } }
  const html = renderToStaticMarkup(<ProblemList problems={[update]} busy={null} onFix={() => {}} />)
  assert.match(html, /Update to 0\.40\.19/)
  assert.doesNotMatch(html, /install script again/)
  const unknown: Problem = { ...update, detail: 'cannot tell which container', app: null }
  assert.doesNotMatch(renderToStaticMarkup(<ProblemList problems={[unknown]} busy={null} onFix={() => {}} />), /Update to/)
})
