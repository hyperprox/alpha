// The local model chip: what it says and which button it shows in each state, the loading progress, and the question
// asked when loading would squeeze the GPU. All names are made up.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import "./css-stub"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocalModelView } from '../components/ai/operator/LocalModel'
import { loadingProgress, localChip, startRefusal, type LocalStatus } from '../lib/operator-view'

const L = (o: Partial<LocalStatus>): LocalStatus => ({
  state: 'not_running', word: 'not running', detail: '', kind: 'llama-server', canStart: true, canStop: false, why: '', mode: null, loading: null,
  autoUnloadMin: 15, unloadInMin: null, setup: null, pluginHref: '/plugins/ollama', ...o,
})

test('chip: not running with a Start; loading with progress; ready with Unload; offline with the plug-in; not set up with a recommendation', () => {
  assert.deepEqual(localChip(L({})), { text: 'Local model: not running', action: 'start', busy: false })
  const loading = localChip(L({ state: 'starting', loading: { elapsedS: 42, expectedS: 90 } }))
  assert.equal(loading.text, 'Local model: loading (42 s of about 1 min 30 s)'); assert.equal(loading.busy, true); assert.equal(loading.action, 'none')
  assert.match(localChip(L({ state: 'ready', canStop: true, unloadInMin: 11 })).text, /ready\. Unloads after 15 min idle \(in about 11 min\)/)
  assert.equal(localChip(L({ state: 'ready', canStop: true })).action, 'stop')
  assert.equal(localChip(L({ state: 'ready', mode: 'cpu' })).text, 'Local model: ready (on the CPU)')
  assert.deepEqual(localChip(L({ state: 'offline', canStart: false })), { text: 'Local model: server offline', action: 'plugin', busy: false })
  assert.equal(localChip(L({ state: 'not_running', canStart: false })).action, 'plugin')
  assert.equal(localChip(L({ state: 'unconfigured' })).action, 'setup')
  assert.equal(loadingProgress({ elapsedS: 125, expectedS: null }), ' (2 min 5 s)')
})

test('view: each state draws the right control and nothing else', () => {
  const start = renderToStaticMarkup(<LocalModelView local={L({})} />)
  assert.match(start, />Start</); assert.doesNotMatch(start, />Unload</)
  assert.match(renderToStaticMarkup(<LocalModelView local={L({ state: 'ready', canStop: true })} />), />Unload</)
  const off = renderToStaticMarkup(<LocalModelView local={L({ state: 'offline', canStart: false, why: 'HyperProx cannot tell which guest runs the local server.' })} />)
  assert.match(off, /href="\/plugins\/ollama"[^>]*>Open plug-in</); assert.match(off, /cannot tell which guest/)
  const setup = renderToStaticMarkup(<LocalModelView local={L({ state: 'unconfigured', setup: { model: 'llama3.2:3b', sizeGb: 2, note: 'Small.', href: '/plugins/ollama' } })} />)
  assert.match(setup, />Set up a local model</); assert.match(setup, /Recommended: llama3\.2:3b/)
  const bar = renderToStaticMarkup(<LocalModelView local={L({ state: 'starting', loading: { elapsedS: 45, expectedS: 90 } })} />)
  assert.match(bar, /width:50%/); assert.doesNotMatch(bar, />Start</)
  assert.ok(!/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(start + off + setup + bar), 'no emoji')
})

test('a squeezed GPU asks: load on CPU instead, load anyway, or leave it', () => {
  const r = startRefusal('gpu_tight', 'Plex is using the GPU: loading needs 5.5 GB, 1.9 GB free.', { options: ['cpu', 'anyway', 'bogus'] })!
  assert.deepEqual(r.options, ['cpu', 'anyway'])
  const html = renderToStaticMarkup(<LocalModelView local={L({})} refusal={r} />)
  assert.match(html, /Plex is using the GPU: loading needs 5\.5 GB, 1\.9 GB free\./)
  assert.match(html, />Load on CPU instead</); assert.match(html, />Load anyway</); assert.match(html, />Leave it</)
  assert.equal(startRefusal('failed', 'x', {}), null)
  const noCpu = renderToStaticMarkup(<LocalModelView local={L({})} refusal={{ message: 'm', options: ['anyway'] }} />)
  assert.doesNotMatch(noCpu, /Load on CPU/)
})
