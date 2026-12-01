// The Updates page's reads ask again until the server's "still reading" is over; a timeout banner never shows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { joinUrl, isReading } from '../lib/updates-read'

test('joining a read in progress: refresh is dropped and join=1 added', () => {
  assert.equal(joinUrl('/api/updates/targets?refresh=1'), '/api/updates/targets?join=1')
  assert.equal(joinUrl('/api/updates/plan?scope=guests&approve=a'), '/api/updates/plan?scope=guests&approve=a&join=1')
  assert.equal(joinUrl('/api/updates/inventory'), '/api/updates/inventory?join=1')
})

test('only a 202 "reading" answer is a read in progress', () => {
  assert.equal(isReading({ ok: true, status: 202, body: { reading: true } }), true)
  assert.equal(isReading({ ok: true, status: 200, body: { nodes: [] } }), false)
  assert.equal(isReading({ ok: false, status: 0, body: null }), false)
})
