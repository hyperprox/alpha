// Arr Stack failing indexers: why one fails (Prowlarr's own log), the actions that fit, each audited before it runs and
// read back after, FlareSolverr only when a proxy exists, a pause that ends by itself, and replacements that are only
// public torrent sites not added yet. The Prowlarr answers are recorded shapes with made-up sites.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IndexerRefusal, IndexerService, classify, reasonFromLog, suggest, type IndexerDeps } from '../src/lib/arr-indexers/service'
import type { CoreEndpointClient } from '../src/lib/plugin-host'

test('classify: a log line becomes a plain reason', () => {
  assert.equal(classify('Cloudflare protection detected for [Foo], Flaresolverr may be required.').kind, 'cloudflare')
  assert.equal(classify('HTTP request failed: [429:TooManyRequests] [GET] at [https://x.example/search]').kind, 'rate-limit')
  assert.equal(classify('The request timed out').kind, 'timeout')
  assert.equal(classify('HTTP Error - 403 Forbidden').kind, 'blocked')
  assert.equal(classify('Name or service not known').kind, 'dns')
  assert.equal(classify('503 Service Unavailable').kind, 'site-down')
  assert.equal(classify('').kind, 'unknown')
})

test('reasonFromLog: the newest failure about that indexer, by name or by its site', () => {
  const log = [
    { time: '2026-12-02T10:00:00Z', level: 'Warn', logger: 'Cardigann', message: 'Cloudflare protection detected for [Foo], Flaresolverr may be required.' },
    { time: '2026-12-02T11:00:00Z', level: 'Warn', logger: 'Cardigann', message: 'HTTP Error - Res: [GET] https://bar.example/s?q=1: 429.TooManyRequests' },
    { time: '2026-12-02T12:00:00Z', level: 'Info', logger: 'Search', message: 'Searching indexer(s): [Foo]' },
  ]
  assert.match(reasonFromLog(log, 'Foo', [])!.text, /Cloudflare/)
  assert.match(reasonFromLog(log, 'Bar', ['bar.example'])!.text, /429/)
  assert.equal(reasonFromLog(log, 'Nothing', ['nothing.example']), null)
})

test('suggest: public torrent sites not added yet, preferred first', () => {
  const schema = [
    { definitionName: 'zzz', name: 'Zzz', privacy: 'public', protocol: 'torrent', implementation: 'Cardigann', language: 'en-US' },
    { definitionName: '1337x', name: '1337x', privacy: 'public', protocol: 'torrent', implementation: 'Cardigann', language: 'en-US' },
    { definitionName: 'thepiratebay', name: 'The Pirate Bay', privacy: 'public', protocol: 'torrent', implementation: 'Cardigann', language: 'en-US' },
    { definitionName: 'priv', name: 'Priv', privacy: 'private', protocol: 'torrent', implementation: 'Cardigann' },
    { definitionName: 'nzb', name: 'Nzb', privacy: 'public', protocol: 'usenet', implementation: 'Newznab' },
  ]
  assert.deepEqual(suggest(schema, [{ definitionName: '1337x' }]).map(r => r.definition), ['thepiratebay', 'zzz'])
})

