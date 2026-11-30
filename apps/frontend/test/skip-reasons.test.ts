// Why a guest is skipped, and the fix beside it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skipReason } from '../lib/skip-reasons'

test('excluded by policy links to the editor and shows the note', () => {
  const r = skipReason({ unmanagedReason: 'excluded', policyNote: 'busy host' })
  assert.match(r.text, /^Excluded by policy/)
  assert.equal(r.note, 'busy host')
  assert.deepEqual(r.fix, { kind: 'policy', label: 'Edit' })
})

test('a stopped guest offers update-while-stopped; opted in offers turning it off; never start offers the editor', () => {
  assert.deepEqual(skipReason({ unmanagedReason: 'not-running' }).fix, { kind: 'stopped-choice', on: true })
  assert.deepEqual(skipReason({ unmanagedReason: 'not-running', stoppedUpdate: true }).fix, { kind: 'stopped-choice', on: false })
  const n = skipReason({ unmanagedReason: 'not-running', neverStart: true, stoppedUpdate: true })
  assert.match(n.text, /never start/)
  assert.deepEqual(n.fix, { kind: 'policy', label: 'Edit' })
})

test('a Windows guest is not managed, not "stopped"', () => {
  const r = skipReason({ unmanagedReason: 'windows' })
  assert.equal(r.text, 'Not updated by HyperProx (Windows)')
  assert.equal(r.fix, null)
})
