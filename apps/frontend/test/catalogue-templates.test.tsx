// The Templates move: Catalogue sections, Storage's Templates & ISOs tab, plug-in requests and the old page's redirects.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { byDemand, requestFor, requestLink } from '../lib/plugin-requests'
import { RequestButton } from '../components/catalogue/RequestButton'
import { sectionFromLocation } from '../components/catalogue/TemplateSections'
import { groupByStorage } from '../components/storage/TemplatesIsos'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const moved = require('../redirects') as Array<{ source: string; destination: string; permanent: boolean; has?: Array<{ key: string; value: string }> }>

const req = (n: number, app: string, id: string, votes: number) => ({ app, catalogueId: id, number: n, url: `https://github.com/example/repo/issues/${n}`, votes })
const view = { repo: 'example/repo', requests: [req(4, 'GitLab', 'gitlab', 7)], fetchedAt: 'x', ok: true }

test('request link: only the app name, id and TurnKey flag; the repository comes from the API', () => {
  const u = new URL(requestLink('example/repo', { app: 'Odoo', id: 'odoo', turnkey: true }))
  assert.equal(u.origin + u.pathname, 'https://github.com/example/repo/issues/new')
  assert.equal(u.searchParams.get('template'), 'plugin_request.yml')
  assert.equal(u.searchParams.get('labels'), 'plugin-request')
  assert.equal(u.searchParams.get('title'), 'Plug-in request: Odoo')
  assert.equal(u.searchParams.get('catalogue_id'), 'odoo')
  assert.equal(u.searchParams.get('turnkey'), 'Yes')
  assert.deepEqual([...u.searchParams.keys()].sort(), ['app', 'catalogue_id', 'labels', 'template', 'title', 'turnkey'])
})

test('request button: new request, or add your vote to the issue that exists; nothing without a reading', () => {
  assert.match(renderToStaticMarkup(<RequestButton view={view} id="odoo" app="Odoo" />), /Request a plug-in[\s\S]*issues\/new|issues\/new[\s\S]*Request a plug-in/)
  const vote = renderToStaticMarkup(<RequestButton view={view} id="gitlab" app="GitLab" turnkey />)
  assert.match(vote, /Add your vote/); assert.match(vote, /7/); assert.match(vote, /issues\/4"/); assert.doesNotMatch(vote, /issues\/new/)
  assert.equal(renderToStaticMarkup(<RequestButton view={null} id="x" app="X" />), '')
})

test('demand: matched by id, then by name; most requested first, ties keep their order', () => {
  assert.equal(requestFor(view.requests, 'gitlab', 'x')?.number, 4)
  assert.equal(requestFor(view.requests, 'other', 'git-lab')?.number, 4)
  assert.equal(requestFor(view.requests, 'other', 'Odoo'), null)
  assert.deepEqual(byDemand(['a', 'b', 'c', 'd'], t => (t === 'c' ? 5 : t === 'd' ? 5 : 0)), ['c', 'd', 'a', 'b'])
})

test('sections: hash and old ?section links', () => {
  assert.equal(sectionFromLocation('#turnkey', ''), 'turnkey')
  assert.equal(sectionFromLocation('', '?section=base'), 'base-systems')
  assert.equal(sectionFromLocation('', '?section=yours'), 'your-templates')
  assert.equal(sectionFromLocation('#nope', ''), null)
})

test('storage: templates and ISOs are grouped per storage with the space they use', () => {
  const t = (storage: string, node: string, shared: boolean) => ({ node, storage, content: [], shared, freeGb: 10, totalGb: 100, active: true })
  const v = (storage: string, node: string, shared: boolean, size: number, name: string) => ({ volid: `${storage}:x/${name}`, storage, node, name, size, ctime: 0, shared, usedBy: [], usageKnown: true })
  const g = groupByStorage([t('nas', 'a', true), t('nas', 'b', true), t('local', 'a', false), t('local', 'b', false)], [v('nas', 'a', true, 100, 'x.tar.zst'), v('local', 'b', false, 5, 'y.tar.zst')], [v('nas', 'b', true, 1000, 'z.iso')])
  assert.deepEqual(g.map(x => [x.target.storage, x.target.node, x.ct.length, x.iso.length, x.used]), [['local', 'a', 0, 0, 0], ['local', 'b', 1, 0, 5], ['nas', 'a', 1, 1, 1100]])
})

test('old Templates page redirects to the Catalogue or Storage', () => {
  const to = (tab?: string) => moved.find(r => r.source === '/templates' && (tab ? r.has?.some(h => h.key === 'tab' && h.value === tab) : !r.has))?.destination
  assert.equal(to(), '/catalogue?section=base')
  assert.equal(to('iso'), '/storage?tab=templates')
  assert.equal(to('vm'), '/catalogue?section=yours')
  assert.equal(to('cloud'), '/catalogue?section=base')
  assert.ok(moved.filter(r => r.source === '/templates').every(r => r.permanent))
  assert.equal(moved.findIndex(r => r.source === '/templates' && !r.has), moved.length - 1, 'the plain rule comes last')
})
