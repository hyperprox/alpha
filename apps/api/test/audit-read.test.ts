// The audit page's data: newest first, who and when shown, filtered by person, no secret-looking values, admin only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shapeAudit, shapeAuditPage, resultOf, AUDIT_PAGE_MAX } from '../src/lib/audit-read'
import { requiredRole } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'

const row = (id: string, action: string, details: unknown, min = 0) => ({ id, action, resource: 'r', details, createdAt: new Date(Date.UTC(2026, 0, 1, 12, min)) })

test('a row shows when, who, the API token that did it, and how it went', () => {
  const e = shapeAudit(row('1', 'token.create', { by: 'sam@example.com', tokenName: 'nightly', ok: true }))
  assert.equal(e.at, '2026-01-01T12:00:00.000Z')
  assert.equal(e.by, 'sam@example.com')
  assert.equal(e.tokenName, 'nightly')
  assert.equal(e.result, 'ok')
})

test('a value under a secret-looking key never reaches the page, even in an old row', () => {
  const e = shapeAudit(row('1', 'x', { by: 'a@b.co', password: 'hunter2', apiKey: 'k', token: 't', name: 'ok' }))
  assert.deepEqual(e.details, { by: 'a@b.co', name: 'ok' })
})

test('result is read from what the row says about itself, and empty when it says nothing', () => {
  assert.equal(resultOf('a', { ok: false }), 'failed')
  assert.equal(resultOf('a', { result: 'refused' }), 'failed')
  assert.equal(resultOf('a.denied', {}), 'failed')
  assert.equal(resultOf('a', {}), '')
  assert.equal(resultOf('a', { outcome: 'applied' }), 'ok')
})

test('the page lists who appears, filters by person or token name, and never exceeds 200 rows', () => {
  const rows = [row('1', 'a', { by: 'sam@example.com' }, 3), row('2', 'b', { by: 'kim@example.com', tokenName: 'ci' }, 2), row('3', 'c', null, 1)]
  const all = shapeAuditPage(rows, {})
  assert.deepEqual(all.people, ['kim@example.com', 'sam@example.com'])
  assert.equal(all.entries.length, 3)
  assert.deepEqual(shapeAuditPage(rows, { who: 'KIM' }).entries.map(e => e.id), ['2'])
  assert.deepEqual(shapeAuditPage(rows, { who: 'ci' }).entries.map(e => e.id), ['2'])
  const many = Array.from({ length: 500 }, (_, i) => row(String(i), 'a', {}))
  assert.equal(shapeAuditPage(many, { limit: 9999 }).entries.length, AUDIT_PAGE_MAX)
  assert.equal(shapeAuditPage(many, { limit: 5 }).entries.length, 5)
})

test('only an admin signed in as a person reads the audit trail', () => {
  assert.equal(requiredRole('GET', '/api/audit'), 'admin')
  assert.equal(tokenForbidden('GET', '/api/audit'), true)
})
