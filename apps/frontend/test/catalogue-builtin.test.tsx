// The Catalogue's list: an app HyperProx already includes reads "Built in" with an Open button and no Install or Request a plug-in,
// a separate copy is tucked under a menu with a line saying why; an app that is not installed reads "Not installed" (never "not
// found"); the small facts line is made of short pieces that wrap cleanly on a phone.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/catalogue-builtin.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import { RecipeBrowser, type BrowseRecipe } from '../components/catalogue/RecipeBrowser'

const base = { summary: 'An app.', category: 'monitoring', needsDocker: true, defaults: { cores: 1, memoryMb: 512, diskGb: 8 }, minimum: { cores: 1, memoryMb: 512, diskGb: 8 }, firstLogin: null, notes: [], satisfies: null, installedAt: null }
const grafana = { ...base, id: 'grafana', name: 'Grafana', port: 3000, builtIn: { href: '/monitoring', what: 'its own monitoring: Prometheus and Grafana' }, info: null } as unknown as BrowseRecipe
const kuma = { ...base, id: 'uptime-kuma', name: 'Uptime Kuma', port: 3001, builtIn: null, info: { plugin: null, links: { website: 'https://example.test', docs: 'https://example.test/docs', source: null, license: { spdx: 'MIT', url: 'https://example.test/l' } } } } as unknown as BrowseRecipe
const withPlugin = { ...kuma, id: 'nextcloud', name: 'Nextcloud', info: { ...(kuma as any).info, plugin: 'nextcloud' } } as unknown as BrowseRecipe

const render = (recipes: BrowseRecipe[]) => renderToStaticMarkup(
  <RecipeBrowser recipes={recipes} running={{}} detectState="ready" filter="all" onFilter={() => {}} shown={recipes}
    categoryLabel={r => r.category} where={() => ''} canInstall installing={false} onInstall={() => {}}
    extra={r => ((r as any).info?.plugin ? null : <a href="https://github.test/issues/new">Request a plug-in</a>)} />)

test('an app HyperProx includes reads Built in, opens its page, and offers no Install and no Request a plug-in', () => {
  const html = render([grafana])
  assert.match(html, /Built in/)
  assert.match(html, /aria-label="Open Grafana in HyperProx"/)
  assert.match(html, /href="\/monitoring"/)
  assert.doesNotMatch(html, /aria-label="Install Grafana"/)
  assert.doesNotMatch(html, /Request a plug-in/)
  assert.doesNotMatch(html, /Not installed/)
})

test('a separate copy is under the menu, with the reason', () => {
  const html = render([grafana])
  assert.match(html, /aria-label="More for Grafana"/)
  // The reason and the install button live in a pop-up that is only drawn once opened (PopPanel, on document.body).
  assert.doesNotMatch(html, /Install a separate copy/)
  assert.match(html, /aria-haspopup="true"/)
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'components/catalogue/RecipeBrowser.tsx'), 'utf8')
  assert.match(src, /HyperProx already includes \{r\.builtIn!\.what\}\. Install a separate copy only if you want one of your own/)
  assert.match(src, /aria-label=\{`Install a separate copy of \$\{r\.name\}`\}/)
})

test('an app that is not installed says so plainly, and Request a plug-in appears only where there is no plug-in', () => {
  const html = render([kuma, withPlugin])
  assert.match(html, /Not installed/)
  assert.doesNotMatch(html, /not found/i)
  assert.equal((html.match(/Request a plug-in/g) ?? []).length, 1, 'only the app without a plug-in')
})

test('the facts line is separate short pieces, so it wraps between them on a phone', () => {
  const html = render([kuma])
  const line = html.slice(html.indexOf('class="cat-req font-mono"'))
  for (const piece of ['<span>1 core</span>', '<span>512 MB</span>', '<span>8 GB</span>', '<span>:3001</span>', '<span>docker</span>']) assert.ok(line.includes(piece), piece)
  assert.match(html, /\.cat-req>span\{white-space:nowrap\}/)
  assert.match(html, /max-width:640px\)\{\.cat-req\{gap:2px 12px\}\.cat-req>span\+span::before\{content:none/)
})
