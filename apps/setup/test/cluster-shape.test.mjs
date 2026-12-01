import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { clusterShape, bootstrapSummary } = createRequire(import.meta.url)('../wizard-core')

test('a standalone server is named after itself and is not "no quorum"', () => {
  const s = clusterShape([{ type: 'node', name: 'solo', local: 1 }], [{ node: 'solo' }], '192.0.2.10')
  assert.deepEqual(s, { standalone: true, name: 'solo', quorate: true, nodeCount: 1 })
})
test('a cluster keeps its name and its real quorum', () => {
  const rows = [{ type: 'cluster', name: 'lab', quorate: 0 }, { type: 'node', name: 'a' }, { type: 'node', name: 'b' }]
  assert.deepEqual(clusterShape(rows, [{ node: 'a' }, { node: 'b' }], 'h'), { standalone: false, name: 'lab', quorate: false, nodeCount: 2 })
})
test('an empty bootstrap result says nothing needed doing, not that it failed to record', () => {
  assert.match(bootstrapSummary([], []), /changed nothing/)
})
