// The "does something answer on this address" check, run on a node before a guest gets it. A stale neighbour entry
// left by a guest destroyed a moment ago must not count as an answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addressProbeCommand } from '../src/lib/catalogue-installer'

test('the probe re-resolves the address instead of trusting a stale neighbour entry', () => {
  const c = addressProbeCommand('192.0.2.7')
  assert.match(c, /ip neigh flush to 192\.0\.2\.7/)
  assert.match(c, /FAILED\|INCOMPLETE\|STALE/)
  assert.match(c, /^if ping -c 2 -W 1 192\.0\.2\.7/)
})
