// Accepted warnings: nothing is accepted until a person says so; the store keeps who and when; a bad code is refused;
// accepting and un-accepting are admin, confirmed on the page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryWizardStore } from '../src/lib/catalogue-store'
import { acceptWarning, unacceptWarning, listAccepted, AcceptedWarningsRefusal } from '../src/lib/accepted-warnings'
import { needsReconfirm, requiredRole } from '../src/lib/roles'
import { describeAction } from '../src/lib/confirm-text'

test('nothing is accepted by default; accept records who and when; un-accept removes it', async () => {
  const store = new MemoryWizardStore()
  assert.deepEqual(await listAccepted(store), {})
  const at = new Date('2026-12-01T10:00:00Z')
  const all = await acceptWarning('POOL_NO_REDUNDANCY', 'sam@example.com', store, at)
  assert.deepEqual(all, { POOL_NO_REDUNDANCY: { by: 'sam@example.com', at: at.toISOString() } })
  assert.deepEqual(await listAccepted(store), all)
  assert.deepEqual(await unacceptWarning('POOL_NO_REDUNDANCY', 'sam@example.com', store), {})
})

test('a code that is not a Ceph check name is refused', async () => {
  const store = new MemoryWizardStore()
  for (const bad of ['pool', 'A', '../x', 'X Y', '']) await assert.rejects(acceptWarning(bad, 'a', store), AcceptedWarningsRefusal)
})

test('the routes: anyone signed in reads, admin changes, and a change is confirmed on the page', () => {
  assert.equal(requiredRole('GET', '/api/accepted-warnings'), 'viewer')
  assert.equal(requiredRole('PUT', '/api/accepted-warnings/POOL_NO_REDUNDANCY'), 'admin')
  assert.equal(needsReconfirm('PUT', '/api/accepted-warnings/POOL_NO_REDUNDANCY'), true)
  assert.equal(needsReconfirm('DELETE', '/api/accepted-warnings/POOL_NO_REDUNDANCY'), true)
  assert.equal(needsReconfirm('GET', '/api/accepted-warnings'), false)
  assert.match(describeAction('PUT', '/api/accepted-warnings/POOL_NO_REDUNDANCY', '/api/accepted-warnings/POOL_NO_REDUNDANCY', {}, {}) ?? '', /Accept the warning POOL_NO_REDUNDANCY/)
})
