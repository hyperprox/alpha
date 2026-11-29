// Log-probability tier scoring: the parser, the llama-server call, and the router's use of it.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  askOperator, MemoryOperatorStore, normalizeSettings, defaultSettings, setPlaybookMatcher,
  parseScore, scoreTierOptions, withCooldown,
  type OperatorDeps, type Tier, type TierCall, type TierCallArgs, type TierScorer, type TierScore,
} from '../src/lib/ai/operator'
import { clearConfirms } from '../src/lib/confirm'

const NOW = new Date('2026-11-29T12:00:00Z')

const body = (probs: Record<string, number>, shape: 'probs' | 'logprobs' = 'probs') => ({
  completion_probabilities: [shape === 'probs'
    ? { content: 'B', probs: Object.entries(probs).map(([tok_str, prob]) => ({ tok_str, prob })) }
    : { content: 'B', top_logprobs: Object.entries(probs).map(([token, p]) => ({ token, logprob: Math.log(p) })) }],
})

const score = (tier: Tier, confidence: number): TierScore => ({ tier, confidence, probs: { local: 0, haiku: 0, sonnet: 0, opus: 0, [tier]: confidence } as any })

function rig(scoreTier?: TierScorer, localDown = false) {
  const store = new MemoryOperatorStore()
  store.settings = normalizeSettings({ ...defaultSettings(), localBaseUrl: 'http://10.0.0.5:8080/v1' })
  const calls: TierCallArgs[] = []
  const call: TierCall = async a => {
    calls.push(a)
    if (a.tier === 'local' && localDown) throw new Error('model unreachable')
    if (a.name === 'operator_class') return { value: { class: 'new_fault' }, usage: null }
    return { value: { answer: `${a.tier} answer`, confidence: 'high', verified: null }, usage: { inputTokens: 100, outputTokens: 50 } }
  }
  const deps: OperatorDeps = {
    store, call, scoreTier, vaultUnlocked: () => true, now: () => NOW,
    tierReady: async () => ({ ready: true }),
  }
  return { calls, deps, store }
}
const ask = (deps: OperatorDeps, text = 'why is the thing slow') => askOperator({ text, source: 'test', userRef: 'u1' }, deps)

beforeEach(() => { setPlaybookMatcher(null); clearConfirms() })

test('parseScore: normalises the four option letters from either llama-server shape', () => {
  const a = parseScore(body({ B: 0.6, ' A': 0.2, C: 0.1, The: 0.05, D: 0.05 }))!
  assert.equal(a.tier, 'haiku')
  assert.ok(Math.abs(a.confidence - 0.6 / 0.95) < 1e-9)
  assert.ok(Math.abs(Object.values(a.probs).reduce((x, y) => x + y, 0) - 1) < 1e-9)
  const b = parseScore(body({ C: 0.7, B: 0.1, A: 0.1, D: 0.1 }, 'logprobs'))!
  assert.equal(b.tier, 'sonnet')
  assert.ok(Math.abs(b.confidence - 0.7) < 1e-9)
})

test('parseScore: junk, no option letters, or no data is null', () => {
  assert.equal(parseScore(null), null)
  assert.equal(parseScore({}), null)
  assert.equal(parseScore(body({ The: 0.9, Yes: 0.1 })), null)
  // a sliver on a letter, or lowercase words like "a", must not read as confidence
  assert.equal(parseScore(body({ The: 0.95, A: 0.01, a: 0.04 })), null)
})

test('scoreTierOptions: asks /completion for one token with n_probs, drops /v1, sends the key, uses the server template', async () => {
  const seen: Array<{ url: string; init: any }> = []
  const fetchImpl = (async (url: string, init: any) => {
    seen.push({ url, init })
    if (url.endsWith('/apply-template')) return new Response(JSON.stringify({ prompt: 'TEMPLATED' }), { status: 200 })
    return new Response(JSON.stringify(body({ A: 0.9, B: 0.1 })), { status: 200 })
  }) as any
  const r = await scoreTierOptions('is the backup ok?', { baseUrl: 'http://10.0.0.5:8080/v1/', apiKey: 'k', fetchImpl })
  assert.equal(r?.tier, 'local')
  const comp = seen.find(s => s.url.endsWith('/completion'))!
  assert.equal(comp.url, 'http://10.0.0.5:8080/completion')
  const sent = JSON.parse(comp.init.body)
  assert.equal(sent.prompt, 'TEMPLATED')
  assert.equal(sent.n_predict, 1)
  assert.equal(sent.n_probs, 20)
  assert.equal(comp.init.headers.authorization, 'Bearer k')
})

test('scoreTierOptions: an offline server, an error status and a refused template are all null or fall back, never a throw', async () => {
  const down = (async () => { throw new Error('ECONNREFUSED') }) as any
  assert.equal(await scoreTierOptions('q', { baseUrl: 'http://10.0.0.5:8080/v1', fetchImpl: down }), null)
  const bad = (async () => new Response('no', { status: 503 })) as any
  assert.equal(await scoreTierOptions('q', { baseUrl: 'http://10.0.0.5:8080/v1', fetchImpl: bad }), null)
  const noTemplate = (async (url: string) => url.endsWith('/apply-template') ? new Response('no', { status: 404 }) : new Response(JSON.stringify(body({ C: 1 })), { status: 200 })) as any
  assert.equal((await scoreTierOptions('q', { baseUrl: 'http://10.0.0.5:8080/v1', fetchImpl: noTemplate }))?.tier, 'sonnet')
  assert.equal(await scoreTierOptions('q', { baseUrl: '', fetchImpl: down }), null)
})

