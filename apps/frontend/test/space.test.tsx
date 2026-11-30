// Storage space wording: how long is left, how old a reading is, what the purge line says, how a bin cleans itself.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/space.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ageText, cleanText, etaText, levelTone, purgeLine, readTime } from '../lib/space'

const fmt = (n: number) => `${Math.round(n / 1e9)} GB`

test('time left is said in the unit a person thinks in', () => {
  assert.equal(etaText(30), 'under 2 min'); assert.equal(etaText(20 * 60), 'about 20 min'); assert.equal(etaText(5 * 3600), 'about 5 h')
  assert.equal(etaText(3 * 86400), 'about 3 days'); assert.equal(etaText(null), 'a while')
})
test('every figure carries the time it was read', () => {
  assert.match(readTime(Date.UTC(2026, 10, 30, 12, 3, 21)), /^read \d/); assert.equal(readTime(null), 'not read')
  assert.equal(ageText(1000, 1000 + 5 * 60_000), '5 min ago'); assert.equal(ageText(1000, 1000 + 3 * 86400_000), '3 days ago')
})
test('the purge line explains the falling figure, and says when it is stuck', () => {
  assert.match(purgeLine({ draining: true, pendingBytes: 700e9, etaSeconds: 1200, progress: 40, stalled: false }, fmt), /About 700 GB is still being released, about 20 min left/)
  assert.match(purgeLine({ draining: true, pendingBytes: 700e9, etaSeconds: null, progress: null, stalled: true }, fmt), /nothing has moved/)
  assert.equal(purgeLine({ draining: false, pendingBytes: 0, etaSeconds: null, progress: null, stalled: false }, fmt), 'Nothing is waiting to be released.')
})
test('a bin says how it empties itself; levels map to tones', () => {
  assert.equal(cleanText(1), 'cleans itself after 1 day'); assert.equal(cleanText(0), 'never cleaned automatically'); assert.equal(cleanText(null), 'clean-up not set')
  assert.equal(levelTone('crit'), 'crit'); assert.equal(levelTone('near'), 'warn'); assert.equal(levelTone('ok'), 'good')
})
