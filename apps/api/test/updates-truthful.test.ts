// Truthful updates: kept-back packages, held-by-policy packages, a titan7-style policy, and the report/Discord lines.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UpdatesInventory, UpdatesNode } from '../src/lib/updates/types'
import { buildPlan } from '../src/lib/updates/planner'
import { parsePolicy, nodePolicyView } from '../src/lib/updates/policy'
import { nodeUpgradeCommand, nodeSimulateCommand, parseAptSimulation, parseKeptBack, GUEST_UPGRADE_SCRIPT, GUEST_PENDING_SCRIPT } from '../src/lib/updates/commands'
import { splitHeld, leftLine, parseLeft, leftSentence, isBehind } from '../src/lib/updates/behind'

const POLICY = parsePolicy(`
nodes:
  default: { upgrade: dist-upgrade, reboot: auto }
  gpu-node: { upgrade: upgrade, reboot: manual, require_holds: [proxmox-default-kernel, proxmox-kernel-7.0, proxmox-headers-7.0], require_pin: 7.0.14-14-pve }
guests:
  default: { reboot: if-required }
`)
const node = (name: string, over: Partial<UpdatesNode> = {}): UpdatesNode => ({
  node: name, online: true, pending: [], cephPending: false, kernelPending: false, rebootRequired: false, rebootPending: false,
  policy: nodePolicyView(POLICY, name), holdsOk: null, pinOk: null, isSelf: false, ...over,
})
const inv = (nodes: UpdatesNode[]): UpdatesInventory => ({ refreshedAt: '2026-12-01T00:00:00Z', nodes, guests: [] })

const KEPT = `Reading package lists...
Calculating upgrade...
The following packages have been kept back:
  libfoo2 proxmox-headers-7.0
  proxmox-kernel-7.0
0 upgraded, 0 newly installed, 0 to remove and 3 not upgraded.
HP_SIM_END 0`

test('kept-back simulation: apt names the kept-back packages, wrapped lines included', () => {
  assert.deepEqual(parseKeptBack(KEPT), ['libfoo2', 'proxmox-headers-7.0', 'proxmox-kernel-7.0'])
  assert.deepEqual(parseAptSimulation(KEPT).keptBack, ['libfoo2', 'proxmox-headers-7.0', 'proxmox-kernel-7.0'])
  assert.deepEqual(parseKeptBack('0 upgraded\nHP_SIM_END 0'), [])
})

test('upgrade verb is --with-new-pkgs everywhere, and never dist-upgrade or removal', () => {
  for (const c of [nodeUpgradeCommand('upgrade'), nodeSimulateCommand('upgrade'), GUEST_UPGRADE_SCRIPT, GUEST_PENDING_SCRIPT]) {
    assert.match(c, /upgrade --with-new-pkgs/)
    assert.doesNotMatch(c, /dist-upgrade|full-upgrade|--allow-remove|--purge/)
  }
  assert.match(nodeUpgradeCommand('dist-upgrade'), /dist-upgrade$/)
})

test('held packages are policy, not behind', () => {
  const s = splitHeld(['proxmox-kernel-7.0', 'libfoo2', 'proxmox-headers-7.0-extra-x', 'pve-firmware'],
    { held: ['pve-firmware'], requireHolds: ['proxmox-kernel-7.0'], guarded: true })
  assert.ok(s.heldByPolicy.includes('proxmox-kernel-7.0') && s.heldByPolicy.includes('pve-firmware'))
  assert.deepEqual(s.behind, ['libfoo2'])
})

test('left-behind marker round-trips and says behind vs held', () => {
  const line = leftLine({ heldByPolicy: ['proxmox-kernel-7.0'], keptBack: ['libfoo2'], pending: [] })
  const l = parseLeft('gpu-node', `apt ok\n${line}`)!
  assert.equal(isBehind(l), true)
  assert.match(leftSentence(l), /kept back.*libfoo2.*held by policy \(not behind\): proxmox-kernel-7.0/)
  const onlyHeld = parseLeft('gpu-node', leftLine({ heldByPolicy: ['proxmox-kernel-7.0'], keptBack: [], pending: [] }))!
  assert.equal(isBehind(onlyHeld), false)
  assert.equal(parseLeft('x', 'left behind: nothing'), null)
})

