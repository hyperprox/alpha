// Tier failures say which problem it was; the local tier is probed and skipped at once when it is not ready; the answer schema suits Anthropic.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyTierError, ANSWER_SCHEMA, answerSchema } from '../src/lib/ai/operator/router'
import { MemoryOperatorStore, OperatorService } from '../src/lib/ai/operator'
import { probeLocal } from '../src/lib/ai/operator/local-health'

const apiErr = (status: number, message = 'x') => Object.assign(new Error(message), { status })

test('Anthropic 401 is a rejected key, with a fix link', () => {
  const r = classifyTierError(apiErr(401), 'haiku', 'claude-haiku-5-5')
  assert.equal(r.code, 'key_rejected'); assert.match(r.message, /rejected the API key/); assert.ok(r.fix?.href)
})
test('a 404 names the unknown model', () => {
  const r = classifyTierError(apiErr(404), 'sonnet', 'claude-old')
  assert.equal(r.code, 'model_off'); assert.match(r.message, /claude-old/)
})
test('a timeout blames the busy server, not the key', () => {
  const r = classifyTierError(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }), 'haiku', 'm')
  assert.equal(r.code, 'timeout'); assert.match(r.message, /HyperProx was busy/)
})
test('no route says cannot reach Anthropic', () => {
  const r = classifyTierError(new Error('Connection error.'), 'haiku', 'm')
  assert.equal(r.code, 'unreachable'); assert.match(r.message, /cannot reach Anthropic/)
})
test('a 400 shows the status and reason so the cause is never hidden', () => {
  const r = classifyTierError(apiErr(400, '400 output_config schema invalid'), 'sonnet', 'm')
  assert.match(r.message, /HTTP 400/); assert.match(r.message, /schema invalid/)
})
test('a local connection failure says it is switched off, not a bad key', () => {
  const r = classifyTierError(new Error('fetch failed'), 'local', 'm')
  assert.equal(r.code, 'unreachable'); assert.match(r.message, /switched off/); assert.doesNotMatch(r.message, /key/)
})

test('probe: refused connection is offline; 503 is loading; wrong model is not running; match is ready', async () => {
  const f = (impl: () => Promise<Response>) => impl as unknown as typeof fetch
  assert.equal((await probeLocal('http://x/v1', 'm', undefined, f(async () => { throw new Error('ECONNREFUSED') }))).state, 'offline')
  assert.equal((await probeLocal('http://x/v1', 'm', undefined, f(async () => new Response('', { status: 503 })))).state, 'loading')
  const list = (ids: string[]) => f(async () => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 }))
  assert.equal((await probeLocal('http://x/v1', 'gemma', undefined, list(['other']))).state, 'not_running')
  assert.equal((await probeLocal('http://x/v1', 'gemma', undefined, list(['gemma-4-26b']))).state, 'ready')
  assert.equal((await probeLocal('', 'gemma')).state, 'unconfigured')
})

test('schema: every object closes, and nullable fields use anyOf (what Anthropic structured output accepts)', () => {
  const walk = (n: any, path: string) => {
    if (!n || typeof n !== 'object') return
    assert.ok(!Array.isArray(n.type), `${path} has a type list`)
    if (n.type === 'object') assert.equal(n.additionalProperties, false, `${path} is open`)
    for (const [k, v] of Object.entries(n)) walk(v, `${path}.${k}`)
  }
  walk(answerSchema(true, true), 'answer'); walk(ANSWER_SCHEMA, 'base')
})

test('local offline: Automatic skips it at once, never calls it, says so, and answers from Haiku', async () => {
  const store = new MemoryOperatorStore(); const calls: string[] = []
  const svc = new OperatorService({
    store, vaultUnlocked: () => true, localKeyStored: async () => false, anthropicKeyStored: async () => true,
    saveLocalKey: async () => {}, clearLocalKey: async () => {},
    probe: async () => ({ state: 'offline', detail: 'down', checkedAt: 0 }),
    call: async a => { calls.push(a.tier); return { value: { answer: 'ok', confidence: 'high', verified: null }, usage: { inputTokens: 1, outputTokens: 1 } } },
  })
  await svc.saveSettings({ localBaseUrl: 'http://local.invalid:8090/v1' }, 'test')
  const out: any = await svc.ask({ text: 'Why is this download stuck', source: 'ui' } as any)
  assert.equal(out.status, 'answered'); assert.equal(out.tier, 'haiku'); assert.ok(!calls.includes('local'))
  assert.ok(out.notes.some((n: string) => /local model is server offline.*skipped/i.test(n)), out.notes.join('|'))
  const t = (await svc.tiers()).find(x => x.tier === 'local')!
  assert.equal(t.ready, false); assert.equal(t.health?.state, 'offline')
})
