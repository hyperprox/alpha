// What HyperProx already includes is marked in the recipe data, and no recipe without a plug-in is named like one that exists.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CATALOGUE } from "../src/lib/catalogue"
import { PLUGINS } from "../src/plugins"

test("grafana is built in, with a page to open; nothing else is marked built in", () => {
  const b = CATALOGUE.filter(r => r.builtIn)
  assert.deepEqual(b.map(r => r.id), ["grafana"])
  assert.equal(b[0].builtIn!.href, "/monitoring")
  assert.match(b[0].builtIn!.what, /Prometheus and Grafana/)
})

test("an app that already has a plug-in says so: no recipe without one shares an id or a name with a plug-in", () => {
  const ids = new Set(PLUGINS.map(p => p.manifest.id))
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
  const names = new Map(PLUGINS.map(p => [norm(p.manifest.name), p.manifest.id]))
  for (const r of CATALOGUE.filter(x => !x.info?.plugin)) {
    assert.ok(!ids.has(r.id), `${r.id} has a plug-in but the recipe does not say so`)
    assert.ok(!names.has(norm(r.name)), `${r.name} matches the plug-in ${names.get(norm(r.name))}, but the recipe does not say so`)
  }
})

test("vaultwarden says HyperProx already includes one for its own sign-in", () => {
  assert.match((CATALOGUE.find(r => r.id === "vaultwarden")!.notes ?? []).join(" "), /already uses a Vaultwarden it includes/)
})
