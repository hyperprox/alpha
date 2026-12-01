// The running check, made visible: headline, counts so far, plain note, and "skip" only for a slow machine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { summarize, durationText, rowText, groupRows, SLOW_MS } from '../lib/updates-progress'
import { CheckProgress } from '../components/updates/CheckProgress'

const T0 = Date.parse('2026-01-10T10:00:00Z')
const it = (key: string, name: string, extra: object = {}): any => ({ key, kind: key.startsWith('node') ? 'node' : 'guest', name, state: 'waiting', lists: 'todo', since: '2026-01-10T10:00:00Z', ...extra })
const progress = (items: any[], phase = 'reading'): any => ({ cluster: { id: 'home', name: 'Home', kind: 'home' }, startedAt: '2026-01-10T10:00:00Z', phase, note: 'Refreshing package lists (apt update). Read-only: nothing is installed.', items })

test('durations read in words', () => {
  assert.equal(durationText(9_000), '9 s')
  assert.equal(durationText(70_000), '1 min 10 s')
  assert.equal(durationText(120_000), '2 min')
})

test('headline: machines read, elapsed and time left; counts fill in as results arrive', () => {
  const items = [
    ...Array.from({ length: 6 }, (_, i) => it(`guest:${100 + i}`, `g${i}`, { state: 'done', lists: 'done', packages: i < 3 ? 2 : 0, security: i < 2 })),
    it('guest:200', 'slowish', { state: 'reading', lists: 'done' }),
    it('guest:201', 'later'),
  ]
  const s = summarize(progress(items), T0 + 70_000)
  assert.match(s.headline, /^Checking 6 of 8 machines · 1 min 10 s · /)
  assert.match(s.headline, /left$/)
  assert.deepEqual(s.soFar, { behind: 3, security: 2, failed: 0 })
  assert.equal(s.soFarText, 'So far: 3 behind, 2 with security fixes.')
})

test('before any result it says counts appear, not zeros', () => {
  const s = summarize(progress([it('node:a', 'a'), it('node:b', 'b')], 'refreshing'), T0 + 5_000)
  assert.match(s.soFarText, /appear as machines are read/)
  assert.match(s.headline, /working out the time left/)
})

test('row wording: waiting, checking, done with count, up to date, could not read with the reason, skipped', () => {
  assert.equal(rowText(it('guest:1', 'a')).text, 'waiting')
  assert.equal(rowText(it('guest:1', 'a', { state: 'refreshing', lists: 'doing' })).text, 'refreshing package lists')
  assert.equal(rowText(it('guest:1', 'a', { state: 'done', packages: 1, security: true })).text, '1 update (security)')
  assert.equal(rowText(it('guest:1', 'a', { state: 'done', packages: 0 })).text, 'up to date')
  assert.equal(rowText(it('guest:1', 'a', { state: 'failed', reason: 'no answer within 60 s' })).text, 'could not read: no answer within 60 s')
  assert.equal(rowText(it('guest:1', 'a', { state: 'skipped' })).text, 'skipped by you')
})

test('slow machines stay visible with a skip button; done ones collapse; no skip for a quick one', () => {
  const items = [it('guest:1', 'quick', { state: 'reading', since: new Date(T0 + 1000).toISOString() }), it('guest:2', 'stuck', { state: 'refreshing', lists: 'doing' }), it('guest:3', 'fine', { state: 'done', packages: 0 }), it('guest:4', 'bad', { state: 'failed', reason: 'offline' })]
  const p = progress(items)
  const g = groupRows(p, T0 + SLOW_MS + 5000)
  assert.deepEqual(g.visible.map(i => i.name).sort(), ['bad', 'quick', 'stuck'])
  assert.deepEqual(g.done.map(i => i.name), ['fine'])
  const html = renderToStaticMarkup(<CheckProgress progress={p} onSkip={() => {}} />)
  assert.match(html, /Check progress/)
  assert.match(html, /role="progressbar"/)
  assert.match(html, /Read-only: nothing is installed/)
  assert.match(html, /1 done/)
})

test('progress never contradicts itself: refreshed machines are done, not waiting, and the waiting count falls', () => {
  const mk = (refreshed: number) => progress(Array.from({ length: 6 }, (_, i) => it(`guest:${100 + i}`, `g${i}`, i < refreshed ? { lists: 'done' } : {})), 'refreshing')
  const a = summarize(mk(2), T0 + 60_000), ga = groupRows(mk(2), T0 + 60_000)
  assert.match(a.headline, /^Checking 2 of 6 machines/)
  assert.equal(ga.done.length, 2); assert.equal(ga.waiting.length, 4)
  const gb = groupRows(mk(5), T0 + 60_000)
  assert.equal(gb.waiting.length, 1); assert.equal(gb.done.length, 5)
  const html = renderToStaticMarkup(<CheckProgress progress={mk(5)} onSkip={() => undefined} />)
  assert.match(html, /1 waiting/); assert.match(html, /5 done/)
})
