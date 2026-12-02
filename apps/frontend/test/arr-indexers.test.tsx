// The Arr Stack's failing-indexer cards rendered to HTML: the reason in plain words, the buttons that fit (FlareSolverr only
// when it can be tried, only for an admin), the confirmation words, the read-back result and the replacement list. Names made up.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import "./css-stub"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { IndexerCard, IndexerCardsView, indexerConfirm, whenWords, type FailingIndexer, type IndexerStatus } from '../components/plugins/arr/Indexers'

const NOW = Date.parse('2026-12-02T12:00:00Z')
const noop = () => {}
const ix = (o: Partial<FailingIndexer> = {}): FailingIndexer => ({
  id: 5, name: 'Foo', state: 'failing', since: '2026-12-02T08:00:00Z', retryAt: '2026-12-02T20:00:00Z',
  cause: { kind: 'cloudflare', plain: 'The site put up a Cloudflare check that a plain request cannot pass.' }, detail: 'Cloudflare protection detected for [Foo]', canFlare: true, usesFlare: false, resumeAt: null, ...o,
})
const status = (failing: FailingIndexer[]): IndexerStatus => ({ configured: true, failing, flaresolverr: true, checkedAt: '2026-12-02T12:00:00Z' })
const view = (o: Partial<Parameters<typeof IndexerCardsView>[0]> = {}) => renderToStaticMarkup(
  <IndexerCardsView status={status([ix()])} canAct busy={false} now={NOW} pending={null} result={null} replacements={null} err={null} onAct={noop} onFind={noop} onAdd={noop} onYes={noop} onNo={noop} {...o} />)

test('a Cloudflare failure says why and offers every fix, including FlareSolverr', () => {
  const h = view()
  assert.match(h, /Cloudflare check/); assert.match(h, /Prowlarr retries in 8 h/)
  for (const b of ['Test again', 'Use FlareSolverr', '>Pause<', 'Turn off', 'Find a replacement', '>Remove<']) assert.match(h, new RegExp(b))
  assert.match(h, /Pause for/)
})

test('no FlareSolverr button when it cannot be tried; a viewer gets no buttons at all', () => {
  assert.ok(!/Use FlareSolverr/.test(view({ status: status([ix({ canFlare: false, cause: { kind: 'rate-limit', plain: 'The site is refusing for now (HTTP 429).' } })]) })))
  const v = view({ canAct: false })
  assert.ok(!/<button/.test(v)); assert.match(v, /Ask an admin/)
})

test('a paused indexer says when it comes back and offers Turn on', () => {
  const h = renderToStaticMarkup(<IndexerCard ix={ix({ state: 'paused', resumeAt: '2026-12-05T12:00:00Z', canFlare: false })} canAct busy={false} now={NOW} onAct={noop} onFind={noop} />)
  assert.match(h, /comes back in 3 days/); assert.match(h, /Turn on now/); assert.ok(!/Test again/.test(h))
})

test('every action asks first, in words that name the indexer', () => {
  assert.match(indexerConfirm({ action: 'remove', id: 5, name: 'Foo' }), /Remove Foo from Prowlarr/)
  assert.match(indexerConfirm({ action: 'pause', id: 5, name: 'Foo', days: 7 }), /off for 7 days/)
  assert.match(indexerConfirm({ action: 'flaresolverr', id: 5, name: 'Foo' }), /this one indexer/)
  const h = view({ pending: { action: 'disable', id: 5, name: 'Foo' } })
  assert.match(h, /Switch Foo off and leave it off/); assert.match(h, /alertdialog/); assert.ok(!/Test again/.test(h))
})

test('the result is shown, and replacements list each with Add', () => {
  const h = view({ result: { done: true, summary: 'Foo now goes through FlareSolverr and passed Prowlarr’s test.', notes: ['The FlareSolverr tag is on it.'], status: status([]) },
    replacements: [{ definition: 'tpb', name: 'The Pirate Bay', description: 'Public tracker', language: 'en-US' }] })
  assert.match(h, /passed Prowlarr/); assert.match(h, /Add The Pirate Bay/); assert.match(h, /tested first/)
})

test('when the reasons cannot be read the old pointer to Advanced is kept', () => {
  const h = view({ status: null, err: 'no answer', onGoto: noop })
  assert.match(h, /no answer/); assert.match(h, /Open Advanced/)
})

test('whenWords', () => {
  assert.equal(whenWords('2026-12-02T12:30:00Z', NOW, 'retries'), 'retries in 30 min')
  assert.equal(whenWords('2026-12-02T11:00:00Z', NOW, 'retries'), '')
  assert.equal(whenWords(null, NOW, 'x'), '')
})
