// A fresh install has no pinned host key at all. The owner's first sign-in must still verify the nodes (it used to
// return early because "no pin is left unconfirmed", so every node stayed unpinned and the node login failed with
// "has no pinned host key"). Mocks only: no node is contacted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyHomeHostKeys } from '../src/lib/setup-checklist'
import type { VerifyDeps } from '../src/lib/hostkey-verify'

test('verifyHomeHostKeys(onlyIfNeeded) still checks the nodes when nothing is pinned yet', async () => {
  const touched: string[] = []
  const fail = (what: string) => async (): Promise<never> => { touched.push(what); throw new Error(`stub: ${what}`) }
  const verify = {
    probe: fail('probe'), prove: fail('prove'), session: fail('session'),
    pin: async () => ({ fingerprint: null, source: null }),
    record: fail('record'),
    anchor: async () => { touched.push('anchor'); return null },
    tailnet: async () => null, whois: async () => null, route: async () => null, wireguard: async () => [],
    audit: async () => undefined, alert: async () => undefined,
  } as unknown as VerifyDeps
  const hardware = {
    nodes: async () => ['node-a'],
    addresses: async () => ({ 'node-a': '192.0.2.10' }),
    login: async () => null,
  } as any
  let err = ''
  const res = await verifyHomeHostKeys('test', { onlyIfNeeded: true, hardware, verify, pinState: async () => ({ pin: null, src: null }) }).catch((e: any) => { err = String(e?.message ?? e); return [] })
  assert.equal(err, '')
  assert.ok(Array.isArray(res))
  assert.ok(touched.length > 0, 'the run went on to look at the node instead of returning with nothing done')
})

test('verifyHomeHostKeys(onlyIfNeeded) does nothing once every node is pinned and confirmed', async () => {
  const touched: string[] = []
  const verify = new Proxy({}, { get: (_t, k) => async () => { touched.push(String(k)); return null } }) as unknown as VerifyDeps
  const hardware = { nodes: async () => ['node-a'], addresses: async () => ({}), login: async () => null } as any
  const res = await verifyHomeHostKeys('test', { onlyIfNeeded: true, hardware, verify, pinState: async () => ({ pin: 'SHA256:x', src: 'verified' as any }) })
  assert.deepEqual(res, [])
  assert.deepEqual(touched, [])
})