test('titan7-style node with only held packages is named in the plan, not dropped', () => {
  const p = buildPlan(inv([
    node('gpu-node', { pending: [{ name: 'proxmox-kernel-7.0', from: '1', to: '2' }], heldPending: ['proxmox-kernel-7.0'], held: ['proxmox-kernel-7.0'], pinned: '7.0.14-14-pve' }),
    node('node-b', { pending: [{ name: 'curl', from: '1', to: '2' }] }),
  ]), POLICY)
  assert.ok(!p.steps.some(s => s.target === 'gpu-node'))
  assert.ok(p.steps.some(s => s.target === 'node-b' && s.action === 'node-upgrade'))
  assert.ok(p.warnings.some(w => /^gpu-node: not in this plan/.test(w) && /held by policy, not behind: proxmox-kernel-7.0/.test(w)), p.warnings.join('|'))
})

test('titan7-style node with a real pending package is planned with upgrade and the held one is not counted', () => {
  const p = buildPlan(inv([
    node('gpu-node', { pending: [{ name: 'curl', from: '1', to: '2' }, { name: 'proxmox-kernel-7.0', from: '1', to: '2' }], heldPending: ['proxmox-kernel-7.0'], held: ['proxmox-kernel-7.0'] }),
  ]), POLICY)
  const up = p.steps.find(s => s.target === 'gpu-node' && s.action === 'node-upgrade')!
  assert.match(up.detail, /upgrade \(1 package\)/)
  assert.doesNotMatch(up.detail, /dist-upgrade/)
})

test('a node that is up to date or unreadable is still named', () => {
  const p = buildPlan(inv([node('node-a'), node('node-b', { factsUnknown: true })]), POLICY)
  assert.ok(p.warnings.some(w => /^node-a: not in this plan — up to date/.test(w)))
  assert.ok(p.warnings.some(w => /^node-b: not in this plan — its package holds and kernel pin could not be read/.test(w)))
})

// --- runner: the report and the one Discord message tell the truth ---------------------------------------------
import { UpdatesRunner } from '../src/lib/updates/runner'
import { MemoryStore } from '../src/lib/updates/store'
import { FakeCluster, node as fnode, pkg, policyLoad, FAST } from './updates-fake'

const GPU = `
nodes:
  default: { upgrade: dist-upgrade, reboot: auto }
  gpu-node: { upgrade: upgrade, reboot: manual, require_holds: [proxmox-default-kernel], require_pin: 7.0.1-1-pve }
guests:
  default: { reboot: if-required }
`

