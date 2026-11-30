import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BIG_ADDITION, EMPTY_STATE, diff, entriesOf, rankShortlist, runSync, startSchedule, DAY_MS, type SyncDeps, type SyncState } from '../src/lib/templates/catalogue-sync'

const tk = (pkg: string, version: string, extra: object = {}) => ({ template: `debian-12-turnkey-${pkg}_${version}_amd64.tar.gz`, package: `turnkey-${pkg}`, os: 'debian-12', version, section: 'turnkeylinux', type: 'lxc', architecture: 'amd64', headline: `TurnKey ${pkg}`, ...extra })
const base = (v: string) => ({ template: `debian-13-standard_${v}_amd64.tar.zst`, package: 'debian-13-standard', os: 'debian-13', version: v, section: 'system', type: 'lxc', architecture: 'amd64', headline: 'Debian 13' })
const T0 = '2026-12-01T04:00:00.000Z'

test('diff: the first run is a baseline; later runs find new, updated and removed', () => {
  const a = entriesOf([tk('wordpress', '18.0-1'), tk('gitlab', '18.0-1'), base('13.1-2')], 'proxmox', T0)
  assert.equal(Object.keys(a).length, 3)
  assert.equal(diff(null, a, T0, ['proxmox']).baseline, true)
  const b = entriesOf([tk('wordpress', '18.1-1'), tk('odoo', '18.0-1'), base('13.1-2')], 'proxmox', '2026-12-02T04:00:00.000Z')
  const d = diff(a, b, '2026-12-02T04:00:00.000Z', ['proxmox'])
  assert.deepEqual(d.added.map(s => s.package), ['turnkey-odoo'])
  assert.deepEqual(d.updated.map(u => u.to.version), ['18.1-1'])
  assert.deepEqual(d.removed.map(s => s.package), ['turnkey-gitlab'])
  assert.ok(d.next['proxmox:turnkey-gitlab:amd64'].removedAt, 'a withdrawn appliance is kept, marked')
  // coming back is announced once; staying removed is not announced again
  assert.equal(diff(d.next, a, 'x', ['proxmox']).added.some(s => s.package === 'turnkey-gitlab'), true)
  assert.equal(diff(d.next, b, 'x', ['proxmox']).removed.length, 0)
  // a source that was not read is not a withdrawal
  assert.equal(diff(a, {}, 'x', []).removed.length, 0)
})

test('shortlist: most requested, then favourites, only without a plug-in', () => {
  const s = entriesOf([tk('nextcloud', '1'), tk('gitlab', '1'), tk('odoo', '1'), tk('zzz-new', '1'), tk('mediawiki', '1')], 'proxmox', T0)
  assert.deepEqual(rankShortlist(s, new Map()), ['gitlab', 'mediawiki', 'odoo', 'zzz-new'])
  assert.deepEqual(rankShortlist(s, new Map([['zzz-new', 5]])).slice(0, 2), ['zzz-new', 'gitlab'])
})

function deps(list: object[][], over: Partial<SyncDeps> = {}) {
  const log = { saved: [] as SyncState[], sent: [] as any[], state: { ...EMPTY_STATE } as SyncState, calls: 0, list: [...list] }
  const d: SyncDeps = {
    load: async () => log.state, save: async s => { log.state = s; log.saved.push(s) }, refresh: async () => undefined,
    sources: () => [{ id: 'proxmox', read: async () => log.list[Math.min(log.calls++, log.list.length - 1)] as any }],
    votes: async () => new Map(), publish: async e => { log.sent.push(e) }, now: () => new Date(T0), ...over,
  }
  return { d, log }
}

test('run: baseline, then a big addition notifies, writes a note and ranks', async () => {
  const { d, log } = deps([[tk('wordpress', '1')], [tk('wordpress', '1'), tk('a', '1'), tk('b', '1'), tk('c', '1')]])
  assert.equal((await runSync(d)).ok, true); assert.equal(log.sent.length, 0)
  const r = await runSync(d)
  assert.equal(r.notes.length, BIG_ADDITION)
  assert.equal(log.sent[0].type, 'catalogue.new')
  assert.ok(log.state.notes[0].text.startsWith('New:'))
  assert.deepEqual(log.state.shortlist.sort(), ['a', 'b', 'c'])
})

test('run: errors alert, a refresh failure still reads the list and warns, recovery resolves the alert', async () => {
  const bad = deps([[]], {})
  const r = await runSync(bad.d)
  assert.equal(r.ok, false); assert.equal(bad.log.sent[0].severity, 'warning'); assert.ok(bad.log.state.lastError)
  const warn = deps([[tk('x', '1')]], { refresh: async () => { throw new Error('ssh down') } })
  assert.equal((await runSync(warn.d)).ok, true)
  assert.match(warn.log.state.lastError ?? '', /pveam update did not run/); assert.equal(warn.log.sent[0].severity, 'warning')
  bad.log.list = [[tk('x', '1')]]; bad.log.calls = 0
  assert.equal((await runSync(bad.d)).ok, true)
  assert.equal(bad.log.sent.at(-1).resolved, true)
})

test('schedule: runs only when a day has passed', async () => {
  let t = Date.parse(T0), runs = 0
  const { d, log } = deps([[tk('x', '1')]], { now: () => new Date(t), refresh: async () => { runs++ } })
  const s = startSchedule(d, { checkMs: 1e9, firstMs: 1e9 })
  await s.tick(); await s.tick(); assert.equal(runs, 1)
  t += DAY_MS - 1; await s.tick(); assert.equal(runs, 1)
  t += 2; await s.tick(); assert.equal(runs, 2)
  s.stop(); assert.ok(log.state.lastOk)
})