interface World { indexers: any[]; status: any[]; proxies: any[]; log: any[]; schema: any[]; testFails: Set<number>; added: any[] }
function fake(w: World): { client: CoreEndpointClient; calls: string[] } {
  const calls: string[] = []
  const client = {
    get: async (p: string) => {
      calls.push(`GET ${p}`)
      if (p === '/api/v1/indexer') return w.indexers.map(x => ({ ...x }))
      const m = /^\/api\/v1\/indexer\/(\d+)$/.exec(p)
      if (m) { const x = w.indexers.find(i => i.id === Number(m[1])); if (!x) throw new Error('Prowlarr returned HTTP 404'); return { ...x } }
      if (p === '/api/v1/indexerstatus') return w.status
      if (p === '/api/v1/indexerproxy') return w.proxies
      if (p.startsWith('/api/v1/log')) return { records: w.log }
      if (p === '/api/v1/indexer/schema') return w.schema
      throw new Error(`unexpected ${p}`)
    },
    put: async (p: string, body: any) => { calls.push(`PUT ${p}`); const i = w.indexers.findIndex(x => x.id === Number(p.split('/').pop())); w.indexers[i] = { ...body } },
    delete: async (p: string) => { calls.push(`DELETE ${p}`); w.indexers = w.indexers.filter(x => x.id !== Number(p.split('/').pop())) },
    post: async (p: string, body: any) => {
      calls.push(`POST ${p}`)
      if (p === '/api/v1/indexer/test') { if (w.testFails.has(body.id)) throw new Error('Prowlarr returned HTTP 400'); return {} }
      if (p === '/api/v1/indexer') { if (w.testFails.has(-1)) throw new Error('Prowlarr returned HTTP 400'); w.indexers.push({ ...body, id: 99 }); w.added.push(body); return {} }
      throw new Error(`unexpected ${p}`)
    },
  } as unknown as CoreEndpointClient
  return { client, calls }
}
const world = (): World => ({
  indexers: [
    { id: 5, name: 'Foo', enable: true, tags: [], appProfileId: 1, definitionName: 'foo', indexerUrls: ['https://foo.example/'] },
    { id: 14, name: 'Bar', enable: true, tags: [1], appProfileId: 1, definitionName: 'bar', indexerUrls: ['https://bar.example/'] },
    { id: 2, name: 'Fine', enable: true, tags: [], appProfileId: 1, definitionName: 'fine', indexerUrls: ['https://fine.example/'] },
  ],
  status: [{ indexerId: 5, disabledTill: '2026-12-03T08:00:00Z', initialFailure: '2026-12-02T08:00:00Z' }, { indexerId: 14, disabledTill: '2026-12-02T20:00:00Z' }],
  proxies: [{ implementation: 'FlareSolverr', name: 'FlareSolverr', tags: [1] }],
  log: [
    { time: '2026-12-02T10:00:00Z', level: 'Error', logger: 'Cardigann', message: 'Cloudflare protection detected for [Foo], Flaresolverr may be required.' },
    { time: '2026-12-02T10:01:00Z', level: 'Warn', logger: 'Cardigann', message: 'Request Limit reached for Bar. Disabled for 00:00:07: HTTP request failed: [429:TooManyRequests] [GET] at [https://bar.example/search.php?search=secret+title]' },
  ],
  schema: [{ definitionName: 'thepiratebay', name: 'The Pirate Bay', privacy: 'public', protocol: 'torrent', implementation: 'Cardigann', language: 'en-US', supportsSearch: true }],
  testFails: new Set(), added: [],
})
const NOW = Date.parse('2026-12-02T12:00:00Z')
function make(w: World, over: Partial<IndexerDeps> = {}) {
  const f = fake(w)
  const audits: string[] = []
  const svc = new IndexerService({ prowlarr: async () => f.client, audit: async (a, d) => { audits.push(`${a}:${JSON.stringify(d)}`) }, now: () => NOW, ...over })
  return { svc, audits, calls: f.calls, w }
}

test('status: each failing indexer has its reason and the actions that fit', async () => {
  const { svc } = make(world())
  const s = await svc.status()
  assert.deepEqual(s.failing.map(f => [f.name, f.cause.kind, f.canFlare, f.usesFlare]), [['Bar', 'rate-limit', false, true], ['Foo', 'cloudflare', true, false]])
  assert.equal(s.flaresolverr, true)
  // The site's address in a log line is cut down to its origin: the search words are not kept.
  assert.doesNotMatch(JSON.stringify(s), /secret/)
})

test('status: no FlareSolverr proxy means no FlareSolverr button', async () => {
  const w = world(); w.proxies = []
  const s = await make(w).svc.status()
  assert.equal(s.failing.find(f => f.name === 'Foo')!.canFlare, false)
})

