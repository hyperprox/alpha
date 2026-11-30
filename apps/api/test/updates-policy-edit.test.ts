// The Policy editor's write path and the stopped-guest update. Generic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { editPolicy, editorView, checkOp, PolicyEditError } from '../src/lib/updates/policy-edit'
import { parsePolicy, guestPolicy } from '../src/lib/updates/policy'
import { buildPlan } from '../src/lib/updates/planner'
import { readInventory } from '../src/lib/updates/inventory'
import { UpdatesRunner } from '../src/lib/updates/runner'
import { MemoryStore } from '../src/lib/updates/store'
import { FakeCluster, node, guest, policyLoad, FAST } from './updates-fake'

const FILE_TEXT = `# my notes stay
schedule: { enabled: false }
ceph:
  accepted_warnings: [POOL_NO_REDUNDANCY]   # known
nodes:
  gpu-node:
    upgrade: upgrade
    require_holds: [kernel-meta]
    require_pin: 7.0.1-1-pve
guests:
  exclude: [110, 120]
  "130": { note: keep out }
`

function tmp(text = FILE_TEXT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-pe-'))
  const file = path.join(dir, 'updates.yaml')
  fs.writeFileSync(file, text)
  return { dir, file }
}
const etag = (file: string) => editorView(file).etag

