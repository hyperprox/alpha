// Plug-in pages: the settings link, "Needs you" counting faults outside the queue, a paused header that says how old its
// numbers are, the switcher's dots, and the read-time words. Rendered to static HTML. All names are made up.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import "./css-stub"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { PluginSettingsLink } from '../components/plugins/PluginSettingsLink'
import { NeedsView } from '../components/plugins/arr/Needs'
import { ArrHeader } from '../components/plugins/arr/ArrHeader'
import { needsCount, otherNeeds, summaryLine, type PlainData } from '../components/plugins/arr/arr-plain'
import { toneOfReading, readAgoWord, NotSetUp } from '../components/plugins/visual/plugin-kit'
import { ChannelRow } from '../components/plugins/arr/LiveTv'

const noop = () => {}

test('the settings link opens that plug-in\'s dialog on the Plug-ins page', () => {
  const html = renderToStaticMarkup(<PluginSettingsLink id="arrstack">the Arr Stack settings</PluginSettingsLink>)
  assert.match(html, /href="\/plugins\?settings=arrstack"/)
  assert.match(html, /the Arr Stack settings/)
})

test('faults outside the queue are Needs-you items and count in the badge and the summary', () => {
  const v = { services: [{ name: 'Sonarr', up: false }, { name: 'Radarr', up: true }], indexers: [{ name: 'IdxA', state: 'failing' }, { name: 'IdxB', state: 'ok' }] }
  const o = otherNeeds(v, 1)
  assert.deepEqual(o.map(x => x.key), ['svc:Sonarr', 'indexers', 'vpn'])
  assert.match(o[0].title, /Sonarr is not answering/); assert.match(o[1].title, /1 indexer is failing/); assert.match(o[1].what, /IdxA/)
  assert.deepEqual(otherNeeds(null, 0), []); assert.deepEqual(otherNeeds({ services: [], indexers: [{ name: 'x', state: 'off' }] }, 0), [])
  const calm = { summary: { stuck: 0, text: '2 shows · nothing stuck' } } as unknown as PlainData
  assert.equal(needsCount(calm, 0, 3), 3)
  assert.match(summaryLine(calm, 0, 3), /3 stuck$/)
  assert.equal(summaryLine(calm, 0, 0), '2 shows · nothing stuck')
})

const view = (o: Partial<Parameters<typeof NeedsView>[0]> = {}) => renderToStaticMarkup(
  <NeedsView needs={[]} failed={[]} health={null} stuck={[]} unfiled={[]} canAct onMap={noop} onAct={noop} choices={[]} onChoice={noop} ready {...o} />)

test('"All good" is not said while an app is down, an indexer fails, or a reading failed', () => {
  assert.match(view(), /All good/)
  const down = view({ other: otherNeeds({ services: [{ name: 'Sonarr', up: false }], indexers: [] }, 0), onGoto: noop })
  assert.doesNotMatch(down, /All good/); assert.match(down, /Sonarr is not answering/); assert.match(down, /Open Advanced/)
  const unread = view({ readErrors: [{ text: 'Seerr’s requests could not be read: no answer', retry: noop }] })
  assert.doesNotMatch(unread, /All good/); assert.match(unread, /could not be read/); assert.match(unread, /Try again/)
})

test('a paused header says how old its numbers are', () => {
  const h = (live: boolean) => renderToStaticMarkup(<ArrHeader summary="2 shows" live={live} fresh={false} lastWord="12 min ago" onLive={noop} onRefresh={noop} loading={false} tab="needs" onTab={noop} needs={0} />)
  assert.match(h(false), /paused · updated 12 min ago/)
  assert.doesNotMatch(h(true).replace(/updated 12 min ago/, ''), /paused ·/)
})

test('switcher dots: a slow or not-set-up answer is "not checked", only a real fault is red', () => {
  assert.equal(toneOfReading(null), 'unknown')
  assert.equal(toneOfReading({ ok: true }), 'good'); assert.equal(toneOfReading({ ok: true, tone: 'warn' }), 'warn')
  assert.equal(toneOfReading({ ok: false, error: 'The router did not answer in time.' }), 'unknown')
  assert.equal(toneOfReading({ ok: false, error: 'request timed out' }), 'unknown')
  assert.equal(toneOfReading({ ok: false, code: 'not_configured', error: 'x' }), 'unknown')
  assert.equal(toneOfReading({ ok: false, error: 'Login refused (401).' }), 'bad')
})

test('read times are in plain words', () => {
  const t = Date.UTC(2026, 10, 30, 12, 0, 0)
  assert.equal(readAgoWord(t, t + 20_000), 'read just now'); assert.equal(readAgoWord(t, t + 4 * 60_000), 'read 4 min ago'); assert.equal(readAgoWord(t, t + 3 * 3_600_000), 'read 3 h ago')
})

test('a plug-in page that is not set up offers the way to set it up, not an error', () => {
  const html = renderToStaticMarkup(<NotSetUp id="immich" name="Immich" needs="an Immich on the cluster" hasSettings={false} installHref="/catalogue?recipe=immich" installLabel="Install Immich from the Catalogue" />)
  assert.match(html, /not set up/); assert.match(html, /Install Immich from the Catalogue/); assert.doesNotMatch(html, /role="alert"/)
  const withSettings = renderToStaticMarkup(<NotSetUp id="plex" name="Plex" needs={null} hasSettings />)
  assert.match(withSettings, /href="\/plugins\?settings=plex"/)
})

const ch = (o: Record<string, unknown> = {}) => ({
  id: 'c1', number: 5, name: 'Test Channel', icon: null, now: null, next: null, viewers: 0, canStream: true, guideHours: 48, guideShort: false, ready: null, sessions: [], problems: [], ...o,
}) as any

test('Live TV channel rows: a short guide or a channel that cannot stream gets Refresh guide on the row', () => {
  const row = (c: any, canAct = true, canRefresh = true) => renderToStaticMarkup(<ChannelRow ch={c} canAct={canAct} onAct={noop} nowMs={0} typical={48} canRefresh={canRefresh} />)
  assert.match(row(ch({ guideShort: true, guideHours: 6 })), /Refresh guide/)
  assert.match(row(ch({ canStream: false })), /Refresh guide/); assert.match(row(ch({ canStream: false })), /cannot stream right now/)
  assert.doesNotMatch(row(ch({ guideShort: true })), /Restart stream/)
  assert.doesNotMatch(row(ch({ guideShort: true }), false), /Refresh guide/, 'only admins get the button')
  assert.doesNotMatch(row(ch({ guideShort: true }), true, false), /Refresh guide/, 'not when this Tunarr has no guide task')
})