test('flaresolverr: audited first, tag put on that one indexer, read back, then tested', async () => {
  const w = world()
  const { svc, audits, calls } = make(w)
  const r = await svc.act({ action: 'flaresolverr', id: 5 }, 'a@b')
  assert.equal(r.done, true)
  assert.match(r.summary, /FlareSolverr and passed/)
  assert.deepEqual(w.indexers.find(i => i.id === 5)!.tags, [1])
  assert.deepEqual(w.indexers.find(i => i.id === 14)!.tags, [1])
  assert.deepEqual(w.indexers.find(i => i.id === 2)!.tags, [])
  assert.match(audits[0], /arr\.indexer\.flaresolverr/)
  assert.ok(calls.indexOf('PUT /api/v1/indexer/5') < calls.indexOf('POST /api/v1/indexer/test'))
})

test('flaresolverr: refused when no proxy is set up; an audit that fails stops everything', async () => {
  const w = world(); w.proxies = []
  await assert.rejects(make(w).svc.act({ action: 'flaresolverr', id: 5 }, 'a'), (e: any) => e instanceof IndexerRefusal && e.code === 'no_flaresolverr')
  const w2 = world()
  const { svc } = make(w2, { audit: async () => { throw new Error('no audit') } })
  await assert.rejects(svc.act({ action: 'disable', id: 5 }, 'a'), /no audit/)
  assert.equal(w2.indexers.find(i => i.id === 5)!.enable, true)
})

test('test: a failing test says why, from the log', async () => {
  const w = world(); w.testFails.add(5)
  const r = await make(w).svc.act({ action: 'test', id: 5 }, 'a')
  assert.equal(r.done, false)
  assert.match(r.summary, /Cloudflare/)
})

test('pause: switched off, kept for N days, shown as paused, and switched on again when the days are up', async () => {
  const w = world()
  let now = NOW
  const pauses: Record<string, string> = {}
  const { svc, audits } = make(w, { now: () => now, pauses: { load: async () => ({ ...pauses }), save: async p => { for (const k of Object.keys(pauses)) delete pauses[k]; Object.assign(pauses, p) } } })
  const r = await svc.act({ action: 'pause', id: 5, days: 3 }, 'a')
  assert.equal(r.done, true)
  assert.equal(w.indexers.find(i => i.id === 5)!.enable, false)
  assert.equal(r.status.failing.find(f => f.name === 'Foo')!.state, 'paused')
  await assert.rejects(svc.act({ action: 'pause', id: 2, days: 400 }, 'a'), /Pause for/)
  now += 3 * 86_400_000 + 1000
  assert.deepEqual(await svc.resumeDue(), [5])
  assert.equal(w.indexers.find(i => i.id === 5)!.enable, true)
  assert.ok(audits.some(a => a.startsWith('arr.indexer.resume')))
})

test('disable and remove touch only the named indexer, and are read back', async () => {
  const w = world()
  const { svc } = make(w)
  assert.equal((await svc.act({ action: 'disable', id: 5 }, 'a')).done, true)
  assert.equal(w.indexers.find(i => i.id === 5)!.enable, false)
  assert.equal(w.indexers.find(i => i.id === 14)!.enable, true)
  const rm = await svc.act({ action: 'remove', id: 14 }, 'a')
  assert.equal(rm.done, true)
  assert.deepEqual(w.indexers.map(i => i.id), [5, 2])
})

test('replacements and add: only offered ones, tested by Prowlarr first, never added when the test fails', async () => {
  const w = world()
  const { svc } = make(w)
  assert.deepEqual((await svc.replacements()).map(r => r.definition), ['thepiratebay'])
  await assert.rejects(svc.act({ action: 'add', definition: 'nope' }, 'a'), /not one Prowlarr offers/)
  w.testFails.add(-1)
  const bad = await svc.act({ action: 'add', definition: 'thepiratebay' }, 'a')
  assert.equal(bad.done, false)
  assert.equal(w.added.length, 0)
  w.testFails.clear()
  const ok = await svc.act({ action: 'add', definition: 'thepiratebay' }, 'a')
  assert.equal(ok.done, true)
  assert.equal(w.added[0].appProfileId, 1)
})

test('without a Prowlarr connection: nothing configured, actions refused', async () => {
  const svc = new IndexerService({ prowlarr: async () => null, audit: async () => {}, now: () => NOW })
  assert.equal((await svc.status()).configured, false)
  await assert.rejects(svc.act({ action: 'test', id: 1 }, 'a'), (e: any) => e instanceof IndexerRefusal && e.status === 503)
})