test('a run that leaves a package kept back says so in the report and in one Discord message, never a plain ok', async () => {
  const fake = new FakeCluster({ nodes: [fnode('gpu-node', { holds: ['proxmox-default-kernel'], pinned: '7.0.1-1-pve', kernel: '7.0.1-1-pve', pending: [pkg('curl', '8.1-2', '8.1-1')] }), fnode('node-b')] })
  let upgraded = false
  fake.inject = (w, c) => {
    if (w === 'gpu-node' && /apt-get -y -q .* upgrade --with-new-pkgs$/.test(c)) upgraded = true
    // After the upgrade apt still keeps libfoo2 back and the held metapackage is listed.
    if (w === 'gpu-node' && upgraded && /apt-get -s .*upgrade --with-new-pkgs 2>&1; echo "HP_SIM_END/.test(c)) {
      return { code: 0, output: 'The following packages have been kept back:\n  libfoo2 proxmox-default-kernel\nHP_SIM_END 0', timedOut: false }
    }
    return undefined
  }
  const published: any[] = []
  const store = new MemoryStore()
  const runner = new UpdatesRunner({ store, exec: fake, loadPolicy: policyLoad(GPU), timing: FAST, hostname: 'not-a-guest', publish: async e => { published.push(e) } })
  const job = await runner.start('run', 'schedule'); await runner.idle(); await runner.idle()
  const j = (await store.getJob(job.id))!
  assert.equal(j.status, 'done', j.pauseReason ?? '')
  const left = j.report!.leftBehind!.find(l => l.target === 'gpu-node')!
  assert.deepEqual(left.keptBack, ['libfoo2'])
  assert.deepEqual(left.heldByPolicy, ['proxmox-default-kernel'])
  assert.match(j.report!.summary, /Still behind after the run: gpu-node: kept back.*libfoo2/)
  assert.equal(fake.ran(/dist-upgrade|full-upgrade/, 'gpu-node'), false)
  assert.equal(published.length, 1, 'one message per job')
  const text = published[0].lines.join('\n')
  assert.match(text, /Updated: .*gpu-node/)
  assert.match(text, /Still behind: gpu-node: kept back.*libfoo2/)
})

test('a node with nothing left is reported as left behind: nothing, and held-only is "not behind"', async () => {
  const fake = new FakeCluster({ nodes: [fnode('gpu-node', { holds: ['proxmox-default-kernel'], pinned: '7.0.1-1-pve', kernel: '7.0.1-1-pve', pending: [pkg('curl', '8.1-2', '8.1-1')] })] })
  const store = new MemoryStore()
  const runner = new UpdatesRunner({ store, exec: fake, loadPolicy: policyLoad(GPU), timing: FAST, hostname: 'not-a-guest' })
  const job = await runner.start('run', 'schedule'); await runner.idle(); await runner.idle()
  const j = (await store.getJob(job.id))!
  assert.equal(j.status, 'done', j.pauseReason ?? '')
  assert.equal(j.report!.leftBehind, undefined)
  assert.doesNotMatch(j.report!.summary, /Still behind/)
})

// --- check page and Discord noise ----------------------------------------------------------------------------
import { targetsOf, buildMessage } from '../src/lib/updates/check'

test('held by policy is not behind on the page; kept back for another reason is', () => {
  const t = targetsOf({ refreshedAt: 'x', guests: [], nodes: [
    node('gpu-node', { pending: [{ name: 'proxmox-kernel-7.0', from: '1', to: '2' }], heldPending: ['proxmox-kernel-7.0'], held: ['proxmox-kernel-7.0'] }),
    node('node-b', { pending: [], keptBack: ['libfoo2'] }),
  ] })
  assert.equal(t.find(x => x.name === 'gpu-node'), undefined)
  assert.equal(t.find(x => x.name === 'node-b')!.held, 1)
})

test('a run that pauses twice for the same reason sends one paused message', async () => {
  const fake = new FakeCluster({ nodes: [fnode('node-a', { pending: [pkg('curl', '8.1-2', '8.1-1')] })] })
  fake.inject = (w, c) => (/apt-get -y -q .* (dist-)?upgrade( --with-new-pkgs)?$/.test(c) ? { code: 100, output: 'dpkg error', timedOut: false } : undefined)
  const published: any[] = []
  const store = new MemoryStore()
  const runner = new UpdatesRunner({ store, exec: fake, loadPolicy: policyLoad('nodes:\n  default: { upgrade: dist-upgrade, reboot: auto }\nguests:\n  default: { reboot: if-required }\n'), timing: FAST, hostname: 'not-a-guest', publish: async e => { published.push(e) } })
  const job = await runner.start('run', 'manual'); await runner.idle(); await runner.idle()
  const paused = () => published.filter(p => p.type === 'updates.job.paused').length
  const first = paused()
  await runner.resume(job.id).catch(() => undefined); await runner.idle(); await runner.idle()
  assert.ok(paused() <= Math.max(first, 1), 'same pause, same job: not announced again')
})