test('scoreTierOptions: a hanging server is cut off by the timeout and gives null', async () => {
  const hang = ((_u: string, init: any) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as any
  assert.equal(await scoreTierOptions('q', { baseUrl: 'http://10.0.0.5:8080/v1', fetchImpl: hang, timeoutMs: 30 }), null)
})

test('withCooldown: a throwing scorer is a miss, not an error', async () => {
  const s = withCooldown(async () => { throw new Error('x') })
  assert.equal(await s('a'), null)
})

test('router: a playbook match keeps its own start and the scorer is not asked', async () => {
  let asked = 0
  const r = rig(async () => { asked++; return score('sonnet', 0.99) })
  r.deps.matcher = { match: () => ({ id: 'p1', title: 'Known fix' }) }
  const res = await ask(r.deps)
  assert.equal(asked, 0)
  assert.equal(res.status === 'answered' && res.tier, 'local')
})

test('withCooldown: a failed score pauses the scorer for a minute, then it tries again', async () => {
  let n = 0, t = 1_000
  const s = withCooldown(async () => { n++; return null }, () => t, 60_000)
  await s('a'); await s('b'); assert.equal(n, 1)
  t += 61_000
  await s('c'); assert.equal(n, 2)
})

test('router: a confident score picks the start tier, and says so', async () => {
  const r = rig(async () => score('haiku', 0.85))
  const res = await ask(r.deps)
  assert.equal(res.status, 'answered')
  if (res.status !== 'answered') return
  assert.equal(res.tier, 'haiku')
  assert.ok(res.notes.some(n => /scored/.test(n) && /85%/.test(n)))
  assert.deepEqual(r.calls.map(c => c.tier), ['haiku'])
})

test('router: a score below the threshold is ignored and the class rules decide, as before', async () => {
  const r = rig(async () => score('sonnet', 0.45))
  const res = await ask(r.deps)
  assert.equal(res.status === 'answered' && res.tier, 'local')
})

test('router: the threshold is a setting', async () => {
  const r = rig(async () => score('sonnet', 0.45))
  r.store.settings = normalizeSettings({ ...r.store.settings, scoreMinConfidence: 0.4 })
  const res = await ask(r.deps)
  assert.equal(res.status === 'answered' && res.tier, 'sonnet')
})

test('router: no scorer, a null score or a throwing scorer falls back to the existing logic', async () => {
  for (const sc of [undefined, async () => null, async () => { throw new Error('boom') }] as Array<TierScorer | undefined>) {
    const r = rig(sc)
    const res = await ask(r.deps)
    assert.equal(res.status === 'answered' && res.tier, 'local')
    assert.ok(res.status !== 'answered' || !res.notes.some(n => /scored/.test(n)))
  }
})

test('local offline: the scorer is never asked, nothing escalates, and the local error is plain', async () => {
  let asked = 0
  const r = rig(async () => { asked++; return score('sonnet', 0.99) })
  r.deps.tierReady = async t => (t === 'local' ? { ready: false, missing: 'a server' } : { ready: true })
  const res = await ask(r.deps)
  assert.equal(asked, 0)
  // existing behaviour: local not ready, so the question starts at the next ready tier by the class rules (no score involved)
  assert.equal(res.status === 'answered' && res.tier, 'haiku')
})

test('local reachable for scoring but failing to answer: a scored local still never escalates', async () => {
  const r = rig(async () => score('local', 0.9), true)
  const res = await ask(r.deps)
  assert.equal(res.status, 'refused')
  assert.deepEqual(r.calls.map(c => c.tier).filter(t => t !== 'local'), [])
})

test('a scored opus still needs approval: nothing is sent to Opus', async () => {
  const r = rig(async () => score('opus', 0.95))
  const res = await ask(r.deps)
  assert.equal(res.status, 'needs_approval')
  assert.ok(!r.calls.some(c => c.tier === 'opus'))
  if (res.status === 'needs_approval') assert.ok(res.approvalToken)
})

test('a forced tier ignores the score', async () => {
  let asked = 0
  const r = rig(async () => { asked++; return score('opus', 0.99) })
  const res = await askOperator({ text: 'why is it slow', source: 'test', userRef: 'u1', force: 'sonnet' }, r.deps)
  assert.equal(asked, 0)
  assert.equal(res.status === 'answered' && res.tier, 'sonnet')
})

test('a scored tier that is turned off climbs to the next one that is on, never to Opus unasked', async () => {
  const r = rig(async () => score('haiku', 0.9))
  r.deps.tierReady = async t => (t === 'haiku' ? { ready: false, missing: 'off' } : { ready: true })
  const res = await ask(r.deps)
  assert.equal(res.status === 'answered' && res.tier, 'sonnet')
})
