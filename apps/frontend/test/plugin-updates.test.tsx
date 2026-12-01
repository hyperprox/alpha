// The Updates card, the changelog and "update all", on the page side: states and words, the changelog view with breaking
// changes, the idle wait, and the rendered card, line and changelog.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/plugin-updates.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import type { UpdatesCard, UpdatesCardProgram, UpdatesJob, UpdatesStep } from '@hyperprox/types'
import { LOADING_STEPS, loadingStep, readingWords, startRefusal, cardQuery, changelogView, checkedWords, idleWords, isBusy, needsWords, programState, stateWords, viewOfAllJob, waitingCount } from '../lib/app-update'
import { ChangelogList } from '../components/updates/ChangelogList'

const prog = (over: Partial<UpdatesCardProgram> = {}): UpdatesCardProgram => ({ kind: 'update', name: 'Sonarr', installed: '4.0.20', latest: '4.0.21', updateAvailable: true, notes: [], notesUrl: null, blocked: null, ...over })

test('states: up to date, update available, cannot be done from here, shown only, not checked', () => {
  assert.equal(stateWords(prog()), 'Update available')
  assert.equal(stateWords(prog({ updateAvailable: false })), 'Up to date')
  assert.equal(programState(prog({ blocked: 'started with docker run' })), 'blocked')
  assert.match(stateWords(prog({ blocked: 'x' })), /cannot be done from here/)
  assert.equal(programState(prog({ kind: 'show', updateAvailable: true })), 'show-update')
  assert.equal(programState(prog({ kind: 'show', updateAvailable: false, installed: '7.24.5', latest: '7.24.5' })), 'show-current')
  assert.equal(stateWords(prog({ kind: 'show', unknown: 'did not say', updateAvailable: false })), 'Not checked')
})

test('counts and times in words', () => {
  const card = { plugin: 'x', checkedAt: null, programs: [prog(), prog({ updateAvailable: false }), prog({ kind: 'show' })], updatable: 1, updateAll: false } as UpdatesCard
  assert.equal(waitingCount(card), 2)
  assert.equal(waitingCount(null), 0)
  assert.equal(needsWords(1), '1 update available')
  assert.equal(needsWords(3), '3 updates available')
  const now = Date.parse('2026-12-01T12:00:00Z')
  assert.equal(checkedWords('2026-12-01T11:57:00Z', now), 'Checked 3 min ago')
  assert.equal(checkedWords('2026-12-01T11:59:50Z', now), 'Checked just now')
  assert.equal(checkedWords(null, now), 'Not checked yet')
  assert.equal(cardQuery('arrstack'), '/api/updates/plugin-apps?plugin=arrstack')
  assert.equal(cardQuery('plex', { plan: true, refresh: true }), '/api/updates/plugin-apps?plugin=plex&plan=1&refresh=1')
})

test('changelog view: grouped by version with the breaking lines collected', () => {
  const v = changelogView([{ version: '2.0.0', text: 'Big. BREAKING: x', breaking: true, breakingLines: ['BREAKING: x'] }, { version: '1.9.1', text: 'Fix', breaking: false, breakingLines: [] }])
  assert.equal(v.empty, false)
  assert.deepEqual(v.breaking, [{ version: '2.0.0', line: 'BREAKING: x' }])
  assert.deepEqual(v.groups.map(g => [g.version, g.breaking]), [['2.0.0', true], ['1.9.1', false]])
  assert.equal(changelogView([]).empty, true)
})

test('changelog list: breaking changes highlighted, no notes says so with the link, only https links', () => {
  const html = renderToStaticMarkup(<ChangelogList name="Demo" notesUrl="https://example.com/notes" notes={[{ version: '2.0.0', url: 'https://example.com/v2', text: 'BREAKING: x', breaking: true, breakingLines: ['BREAKING: x'] }, { version: '1.9.1', text: 'Fix a thing' }]} />)
  assert.match(html, /Check before updating/)
  assert.match(html, /breaking change/)
  assert.match(html, /Full release notes/)
  assert.match(html, /<details[^>]*open/)
  const none = renderToStaticMarkup(<ChangelogList notes={[]} notesUrl="https://example.com/notes" />)
  assert.match(none, /No changelog available/)
  assert.match(none, /href="https:\/\/example\.com\/notes"/)
  const bad = renderToStaticMarkup(<ChangelogList notes={[]} notesUrl="javascript:alert(1)" />)
  assert.doesNotMatch(bad, /javascript:/)
})

