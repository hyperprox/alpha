import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { DEFAULT_SOURCES, normalizeSources, validateSourcesChange } from '../src/lib/templates/model'
import { PLUGIN_FIT, POPULAR, fitFor, packageOf, parseReading, popularWithoutPlugin, problemsOf, restartScript, READ_SCRIPT } from '../src/lib/turnkey/model'
import * as tk from '../src/lib/turnkey/service'
import { buildTemplatesRoutes } from '../src/routes/templates'
import { MemoryWizardStore, setWizardStore } from '../src/lib/catalogue-store'
import { requiredRole, needsConfirm } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'
import { describeAction } from '../src/lib/confirm-text'
import { setAuditSink } from '../src/lib/audit'

test('sources: defaults, normalising, and community can never be on', () => {
  assert.deepEqual(DEFAULT_SOURCES, { proxmox: true, turnkey: true, own: true, community: false })
  assert.deepEqual(normalizeSources(undefined), DEFAULT_SOURCES)
  assert.deepEqual(normalizeSources({ turnkey: false, community: true, proxmox: 'yes' }), { proxmox: true, turnkey: false, own: true, community: false })
  assert.deepEqual(validateSourcesChange({ turnkey: false }).value, { turnkey: false })
  assert.match(validateSourcesChange({ community: true }).errors.join(' '), /not available/)
  assert.match(validateSourcesChange({ proxmox: 'no' }).errors.join(' '), /on or off/)
  assert.match(validateSourcesChange({ evil: true, own: true }).errors.join(' '), /Unknown source/)
  assert.ok(validateSourcesChange({}).errors.length)
})

test('turnkey map: exact matches only, everything else gets the generic panel', () => {
  assert.equal(packageOf('debian-12-turnkey-wordpress_18.0-1_amd64.tar.gz'), 'wordpress')
  assert.equal(fitFor('debian-12-turnkey-nextcloud_18.0-1_amd64.tar.gz').href, '/plugins/nextcloud')
  assert.equal(fitFor('turnkey-wordpress').href, '/sites')
  assert.equal(fitFor('debian-12-turnkey-gitlab_18.0-1_amd64.tar.gz').generic, true)
  assert.equal(fitFor('debian-12-turnkey-owncloud_18.0-1_amd64.tar.gz').generic, true)
  assert.equal(PLUGIN_FIT.jellyfin.status, 'now')
  const top = popularWithoutPlugin(10)
  assert.equal(top.length, 10)
  assert.ok(top.every(p => !PLUGIN_FIT[p]) && top.every(p => POPULAR.includes(p)))
})

const OUT = ['##VERSION turnkey-wordpress-18.0-bookworm-amd64', '##IP 192.0.2.50', '##SVC apache2 active', '##SVC mysql failed', '##SVC webmin active', '##SVC cron inactive',
  '##FAILED mysql.service', '##PORT 80', '##PORT 443', '##PORT 12321', '##PORT 12320', '##TKLBAM TKLBAM (Backup Agent): not yet linked to the Hub', '##SECURITY 3', '##END'].join('\n')

test('reading: parses the tagged lines and builds links', () => {
  const r = parseReading(OUT)
  assert.equal(r.version, 'turnkey-wordpress-18.0-bookworm-amd64')
  assert.equal(r.services.length, 4)
  assert.deepEqual(r.failed, ['mysql'])
  assert.deepEqual(r.links.map(l => l.label), ['The app', 'Webmin', 'Web shell'])
  assert.equal(r.links[0].url, 'https://192.0.2.50')
  assert.equal(r.tklbam.state, 'not-set-up')
  assert.equal(r.securityPending, 3)
  assert.equal(r.complete, true)
})

test('reading: junk lines and bad values are ignored', () => {
  const r = parseReading('##IP not-an-ip\n##SVC ../x active\n##PORT 99999\n##SECURITY -4\nnoise')
  assert.equal(r.ip, ''); assert.equal(r.services.length, 0); assert.equal(r.links.length, 0); assert.equal(r.securityPending, 0); assert.equal(r.complete, false)
})

