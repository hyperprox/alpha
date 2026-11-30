// Writes the generated "Every app" section of docs/catalogue.md, or with --json prints every recipe's info for the website.
// Run from apps/api:  node_modules/.bin/tsx scripts/gen-catalogue-docs.ts [--json]
import { readFileSync, writeFileSync } from 'node:fs'
import { CATALOGUE, CATEGORY_LABELS } from '../src/lib/catalogue'
import { renderCatalogueDocs, DOCS_START, DOCS_END } from '../src/lib/catalogue-info'

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(CATALOGUE.map(r => ({
    id: r.id, name: r.name, category: r.category, categoryLabel: CATEGORY_LABELS[r.category], port: r.port, vm: r.install.kind === 'vm',
    needsDocker: r.needsDocker, publishable: Boolean(r.publishable), keywords: r.keywords ?? [], firstLogin: r.firstLogin ?? null, info: r.info,
  })), null, 1))
} else {
  const file = new URL('../../../docs/catalogue.md', import.meta.url)
  const doc = readFileSync(file, 'utf8')
  const block = renderCatalogueDocs(CATALOGUE, CATEGORY_LABELS)
  const a = doc.indexOf(DOCS_START), b = doc.indexOf(DOCS_END)
  const next = a >= 0 && b > a
    ? doc.slice(0, a) + block + doc.slice(b + DOCS_END.length)
    : doc.replace(/\n## Home Assistant, Immich and Open WebUI\n/, `\n${block}\n\n## Home Assistant, Immich and Open WebUI\n`)
  if (next === doc) throw new Error('could not place the section')
  writeFileSync(file, next)
}
