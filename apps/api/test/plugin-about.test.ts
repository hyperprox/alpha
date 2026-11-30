// A plug-in's own page opens with its `about` sentence: a field on the manifest, one or two plain sentences, no jargon.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLUGINS } from '../src/plugins'

test('every public plug-in has an about of one or two plain sentences', () => {
  for (const p of PLUGINS) {
    const a = p.manifest.about
    assert.ok(a && a.length > 40 && a.length < 330, `${p.manifest.id} needs an about`)
    assert.ok((a.match(/[.!?](\s|$)/g) ?? []).length <= 3, `${p.manifest.id}: keep it to a couple of sentences`)
  }
})