test('waiting for idle: the plan says busy, and the words say what to do', () => {
  assert.equal(isBusy({ issues: [{ busy: true }] }), true)
  assert.equal(isBusy({ issues: [{}] }), false)
  assert.equal(isBusy(null), false)
  assert.match(idleWords(0), /just started/)
  assert.match(idleWords(5 * 60_000), /5 min so far[\s\S]*Keep this window open/)
})

const step = (action: string, status: string, target = '700', over: Partial<UpdatesStep> = {}): UpdatesStep => ({ id: `${action}${target}`, seq: 1, target, action, status, ...over } as UpdatesStep)
const job = (status: string, steps: UpdatesStep[]): UpdatesJob => ({ id: 'j', status, steps } as unknown as UpdatesJob)

test('update all: it stops at the first failure and says how far it got', () => {
  assert.equal(viewOfAllJob(null, ['a']).stage, 'running')
  assert.equal(viewOfAllJob(job('done', [step('app', 'ok'), step('app', 'ok', '701')]), ['a', 'b']).stage, 'done')
  const f = viewOfAllJob(job('paused', [step('app', 'ok'), step('app', 'failed', '701', { reason: 'check failed' }), step('app', 'pending', '702')]), ['a', 'b', 'c'])
  assert.equal(f.stage, 'failed')
  assert.equal(f.failedVmid, '701')
  assert.match(f.text, /1 of 3 updated[\s\S]*first failure[\s\S]*not touched/)
  assert.equal(viewOfAllJob(job('awaiting-confirm', [step('app', 'pending')]), ['a']).stage, 'awaiting')
})

test('reading the plan: three steps shown, progress in words, and no bare timeout', async () => {
  assert.equal(LOADING_STEPS.length, 3)
  assert.deepEqual([0, 5, 30].map(loadingStep), [0, 1, 2])
  assert.equal(readingWords(null), 'Looking for the apps in the guest…')
  assert.equal(readingWords({ total: 5, done: 2, name: 'Sonarr', slow: [] }), 'Reading 3 of 5 apps (Sonarr)…')
  assert.equal(readingWords({ total: 1, done: 0, name: 'Seerr', slow: [] }), 'Reading 1 of 1 app (Seerr)…')
  assert.match(readingWords({ total: 5, done: 5, name: null, slow: ['Radarr'] }), /Reading 5 of 5 apps….*Slow: Radarr/)
  assert.equal(cardQuery('arrstack', { plan: true, refresh: true, only: ['a:b', 'c:d'] }), '/api/updates/plugin-apps?plugin=arrstack&plan=1&refresh=1&only=a%3Ab%2Cc%3Ad')
  assert.match(startRefusal({ status: 504, code: 'read_timeout', error: 'Reading the guest took longer than 45 seconds' }), /longer than 45/)
})

test('apiRead tells each 202 body to the caller, so a dialog can show how far the server is', async () => {
  const { apiRead } = await import('../lib/updates-read')
  const seen: unknown[] = []
  const g = globalThis as any
  const real = g.fetch
  let n = 0
  g.fetch = async () => new Response(JSON.stringify(n++ < 2 ? { reading: true, progress: { total: 5, done: n } } : { ok: 1 }), { status: n <= 2 ? 202 : 200, headers: { 'content-type': 'application/json' } })
  try {
    const r = await apiRead('/api/x', 'GET', undefined, { sleep: async () => {}, onReading: b => seen.push(b.progress.done) })
    assert.equal(r.ok, true)
    assert.deepEqual(seen, [1, 2])
  } finally { g.fetch = real }
})
