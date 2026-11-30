// Every catalogue recipe carries its words, links, sizes and setup list (lib/catalogue-info.ts), and the docs match them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { CATALOGUE, CATEGORY_LABELS } from "../src/lib/catalogue"
import { INFO_SOURCE, renderCatalogueDocs, DOCS_START, DOCS_END } from "../src/lib/catalogue-info"

const SPDX = /^(LicenseRef-[A-Za-z0-9.-]+|[A-Za-z0-9][A-Za-z0-9.+-]*)$/
// This is public text: it must not hold a street address of anyone's network.
const IPV4 = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/
// https, a real host, no credentials, no query, no spaces. A semicolon is allowed for one git web address (a path parameter).
const URL_OK = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/[A-Za-z0-9._~%+\/:;=?@#-]*)?$/i

test("every recipe has info, and every info belongs to a recipe", () => {
  for (const r of CATALOGUE) assert.ok(r.info, `${r.id} has no info`)
  const ids = new Set(CATALOGUE.map(r => r.id))
  for (const k of Object.keys(INFO_SOURCE)) assert.ok(ids.has(k), `info for unknown recipe ${k}`)
  assert.equal(Object.keys(INFO_SOURCE).length, CATALOGUE.length)
})

test("every recipe's info has all its fields, with valid links", () => {
  for (const r of CATALOGUE) {
    const i = r.info!
    assert.ok(i.summary.length > 10 && i.summary.length <= 120 && !i.summary.includes("\n"), `${r.id} summary is one line up to 120 characters`)
    const sentences = i.description.split(/(?<=[.!?])\s+/).filter(Boolean)
    assert.ok(sentences.length >= 2 && sentences.length <= 3, `${r.id} description is 2 to 3 sentences (${sentences.length})`)
    for (const [k, v] of [["website", i.links.website], ["docs", i.links.docs], ["license url", i.links.license.url], ...(i.links.source ? [["source", i.links.source]] : [])] as Array<[string, string]>) {
      assert.match(v, URL_OK, `${r.id} ${k} link: ${v}`)
    }
    assert.match(i.links.license.spdx, SPDX, `${r.id} licence id`)
    assert.ok(i.updates.length > 10, `${r.id} updates`)
    assert.ok(i.whatHyperProxSetsUp.length >= 4, `${r.id} setup list`)
    assert.deepEqual(
      { cores: i.requirements.cores, memoryMb: i.requirements.memoryMb, diskGb: i.requirements.diskGb },
      { cores: r.defaults.cores, memoryMb: r.defaults.memoryMb, diskGb: r.defaults.diskGb }, `${r.id} sizes come from the recipe`)
    assert.deepEqual(i.requirements.minimum, r.minimum)
    if (i.plugin !== null) assert.match(i.plugin, /^[a-z0-9][a-z0-9-]*$/)
    assert.doesNotMatch(JSON.stringify(i).replace(/0\.0\.0\.0/g, ''), IPV4, `${r.id} info holds an IP address`)
  }
})

test("the setup list follows what the recipe does", () => {
  const find = (id: string) => CATALOGUE.find(r => r.id === id)!.info!.whatHyperProxSetsUp.join("\n")
  assert.match(find("grafana"), /Installs Docker/)
  assert.match(find("grafana"), /vault/)
  assert.doesNotMatch(find("ollama"), /Installs Docker/)
  assert.match(find("home-assistant"), /virtual machine/)
  assert.match(find("immich"), /public name/)
  assert.match(find("nginx"), /Proxy page/)
  assert.match(find("tautulli"), /Gives no public name/)
  assert.match(find("wordpress"), /database passwords/)
})

test("docs/catalogue.md holds the generated section, current", () => {
  const doc = readFileSync(new URL("../../../docs/catalogue.md", import.meta.url), "utf8")
  const a = doc.indexOf(DOCS_START), b = doc.indexOf(DOCS_END)
  assert.ok(a >= 0 && b > a, "docs/catalogue.md has the generated markers")
  assert.equal(doc.slice(a, b + DOCS_END.length), renderCatalogueDocs(CATALOGUE, CATEGORY_LABELS),
    "docs/catalogue.md is out of date: run apps/api/node_modules/.bin/tsx apps/api/scripts/gen-catalogue-docs.ts")
})