test('an edit keeps comments, writes a backup and a 0600 file, and records who and when', async () => {
  const { dir, file } = tmp()
  const r = await editPolicy({ op: { kind: 'guest', vmid: 110, include: true }, etag: etag(file), by: 'admin@example.test', file })
  const out = fs.readFileSync(file, 'utf8')
  assert.match(out, /# my notes stay/)
  assert.match(out, /# known/)
  assert.deepEqual(parsePolicy(out).exclude, [120])
  assert.equal(fs.readdirSync(dir).filter(f => f.includes('.bak-')).length, 1)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(r.view.edited?.by, 'admin@example.test')
  assert.match(r.view.edited!.summary, /guest 110/)
})

test('excluding, notes, update-while-stopped and never-start round-trip; never start wins', async () => {
  const { file } = tmp()
  await editPolicy({ op: { kind: 'guest', vmid: 140, include: false, note: 'why' }, etag: etag(file), by: 'a', file })
  await editPolicy({ op: { kind: 'guest', vmid: 140, updateWhileStopped: true }, etag: etag(file), by: 'a', file })
  let p = parsePolicy(fs.readFileSync(file, 'utf8'))
  assert.ok(p.exclude.includes(140))
  assert.equal(guestPolicy(p, 140).updateWhileStopped, true)
  assert.equal(p.guests['140'].note, 'why')
  await editPolicy({ op: { kind: 'guest', vmid: 140, neverStart: true }, etag: etag(file), by: 'a', file })
  p = parsePolicy(fs.readFileSync(file, 'utf8'))
  assert.equal(guestPolicy(p, 140).neverStart, true)
  assert.equal(guestPolicy(p, 140).updateWhileStopped, false)
  assert.equal(p.guests['140'].updateWhileStopped, undefined)
})

test('a stale etag is refused and nothing is written', async () => {
  const { file } = tmp()
  const old = etag(file)
  await editPolicy({ op: { kind: 'guest', vmid: 110, include: true }, etag: old, by: 'a', file })
  const before = fs.readFileSync(file, 'utf8')
  await assert.rejects(editPolicy({ op: { kind: 'guest', vmid: 120, include: true }, etag: old, by: 'a', file }), (e: any) => e instanceof PolicyEditError && e.code === 'stale')
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})

test('removing a hold or the pin on a protected node needs its name typed', async () => {
  const { file } = tmp()
  const cases = [{ removeHold: 'kernel-meta' }, { requirePin: null }, { upgrade: 'dist-upgrade' as const }]
  for (const c of cases) {
    const op = { kind: 'node' as const, node: 'gpu-node', ...c }
    await assert.rejects(editPolicy({ op, etag: etag(file), by: 'a', file }), (e: any) => e.code === 'typed', JSON.stringify(c))
    await assert.rejects(editPolicy({ op, etag: etag(file), typed: 'wrong', by: 'a', file }), (e: any) => e.code === 'typed')
  }
  assert.match(fs.readFileSync(file, 'utf8'), /kernel-meta/)
  await editPolicy({ op: { kind: 'node', node: 'gpu-node', removeHold: 'kernel-meta' }, etag: etag(file), typed: 'gpu-node', by: 'a', file })
  assert.equal(parsePolicy(fs.readFileSync(file, 'utf8')).nodes['gpu-node'].requireHolds, undefined)
  // Adding a hold never needs it.
  await editPolicy({ op: { kind: 'node', node: 'gpu-node', addHold: 'other-meta' }, etag: etag(file), by: 'a', file })
  assert.deepEqual(parsePolicy(fs.readFileSync(file, 'utf8')).nodes['gpu-node'].requireHolds, ['other-meta'])
})

test('an edit the parser would reject, or a bad op, is refused and the file is untouched', async () => {
  const { file } = tmp()
  const text = fs.readFileSync(file, 'utf8')
  await assert.rejects(editPolicy({ op: { kind: 'schedule', cron: 'not a cron' }, etag: etag(file), by: 'a', file }), /invalid/)
  await assert.rejects(editPolicy({ op: { kind: 'warnings', accepted: ['OSDMAP_FLAGS'] }, etag: etag(file), by: 'a', file }), /OSDMAP_FLAGS/)
  assert.equal(fs.readFileSync(file, 'utf8'), text)
  assert.throws(() => checkOp({ kind: 'guest', vmid: 'x' }), PolicyEditError)
  assert.throws(() => checkOp({ kind: 'node', node: 'default' }), PolicyEditError)
  assert.throws(() => checkOp({ kind: 'warnings', accepted: ['lower'] }), PolicyEditError)
})

test('when the audit write fails nothing is written', async () => {
  const { dir, file } = tmp()
  const text = fs.readFileSync(file, 'utf8')
  await assert.rejects(editPolicy({ op: { kind: 'guest', vmid: 110, include: true }, etag: etag(file), by: 'a', file, audit: async () => { throw new Error('audit down') } }), /audit down/)
  assert.equal(fs.readFileSync(file, 'utf8'), text)
  assert.equal(fs.readdirSync(dir).filter(f => f.includes('.bak-')).length, 0)
})

test('accepted warnings and the schedule can be changed', async () => {
  const { file } = tmp()
  await editPolicy({ op: { kind: 'warnings', accepted: ['POOL_NO_REDUNDANCY', 'PG_NOT_SCRUBBED'] }, etag: etag(file), by: 'a', file })
  await editPolicy({ op: { kind: 'schedule', enabled: true, cron: '0 8 * * 3', windowHours: 6 }, etag: etag(file), by: 'a', file })
  const p = parsePolicy(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(p.acceptedWarnings, ['POOL_NO_REDUNDANCY', 'PG_NOT_SCRUBBED'])
  assert.equal(p.schedule.enabled, true); assert.equal(p.schedule.windowHours, 6)
})

// --- stopped guests -------------------------------------------------------------------

const STOP_POLICY = `
guests:
  "201": { update_while_stopped: true }
  "202": { update_while_stopped: true, never_start: true }
`
function stopCluster() {
  return new FakeCluster({
    nodes: [node('node-a')],
    guests: [
      guest(201, 'node-a', { running: false, pending: [{ name: 'curl', from: '1', to: '2' }] }),
      guest(202, 'node-a', { running: false }),
      guest(203, 'node-a', { running: false }),
      guest(204, 'node-a', { running: false, type: 'qemu', config: { agent: '1', ostype: 'win11' } }),
    ],
  })
}

test('inventory: opted-in stopped guest is offered; never-start, plain stopped and stopped Windows are not', async () => {
  const fake = stopCluster()
  const { inventory } = await readInventory(fake, parsePolicy(STOP_POLICY))
  const by = (v: number) => inventory.guests.find(g => g.vmid === v)!
  assert.equal(by(201).stoppedUpdate, true)
  assert.equal(by(202).stoppedUpdate, undefined); assert.equal(by(202).neverStart, true)
  assert.equal(by(203).stoppedUpdate, undefined); assert.equal(by(203).unmanagedReason, 'not-running')
  assert.equal(by(204).unmanagedReason, 'windows')
  const plan = buildPlan(inventory, parsePolicy(STOP_POLICY), {})
  assert.deepEqual(plan.steps.filter(s => /^\d+$/.test(s.target)).map(s => `${s.target}:${s.action}`), ['201:snapshot', '201:apt'])
})

test('a run starts the stopped guest, upgrades it, shuts it down again; never-start is not started', async () => {
  const fake = stopCluster()
  const store = new MemoryStore()
  const runner = new UpdatesRunner({ store, exec: fake, loadPolicy: policyLoad(STOP_POLICY), emit: () => {}, timing: FAST, hostname: 'not-a-guest' })
  const job = await runner.start('run', 'schedule')
  await runner.idle(); await runner.idle()
  const steps = await store.getSteps(job.id)
  assert.equal((await store.getJob(job.id))!.status, 'done')
  assert.equal(steps.find(s => s.target === '201' && s.action === 'apt')!.status, 'ok')
  const cmds = fake.calls.map(c => c.cmd)
  assert.ok(cmds.some(c => c === 'pct start 201'))
  assert.ok(cmds.some(c => /^pct shutdown 201/.test(c)))
  assert.ok(cmds.indexOf('pct start 201') < cmds.findIndex(c => /^pct shutdown 201/.test(c)))
  assert.equal(fake.guests.find(g => g.vmid === 201)!.running, false)
  assert.ok(!cmds.some(c => /(start|shutdown) (202|203|204)\b/.test(c)))
})