test('problems: every one has a fix; an idle cron is not a problem', () => {
  const p = problemsOf(parseReading(OUT))
  assert.deepEqual(p.map(x => x.id), ['svc:mysql', 'security', 'tklbam'])
  assert.deepEqual(p[0].fix, { kind: 'restart', unit: 'mysql' })
  assert.deepEqual(p[1].fix, { kind: 'security-updates' })
  assert.equal((p[2].fix as any).kind, 'link')
  assert.deepEqual(problemsOf(parseReading('##SVC cron inactive\n##END')), [])
})

test('scripts: read changes nothing, restart takes only a service name', () => {
  assert.ok(!/\b(rm|install|restart|upgrade -y|dist-upgrade)\b/.test(READ_SCRIPT.replace('apt-get -s upgrade', '')))
  assert.equal(restartScript('mysql'), 'systemctl restart mysql.service && systemctl is-active mysql.service')
  assert.throws(() => restartScript('x; rm -rf /'))
})

const guests = [
  { vmid: 150, type: 'lxc' as const, node: 'n1', name: 'wp', running: true, template: false, tags: ['turnkey'] },
  { vmid: 151, type: 'lxc' as const, node: 'n1', name: 'plain', running: true, template: false, tags: [] },
  { vmid: 152, type: 'lxc' as const, node: 'n1', name: 'off', running: false, template: false, tags: ['turnkey'] },
]
const fake = (calls: string[], out = OUT, code = 0): tk.TkExec => ({
  listGuests: async () => guests,
  guestExec: async (_g, script) => { calls.push(script); return { code, output: script === READ_SCRIPT ? out : 'active', timedOut: false } },
})

test('service: only tagged containers are appliances; a restart needs a listed unit', async () => {
  const calls: string[] = []
  const x = fake(calls)
  assert.deepEqual((await tk.appliances(x)).map(a => a.vmid), [150, 152])
  await assert.rejects(tk.reading(x, 151), /not tagged/)
  assert.equal((await tk.reading(x, 152)).reading, null)
  assert.match(await tk.restartService(x, 150, 'mysql'), /restarted/)
  await assert.rejects(tk.restartService(x, 150, 'sshd-evil'), /not a service this appliance reported/)
  await assert.rejects(tk.reading(fake([], '##VERSION x'), 150), /did not answer completely/)
  await assert.rejects(tk.restartService(fake([], OUT, 1), 150, 'mysql'), /did not come back/)
})

test('roles, confirmation and tokens for the new routes', () => {
  for (const p of ['/api/templates/sources', '/api/templates/turnkey/150/restart', '/api/templates/turnkey/150/security-updates']) {
    assert.equal(requiredRole('POST', p), 'admin'); assert.equal(needsConfirm('POST', p), true); assert.equal(tokenForbidden('POST', p), true)
    assert.ok(describeAction('POST', p, p, {}, { unit: 'mysql', turnkey: false }).length > 20)
  }
  for (const p of ['/api/templates/sources', '/api/templates/vztmpl', '/api/templates/turnkey/150']) { assert.equal(requiredRole('GET', p), 'admin'); assert.equal(tokenForbidden('GET', p), false) }
})

test('routes: sources are saved, merged and audited; community is refused; an API token cannot change them', async () => {
  setWizardStore(new MemoryWizardStore())
  const audits: string[] = []
  setAuditSink({ async write(r: any) { audits.push(r.action) } } as any)
  const deps: any = () => ({ audit: async (a: string) => { audits.push(a) } })
  const app = Fastify()
  await app.register(buildTemplatesRoutes({ deps, whoami: () => 'admin', tk: () => fake([]) }), { prefix: '/api/templates' })
  const get = async () => (await app.inject('/api/templates/sources')).json().data.sources
  assert.deepEqual(await get(), DEFAULT_SOURCES)
  const r = await app.inject({ method: 'POST', url: '/api/templates/sources', payload: { turnkey: false } })
  assert.equal(r.statusCode, 200)
  assert.deepEqual(await get(), { proxmox: true, turnkey: false, own: true, community: false })
  assert.equal((await app.inject({ method: 'POST', url: '/api/templates/sources', payload: { community: true } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/templates/turnkey/abc/restart', payload: { unit: 'mysql' } })).statusCode, 400)
  const list = (await app.inject('/api/templates/turnkey')).json().data.appliances
  assert.equal(list.length, 2)
  assert.deepEqual(audits, ['templates.sources'])
  setAuditSink(null)
  await app.close()
})
