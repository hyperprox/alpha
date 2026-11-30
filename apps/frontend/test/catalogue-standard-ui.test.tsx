// The Catalogue standard on the page: the seven points with a mark each, "Set this up" for a missing one that can be set up,
// a link for one the person finishes elsewhere, and the install review's switches.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/catalogue-standard-ui.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import { StandardList, PlanStandard, countOf, STD_DEFAULTS, SWITCHABLE, type StdPoint, type StdPlanItem } from '../components/catalogue/StandardChecklist'

const pts: StdPoint[] = [
  { id: 'address', label: 'Web address, proxy host and certificate', state: 'ok', detail: 'Reachable at https://a.example.test.' },
  { id: 'vault', label: 'Login kept in the vault', state: 'missing', detail: 'No login for it is in the vault.', fix: { label: 'Set this up', kind: 'link', href: '/settings/secrets' } },
  { id: 'backup', label: 'Backup', state: 'missing', detail: 'No backup job covers it.', fix: { label: 'Set this up', kind: 'action' } },
  { id: 'monitoring', label: 'Monitoring with alerts', state: 'unknown', detail: 'Could not be checked.' },
  { id: 'updates', label: 'Place under the update policy', state: 'missing', detail: 'The update policy excludes this guest.' },
  { id: 'plugin', label: 'Plug-in panel', state: 'na', detail: 'No plug-in exists for this app yet.' },
  { id: 'media', label: 'Connected to your media library', state: 'na', detail: 'Not a media app.' },
]

test('standard list: the count is of the points that apply, each state has its own mark, and N/A keeps its reason', () => {
  assert.deepEqual(countOf(pts), { ok: 1, applies: 5 })
  const html = renderToStaticMarkup(<StandardList points={pts} onFix={() => {}} />)
  assert.match(html, /Standard · 1 of 5/)
  assert.match(html, /✓/); assert.match(html, /Missing/); assert.match(html, /Unknown/); assert.match(html, /N\/A/)
  assert.match(html, /No plug-in exists for this app yet\./)
  assert.match(html, /Not a media app\./)
})

test('standard list: a missing point that can be set up has a Set this up button; one finished elsewhere is a link; one with no fix has neither', () => {
  const html = renderToStaticMarkup(<StandardList points={pts} onFix={() => {}} />)
  assert.equal((html.match(/<button/g) ?? []).length, 1, 'only the backup is a button')
  assert.match(html, /aria-label="Set up Backup"/)
  assert.match(html, /href="\/settings\/secrets"/)
  const update = html.slice(html.indexOf('Place under the update policy'))
  assert.doesNotMatch(update.slice(0, update.indexOf('Plug-in panel')), /Set this up/, 'an excluded guest is not offered a fix')
  const read = renderToStaticMarkup(<StandardList points={pts} />)
  assert.doesNotMatch(read, /<button/, 'a read-only list has no buttons')
})

const items: StdPlanItem[] = [
  { id: 'address', label: 'Web address, proxy host and certificate', state: 'later', detail: 'Not part of this install.' },
  { id: 'vault', label: 'Login kept in the vault', state: 'will', detail: 'A generated login is kept in the vault before the install runs.' },
  { id: 'backup', label: 'Backup', state: 'will', detail: 'Added to a backup job.' },
  { id: 'monitoring', label: 'Monitoring with alerts', state: 'will', detail: 'Checked every minute.' },
  { id: 'updates', label: 'Place under the update policy', state: 'will', detail: 'Put under the update policy.' },
  { id: 'plugin', label: 'Plug-in panel', state: 'na', detail: 'No plug-in exists for this app yet.' },
  { id: 'media', label: 'Connected to your media library', state: 'na', detail: 'Not a media app.' },
]

test('install review: what the install does about each point, with a switch only on the optional steps that apply', () => {
  const html = renderToStaticMarkup(<PlanStandard items={items} choices={STD_DEFAULTS} onChoices={() => {}} />)
  assert.match(html, /Standard · 4 of 5 done by this install/)
  assert.match(html, /Will be set up/)
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3, 'backup, monitoring and updates; the plug-in does not apply')
  assert.deepEqual([...SWITCHABLE], ['backup', 'monitoring', 'updates', 'plugin'])
  const off = renderToStaticMarkup(<PlanStandard items={items} choices={{ ...STD_DEFAULTS, backup: false }} onChoices={() => {}} />)
  assert.equal((off.match(/checked=""/g) ?? []).length, 2)
})
