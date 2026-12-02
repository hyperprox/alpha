import { test } from 'node:test'
import assert from 'node:assert/strict'
import { itemLines, shortReason } from '../src/lib/updates/item-lines'

// The job as it finished: one Plex app item that failed its check, 2 steps ok, 1 skipped (no snapshot), 1 failed.
const plex = {
  id: 'guest:101:app:a1e5a1e5a1e5', label: '101 Plex Media Server 1.43.5.11079 → 1.43.6.11212', status: 'failed' as const,
  reason: 'updated to 1.43.6.11212, but the check failed: Plex does not answer on 1.43.6.11212 (it says 1.0). HyperProx tried to put 1.43.5.11079 back and could not: the old package is installed but Plex does not answer on 1.43.5.11079 (it says 1.0). Nothing was rolled back. No snapshot is possible here (bind-mounted storage). Install the kept package again: dpkg -i /var/lib/hyperprox-plex-previous/plexmediaserver_1.43.5.11079-b3b13e506_amd64.deb inside the guest (HyperProx\'s Go back button does this).',
}

test('a failed app update is counted as an item and says what failed and why, not "2 steps ok, 1 skipped, 1 failed"', () => {
  const lines = itemLines([plex])
  assert.equal(lines[0], '0 of 1 item updated, 1 failed.')
  assert.equal(lines[1], 'Nothing was updated.')
  assert.match(lines[2], /^Failed: 101 Plex Media Server 1\.43\.5\.11079 → 1\.43\.6\.11212: updated to 1\.43\.6\.11212, but the check failed/)
  assert.ok(lines[2].length < 400)
  assert.ok(!lines.join('\n').includes('steps ok'))
})

test('items updated are named, items failed are listed with their reason', () => {
  const lines = itemLines([
    { id: 'a', label: '101 nginx 1.2 → 1.3', status: 'ok' },
    { id: 'b', label: '101 Plex Media Server 1.43.5 → 1.43.6', status: 'failed', reason: 'the check failed. Put back to 1.43.5.' },
    { id: 'c', label: '104 other', status: 'skipped' },
  ])
  assert.deepEqual(lines, ['1 of 3 items updated, 1 failed, 1 skipped.', 'Updated: 101 nginx 1.2 → 1.3.', 'Failed: 101 Plex Media Server 1.43.5 → 1.43.6: the check failed. Put back to 1.43.5.'])
})

test('a reason is cut to two sentences and never empty', () => {
  assert.equal(shortReason('One. Two. Three.'), 'One. Two')
  assert.equal(shortReason(null), 'no reason was recorded')
})
