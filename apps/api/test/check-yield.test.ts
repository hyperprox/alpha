// Starting an update while the daily check reads: an app-only run does not stop the check unless it reads that guest; a run
// that has to wait is queued (the page asks again), never refused with "try again later".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appOnlyGuests, yieldToCheck, type CheckLike } from '../src/lib/updates/check-yield'

function check(over: Partial<CheckLike> & { stopsAfterMs?: number } = {}) {
  const calls = { abort: 0 }
  let running = true
  const c: CheckLike = {
    get running() { return running }, readingKeys: () => ['node:a', 'guest:200'], abort: () => { calls.abort++ },
    idle: () => new Promise<void>(r => setTimeout(() => { if (over.stopsAfterMs !== undefined) running = false; r() }, over.stopsAfterMs ?? 200)),
    ...over,
  } as CheckLike
  return { c, calls }
}

test('an app-only selection: its guests, and nothing for anything else', () => {
  assert.deepEqual(appOnlyGuests(['guest:700:app:aaaaaaaaaaaa']), [700])
  assert.equal(appOnlyGuests(['guest:700:app:aaaaaaaaaaaa', 'node:a']), null)
  assert.equal(appOnlyGuests(['guest:700:compose:/opt/x']), null)
  assert.equal(appOnlyGuests(null), null)
})

test('no check running: go at once', async () => {
  assert.equal(await yieldToCheck({ running: false, readingKeys: () => [], abort() {}, idle: async () => {} }, null), 'go')
})

test('an app-only run in a guest the check is not reading: go, the check is left alone', async () => {
  const { c, calls } = check()
  assert.equal(await yieldToCheck(c, [700], 50), 'go')
  assert.equal(calls.abort, 0)
})

test('an app-only run in the guest the check is reading: the check is stopped; once it has stopped, go', async () => {
  const { c, calls } = check({ stopsAfterMs: 5 })
  assert.equal(await yieldToCheck(c, [200], 500), 'go')
  assert.equal(calls.abort, 1)
})

test('a check that does not stop in time: queued, not refused', async () => {
  const { c } = check()
  assert.equal(await yieldToCheck(c, null, 20), 'queued')
})

import { confirmWords } from '../src/lib/updates/app-update'
test('the confirmation says HyperProx puts the old version back when the app can be rolled back', () => {
  const e = { vmid: 751, guestName: 'hyperprox', app: { name: 'Ollama', installed: '0.40.5', autoRestore: true } }
  assert.match(confirmWords(e, '0.40.19', true), /If the check fails, HyperProx puts 0\.40\.5 back by itself\./)
  assert.match(confirmWords({ ...e, app: { ...e.app, autoRestore: false } }, '0.40.19', true), /offered a roll back to the snapshot/)
})
