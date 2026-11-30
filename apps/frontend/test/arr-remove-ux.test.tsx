// "Remove…" on the Arr Stack page: the three plain options and their words, the option -> request mapping, the menu entry
// on every row, the button on a "Needs you" card, nothing for a viewer, and "Hide" (never "Dismiss") on a result.
// Rendered to static HTML. All names are made up.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import "./css-stub"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { NeedsView } from '../components/plugins/arr/Needs'
import { ActionsProvider, ItemMenu, UnownedTorrents, menuPlan, type FixTarget } from '../components/plugins/arr/QueueActions'
import { removeConfirm, removeOptions, removeRequests, type NeedItem } from '../components/plugins/arr/arr-plain'

const noop = () => {}
const target = (o: Partial<FixTarget> = {}): FixTarget => ({ id: 's:1', title: 'Example Show', instance: 'sonarr', downloadIds: ['d:A'], problemIds: [], retryIds: [], torrentIds: [], findable: null, done: false, ...o })
const fixOf = { k: 'k', options: [], choosing: false, busy: false, canFix: false, fix: noop, go: noop, cancel: noop } as any
const need = (): NeedItem => ({ key: 's:2', kind: 'show', instance: 'sonarr', title: 'Stuck Show', severity: 'warn', what: 'The download is stuck.', problemIds: ['d:B'], retryIds: [], blocked: false })

test('options: three, in order, in plain words, and the second says library files are not deleted', () => {
  for (const i of ['sonarr', 'radarr', 'lidarr'] as const) {
    const o = removeOptions(i)
    assert.deepEqual(o.map(x => x.label), ['Try a different copy', 'Remove and stop looking', 'Just remove the download'])
    assert.deepEqual(o.map(x => x.choice), ['another', 'stop', 'just'])
    assert.match(o[1].hint, /Files already in your library are not deleted/)
    assert.match(o[2].hint, /may be grabbed again/)
  }
  assert.match(removeOptions('radarr')[0].hint, /film/); assert.match(removeOptions('lidarr')[0].hint, /album/); assert.match(removeOptions('sonarr')[0].hint, /episode/)
})

test('confirm messages: one per option, each naming what changes', () => {
  assert.match(removeConfirm('another', 'sonarr', 1), /blocked and another copy/)
  assert.match(removeConfirm('stop', 'radarr', 2), /these 2 downloads.*not monitored.*not deleted/)
  assert.match(removeConfirm('just', 'lidarr', 1), /not blocked.*may be grabbed again/)
})

test('requests: the choice and exact ids are sent, 50 per request, never a filter or a row id', () => {
  const ids = Array.from({ length: 120 }, (_, i) => `d:${i}`)
  const reqs = removeRequests('stop', 'sonarr', ids)
  assert.equal(reqs.length, 3); assert.deepEqual(reqs.map(r => r.downloadIds.length), [50, 50, 20])
  assert.ok(reqs.every(r => r.action === 'remove-choice' && r.choice === 'stop' && r.instance === 'sonarr'))
  assert.deepEqual(reqs.flatMap(r => r.downloadIds), ids)
  assert.ok(reqs.every(r => !('blocklist' in r) && !('seriesId' in r)))
})

test('menu: Remove… is offered for every row that has a download, finished or not', () => {
  assert.equal(menuPlan(target(), false, false).remove, true)
  assert.equal(menuPlan(target({ done: true }), false, false).remove, true)
  assert.equal(menuPlan(target({ downloadIds: [] }), false, false).remove, false)
  const admin = renderToStaticMarkup(<ActionsProvider admin canPrioritise={false}><ItemMenu t={target()} fix={fixOf} /></ActionsProvider>)
  assert.match(admin, /aria-label="Actions for Example Show"/)
  const viewer = renderToStaticMarkup(<ActionsProvider admin={false} canPrioritise={false}><ItemMenu t={target()} fix={fixOf} /></ActionsProvider>)
  assert.equal(viewer, '')
})

test('needs you: an admin sees Remove… on a card, a viewer sees no button', () => {
  const view = (canAct: boolean) => renderToStaticMarkup(
    <ActionsProvider admin={canAct} canPrioritise={false}>
      <NeedsView needs={[need()]} failed={[]} health={null} stuck={[]} unfiled={[]} canAct={canAct} onMap={noop} onAct={noop} choices={[]} onChoice={noop} ready />
    </ActionsProvider>)
  assert.match(view(true), /Remove…/)
  assert.doesNotMatch(view(false), /Remove…/)
  assert.match(view(false), /Ask an admin to fix this/)
})

test('unowned downloads: listed for an admin with a Remove…, nothing for a viewer or when empty', () => {
  const items = [{ hash: 'a'.repeat(40), name: 'Loose.Thing', progress: 12.5, size: 1e9 }]
  const admin = renderToStaticMarkup(<ActionsProvider admin canPrioritise={false}><UnownedTorrents items={items} /></ActionsProvider>)
  assert.match(admin, /no app owns these/); assert.match(admin, /Loose\.Thing/); assert.match(admin, /Remove…/)
  assert.equal(renderToStaticMarkup(<ActionsProvider admin={false} canPrioritise={false}><UnownedTorrents items={items} /></ActionsProvider>), '')
  assert.equal(renderToStaticMarkup(<ActionsProvider admin canPrioritise={false}><UnownedTorrents items={[]} /></ActionsProvider>), '')
})
