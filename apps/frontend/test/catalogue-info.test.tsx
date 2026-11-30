// The Catalogue card and drawer helpers: the app's own summary wins, only https links show, and the plug-in link is a safe path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardSummary, quickLinks, allLinks, pluginHref, type AppInfo } from '../components/catalogue/app-info'

const info: AppInfo = {
  summary: 'Short.', description: 'One. Two.',
  links: { website: 'https://example.com', docs: 'http://insecure.example.com', source: null, license: { spdx: 'MIT', url: 'https://example.com/LICENSE' } },
  requirements: { cores: 1, memoryMb: 512, diskGb: 4, minimum: { cores: 1, memoryMb: 256, diskGb: 2 }, note: null },
  whatHyperProxSetsUp: ['a'], plugin: 'pihole', updates: 'apt',
}

test('card summary: the app summary, else the first sentence of the recipe summary', () => {
  assert.equal(cardSummary({ summary: 'First. Second.', info }), 'Short.')
  assert.equal(cardSummary({ summary: 'First. Second.', info: null }), 'First.')
})
test('only https links are shown', () => {
  assert.deepEqual(quickLinks(info).map(l => l.label), ['Website'])
  assert.deepEqual(allLinks(info).map(l => l.label), ['Website', 'Licence: MIT'])
  assert.deepEqual(quickLinks(null), [])
})
test('plug-in link is a plain path or nothing', () => {
  assert.equal(pluginHref(info), '/plugins/pihole')
  assert.equal(pluginHref({ ...info, plugin: null }), null)
  assert.equal(pluginHref({ ...info, plugin: '../x' }), null)
})
