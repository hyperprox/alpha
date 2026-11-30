// The Media folders step's pure part: guessing what a folder holds, and the markup of a chosen list.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { MediaFolders, guessKind } from '../components/catalogue/MediaFolders'

test('a folder name says what it holds', () => {
  assert.equal(guessKind('/mnt/media/Movies'), 'movies')
  assert.equal(guessKind('/mnt/media/TV Shows'.replace(' ', '-')), 'tv')
  assert.equal(guessKind('/srv/music'), 'music')
  assert.equal(guessKind('/srv/Photos'), 'photos')
  assert.equal(guessKind('/srv/stuff'), 'other')
})

test('chosen folders show their type and a read-only box, with a way to remove each', () => {
  const html = renderToStaticMarkup(<MediaFolders recipeId="jellyfin" node="n1" value={[{ path: '/mnt/media/movies', kind: 'movies', readOnly: true }]} onChange={() => {}} />)
  assert.match(html, /\/mnt\/media\/movies/)
  assert.match(html, /read-only/)
  assert.match(html, /aria-label="Remove \/mnt\/media\/movies"/)
  assert.match(html, /Remember these as my media folders/)
  assert.match(html, /never change or delete a file/)
})
