// bootstrap.sh gives HyperProx its own node login (an SSH key it authorized on the nodes) and hands it to the
// setup wizard, which holds it in memory and passes it to the API at the end. It must arrive intact, only once,
// and be forgotten afterwards. No node is contacted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
const onboard = createRequire(import.meta.url)('../onboarding.js')

test('a node login key held for the hand-over reaches the API and is then forgotten', async () => {
  let got = null, keyHeader = null
  const api = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d })
    req.on('end', () => {
      got = JSON.parse(b); keyHeader = req.headers['x-setup-key']
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, held: { nodeLogin: { nodes: ['n1'] }, godaddy: false } }))
    })
  })
  await new Promise(r => api.listen(0, '127.0.0.1', r))
  try {
    onboard.forget()
    onboard.holdNodeLoginKey('root', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n', ['n1', 'bad name!', 'n2'])
    assert.deepEqual(onboard.heldSummary().nodeLogin, { nodes: ['n1', 'n2'] })
    const r = await onboard.handOff(api.address().port, 'SETUPKEY', 'cmVjb3Jk')
    assert.equal(r.ok, true)
    assert.equal(keyHeader, 'SETUPKEY')
    assert.equal(got.nodeLogin.username, 'root')
    assert.match(got.nodeLogin.privateKey, /BEGIN OPENSSH PRIVATE KEY/)
    assert.deepEqual(got.nodeLogin.nodes, ['n1', 'n2'])
    assert.equal(got.hostRecord, 'cmVjb3Jk')
    assert.equal(onboard.heldSummary().nodeLogin, null, 'forgotten after a successful hand-over')
  } finally { api.close() }
})
