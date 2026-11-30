// The settings batch's pure parts: the poll's reconnect step, when the certificate card shows, the intro fold.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextReachability } from '../lib/session'
import { isBareAddress, showsCertificateCard } from '../components/dashboard/CertificateCard'

test('a poll that gets no answer marks HyperProx down; the first answer after that is a reconnection, once', () => {
  assert.deepEqual(nextReachability(false, true), { down: false, reconnected: false })
  assert.deepEqual(nextReachability(false, false), { down: true, reconnected: false })
  assert.deepEqual(nextReachability(true, false), { down: true, reconnected: false })
  assert.deepEqual(nextReachability(true, true), { down: false, reconnected: true })
  assert.deepEqual(nextReachability(nextReachability(true, true).down, true), { down: false, reconnected: false })
})

test('the certificate card shows only to an owner or admin on https at a bare address, and not once hidden', () => {
  assert.ok(isBareAddress('192.0.2.10'))
  assert.ok(isBareAddress('[2001:db8::1]'))
  assert.equal(isBareAddress('hyperprox.example.com'), false)
  const ip = { protocol: 'https:', hostname: '192.0.2.10' }
  assert.equal(showsCertificateCard(ip, 'owner', false), true)
  assert.equal(showsCertificateCard(ip, 'admin', false), true)
  assert.equal(showsCertificateCard(ip, 'operator', false), false)
  assert.equal(showsCertificateCard(ip, 'viewer', false), false)
  assert.equal(showsCertificateCard(ip, 'admin', true), false)
  assert.equal(showsCertificateCard({ protocol: 'http:', hostname: '192.0.2.10' }, 'admin', false), false)
  assert.equal(showsCertificateCard({ protocol: 'https:', hostname: 'hyperprox.example.com' }, 'admin', false), false)
})
