import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLUGIN_REQUEST_REPO, RequestsCache, CACHE_MS, parseRequests, requestOf } from '../src/lib/plugin-requests'

const issue = (n: number, title: string, body = '', plus = 0, extra: object = {}) => ({ number: n, title, body, reactions: { '+1': plus }, ...extra })

test('plug-in requests: an issue becomes a request with its id and votes', () => {
  const r = requestOf(issue(7, 'Plug-in request: GitLab', '### App\n\nGitLab\n\n### Catalogue id\n\ngitlab\n\n### Is it a TurnKey appliance?\n\nYes', 5))!
  assert.deepEqual(r, { app: 'GitLab', catalogueId: 'gitlab', number: 7, url: `https://github.com/${PLUGIN_REQUEST_REPO}/issues/7`, votes: 5 })
})

test('plug-in requests: junk is dropped, pull requests too, and the list is most-voted first', () => {
  const list = parseRequests([issue(3, 'Plug-in request: B', '', 1), issue(2, 'Plug-in request: A', '', 9), issue(4, 'Plug-in request: PR', '', 0, { pull_request: {} }), null, { number: 'x', title: 'y' }, issue(5, 'Plug-in request:   ')])
  assert.deepEqual(list.map(r => r.app), ['A', 'B'])
  assert.equal(requestOf(issue(1, 'Plug-in request: X', '### Catalogue id\n\n../../etc'))!.catalogueId, '')
  assert.equal(requestOf(issue(1, 'x', '', 99999999999))?.votes, 1_000_000)
  assert.deepEqual(parseRequests('nope'), [])
})

test('plug-in requests: cached six hours, a failure keeps the last answer, an outage is not hammered', async () => {
  let t = 1_000_000, calls = 0, down = false
  const c = new RequestsCache(async url => { calls++; assert.match(url, /^https:\/\/api\.github\.com\/repos\/hyperprox\/hyperprox\/issues\?labels=plugin-request&state=open/); if (down) throw new Error('x'); return [issue(1, 'Plug-in request: A', '', 2)] }, () => t)
  assert.equal((await c.get()).requests.length, 1); assert.equal(calls, 1)
  t += CACHE_MS - 1; await c.get(); assert.equal(calls, 1)
  down = true; t += 2
  const v = await c.get()
  assert.equal(calls, 2); assert.equal(v.requests.length, 1); assert.equal(v.ok, true)
  const d = new RequestsCache(async () => { calls++; throw new Error('down') }, () => t)
  assert.deepEqual(await d.get(), { repo: PLUGIN_REQUEST_REPO, requests: [], fetchedAt: null, ok: false }); const n = calls
  await d.get(); assert.equal(calls, n)
})
