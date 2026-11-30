// The Ollama plug-in page's pieces: the shelf (a glowing tile for a loaded model, its GPU and CPU split, the speed gauge),
// problems with a fix button or a link, pulls with a progress bar, recommendations that fit, who uses it, and the logic.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProblemList, Shelf, Pulls, Recommendations, Consumers } from '../components/plugins/ollama/OllamaPage'
import { expiry, gaugeMax, modelFacts, placement, shelfOrder, shownRecommendations, size, anyPulling, MODEL_NAME, type Model, type Recommendation, type Overview } from '../components/plugins/ollama/logic'

const GB = 1024 ** 3
const m = (name: string, sizeGb: number, over: Partial<Model> = {}): Model => ({ name, sizeBytes: sizeGb * GB, family: 'alpha', parameterSize: '7B', quantization: 'Q4_K_M', format: 'gguf', modifiedAt: null, loaded: null, bench: null, ...over })
const loaded = (gpu: number) => ({ sizeBytes: 5 * GB, vramBytes: 5 * GB * gpu / 100, gpuPercent: gpu, expiresAt: '2026-01-01T00:05:00Z', contextLength: null })

test('logic: sizes, facts, where a model runs, when it unloads, the gauge, the shelf order', () => {
  assert.equal(size(4.7 * GB), '4.7 GB'); assert.equal(size(300 * 1024 ** 2), '300 MB'); assert.equal(size(0), '—')
  assert.equal(modelFacts(m('a', 1)), 'alpha · 7B · Q4_K_M'); assert.equal(modelFacts({ family: null, parameterSize: null, quantization: null }), 'no details')
  assert.deepEqual([placement(null).text, placement(loaded(100)).text, placement(loaded(0)).text, placement(loaded(40)).text], ['on disk', 'all on the GPU', 'CPU only', '40% GPU, 60% CPU'])
  const t = Date.parse('2026-01-01T00:00:00Z')
  assert.equal(expiry('2026-01-01T00:04:00Z', t), 'unloads in 4 min'); assert.equal(expiry('2026-01-01T00:00:30Z', t), 'unloads in 30 s')
  assert.equal(expiry('2025-12-31T00:00:00Z', t), 'unloading'); assert.equal(expiry('2318-01-01T00:00:00Z', t), 'stays loaded'); assert.equal(expiry(null, t), 'loaded')
  assert.deepEqual([gaugeMax(12), gaugeMax(41)], [40, 60])
  assert.deepEqual(shelfOrder([m('small', 1), m('big', 9), m('hot', 2, { loaded: loaded(100) })]).map(x => x.name), ['hot', 'big', 'small'])
  assert.ok(MODEL_NAME.test('llama3.2:3b') && !MODEL_NAME.test('evil.example.com/x/y:1') && !MODEL_NAME.test('a b'))
  assert.equal(anyPulling(null), false)
})

test('shelf: a loaded model has a glowing ring and its split; an idle one says so; a speed test shows its gauge; every tile has its buttons', () => {
  const html = renderToStaticMarkup(<Shelf now={Date.parse('2026-01-01T00:00:00Z')} busy={null} onAct={() => {}} models={[
    m('alpha:7b', 4.7, { loaded: loaded(40), bench: { tokensPerSecond: 31.5, evalCount: 96, promptTokensPerSecond: null, loadMs: null, at: '2026-01-01T00:00:00Z', gpuPercent: 40 } }),
    m('beta:1b', 1.3),
  ]} />)
  assert.match(html, /data-loaded="true"/); assert.match(html, /box-shadow:0 0 18px/); assert.match(html, /40% of the model is on the GPU/)
  assert.match(html, /Loaded · 40% GPU, 60% CPU · unloads in 5 min/); assert.match(html, /31\.5/); assert.match(html, /tok\/s/)
  assert.match(html, /data-loaded="false"/); assert.match(html, /Not loaded/); assert.match(html, /No speed test yet/)
  assert.equal((html.match(/>Speed test</g) ?? []).length, 2); assert.equal((html.match(/>Unload</g) ?? []).length, 1); assert.equal((html.match(/>Delete</g) ?? []).length, 2)
  assert.match(renderToStaticMarkup(<Shelf models={[]} now={0} busy={null} onAct={() => {}} />), /No models yet/)
})

test('problems: a fix button, or a link when there is no automatic fix; none says all is well', () => {
  const html = renderToStaticMarkup(<ProblemList busy={null} onFix={() => {}} problems={[
    { id: 'not-answering', severity: 'bad', title: 'Ollama is not responding', detail: 'x', fix: { action: 'restart-service', label: 'Restart Ollama', confirm: 'c' }, help: null },
    { id: 'cpu-only', severity: 'warn', title: 'Running on CPU only', detail: 'y', fix: null, help: { label: 'Open Guests', href: '/infrastructure' } },
  ]} />)
  assert.match(html, /Restart Ollama/); assert.match(html, /href="\/infrastructure"/); assert.match(html, /Open Guests/); assert.equal((html.match(/<button/g) ?? []).length, 1)
  assert.match(renderToStaticMarkup(<ProblemList problems={[]} busy={null} onFix={() => {}} />), /No problems/)
})

test('pulls: a progress bar with bytes, a stop button, a failure in words', () => {
  const html = renderToStaticMarkup(<Pulls onCancel={() => {}} pulls={[
    { model: 'gamma:3b', state: 'running', status: 'pulling abc', percent: 25, completedBytes: GB, totalBytes: 4 * GB, error: null, startedAt: '' },
    { model: 'nope:1b', state: 'failed', status: '', percent: null, completedBytes: 0, totalBytes: 0, error: 'file does not exist', startedAt: '' },
  ]} />)
  assert.match(html, /role="progressbar"/); assert.match(html, /aria-valuenow="25"/); assert.match(html, /25% · 1\.0 GB of 4\.0 GB/); assert.match(html, />Stop</); assert.match(html, /file does not exist/)
})

test('recommendations: what fits first, installed last, a too-big model cannot be pulled; who uses it names its last use', () => {
  const r = (id: string, fit: Recommendation['fit'], gb: number, installed = false): Recommendation => ({ id, name: id, note: 'n', sizeGb: gb, kind: 'chat', fit, fitWords: fit === 'no' ? 'too big' : 'fits', installed, pulling: false })
  const list = [r('huge', 'no', 40), r('have', 'gpu', 2, true), r('mid', 'cpu', 5), r('tiny', 'gpu', 1)]
  assert.deepEqual(shownRecommendations(list).map(x => x.id), ['tiny', 'mid', 'huge', 'have'])
  const host: Overview['host'] = { name: 'model-box', ramBytes: 16 * GB, gpu: null, vramBytes: null }
  const html = renderToStaticMarkup(<Recommendations list={list} host={host} busy={null} onPull={() => {}} />)
  assert.match(html, /16\.0 GB of memory, no GPU/); assert.match(html, /installed/); assert.match(html, /<button[^>]*disabled[^>]*>Pull</)
  const c = renderToStaticMarkup(<Consumers list={[
    { id: 'a', name: 'HyperProx assistant', detail: 'AI panel', connected: true, usesThis: true, model: 'alpha:7b', loadedNow: true, lastUsed: null },
    { id: 'b', name: 'Open WebUI', detail: 'Chat page', connected: true, usesThis: false, model: null, loadedNow: false, lastUsed: '2026-01-01T10:20:30Z' },
  ]} />)
  assert.match(c, /using it now/); assert.match(c, /uses a different Ollama/); assert.match(c, /last use not recorded/); assert.match(c, /last used 2026-01-01 10:20/)
})
