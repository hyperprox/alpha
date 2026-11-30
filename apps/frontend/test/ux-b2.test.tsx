// Network and services page fixes: card actions, picker, pulls, job replay, install progress, certificate actions, mail wording.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/ux-b2.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import { HostCard, type HostView } from '../components/proxy/HostCard'
import { detectedGuests } from '../lib/proxy-detected'
import { isJobStart, rerunFor } from '../lib/vpn-rerun'
import { pullFor } from '../lib/ai-pulls'
import { installProgress } from '../components/catalogue/RunningInstalls'
import { inventoryActions } from '../components/certificates/Inventory'
import { mailDestination, mxFailureText } from '../lib/dns-mx'

const host = (o: Partial<HostView> = {}): HostView => ({
  id: '7', instanceId: 'i1', instanceName: 'edge', kind: 'npm', domains: ['app.example.org'],
  forwardScheme: 'http', forwardHost: '10.0.0.5', forwardPort: 8080, enabled: true, readOnly: false,
  tls: { kind: 'certificate', expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString() }, online: true, ...o,
})
const html = (h: HostView, admin = true) => renderToStaticMarkup(<HostCard h={h} admin={admin} onEdit={() => {}} onAction={() => {}} onRenew={() => {}} onRecheck={() => {}} />)

test('a card with under 30 days left offers Renew certificate; a healthy one does not', () => {
  assert.match(html(host()), /Renew the certificate for app\.example\.org/)
  assert.ok(!/Renew the certificate/.test(html(host({ tls: { kind: 'certificate', expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString() } }))))
  assert.ok(!/Renew the certificate/.test(html(host(), false)), 'viewer')
  assert.ok(!/Renew the certificate/.test(html(host({ kind: 'caddy' }))), 'only NPM has a request to make')
})

test('a host that is not answering offers Check again', () => {
  assert.match(html(host({ online: false })), /Check app\.example\.org again/)
  assert.ok(!/again/.test(html(host({ online: true }))))
})

test('the proxy picker lists each container once, ignoring VMs and unplaced results', () => {
  const g = (vmid: number, type: string, node = 'n1') => ({ guest: { vmid, name: `g${vmid}`, node, type }, target: 'x:1', publicUrl: null })
  const out = detectedGuests([g(101, 'lxc'), g(101, 'lxc'), g(102, 'qemu'), { guest: null, target: 'y:2', publicUrl: null }, { ...g(103, 'lxc'), url: 'http://h:81' }])
  assert.deepEqual(out.map(x => x.vmid), [101, 103])
  assert.equal(out[1].url, 'http://h:81')
})

test('a pinned host key replays the last job for that machine only', () => {
  assert.equal(isJobStart('/api/remote/jobs', 'POST'), true)
  assert.equal(isJobStart('/api/remote/machines/ct-1/tailscale/check', 'POST'), true)
  assert.equal(isJobStart('/api/remote/exclusions', 'PUT'), false)
  const last = { path: '/api/remote/jobs', method: 'POST', body: { provider: 'tailscale', machineIds: ['a', 'b'] } }
  assert.deepEqual(rerunFor(last, 'b')?.body, { provider: 'tailscale', machineIds: ['b'] })
  assert.equal(rerunFor(last, 'c'), null)
  assert.equal(rerunFor({ path: '/api/remote/machines/a/netbird/check', method: 'POST' }, 'a')?.path, '/api/remote/machines/a/netbird/check')
  assert.equal(rerunFor({ path: '/api/remote/machines/a/netbird/check', method: 'POST' }, 'b'), null)
  assert.equal(rerunFor(null, 'a'), null)
})

test('a model download is matched by its whole tag, not its family', () => {
  const pulls = [{ model: 'llama3.2:1b', state: 'running' as const, status: 's', percent: 5, completedBytes: 1, totalBytes: 2, error: null }]
  assert.equal(pullFor(pulls, 'llama3.2:3b'), undefined)
  assert.equal(pullFor(pulls, 'LLAMA3.2:1b')?.percent, 5)
  assert.equal(pullFor([{ ...pulls[0], model: 'qwen' }], 'qwen:latest')?.model, 'qwen')
})

test('install progress counts finished steps and names the current one', () => {
  const p = installProgress({ steps: [{ id: 'a', label: 'Make the container', status: 'done' }, { id: 'b', label: 'Install the app', status: 'running' }, { id: 'c', label: 'Check it', status: 'pending' }] })
  assert.equal(p.percent, 33); assert.equal(p.current, 'Install the app')
  assert.equal(installProgress({ steps: [] }).percent, null)
})

test('a failing certificate gets an action that fits where it lives', () => {
  const e = (o: any) => ({ id: 'x', source: 'npm', names: ['a.example.org'], daysLeft: 3, verdict: 'critical', ...o }) as any
  assert.ok(inventoryActions(e({})).some(a => a.href === '/proxy?q=a.example.org'))
  assert.ok(!inventoryActions(e({ daysLeft: 80 })).some(a => a.href?.startsWith('/proxy')))
  assert.ok(inventoryActions(e({ source: 'managed' })).some(a => a.href === '#managed'))
  assert.deepEqual(inventoryActions(e({ verdict: 'ok' })), [])
  assert.ok(inventoryActions(e({})).some(a => a.kind === 'recheck'))
})

test('the email wizard says where mail will go and what a half-finished run left', () => {
  assert.equal(mailDestination('example.org', [{ priority: 20, data: 'b.mx.' }, { priority: 10, data: 'a.mx.' }]), 'Mail for example.org will go to a.mx first, then b.mx.')
  const t = mxFailureText([{ priority: 1, data: 'a.mx.' }], { priority: 5, data: 'b.mx.' }, 'the provider said no', [{ priority: 10, data: 'c.mx.' }])
  assert.match(t, /Stopped at b\.mx: the provider said no/)
  assert.match(t, /Already made and still live: a\.mx \(priority 1\)/)
  assert.match(t, /Not tried: c\.mx/)
  assert.match(t, /Nothing old was removed/)
})
