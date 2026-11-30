// The running check shows each machine as it goes, and a slow one can be skipped without stopping the check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UpdatesChecker, MemoryCheckState, type CheckClusterHandle } from '../src/lib/updates/check'
import { parsePolicy, type PolicyLoad } from '../src/lib/updates/policy'
import { FakeCluster, node as homeNode, pkg as homePkg } from './updates-fake'

const HOME = { id: 'home', name: 'Home cluster', kind: 'home' as const }
const YAML = 'nodes:\n  node-a: { upgrade: upgrade }\n  node-b: { upgrade: upgrade }\ncheck:\n  cron: "30 6 * * *"\n'

function setup(hangOn?: string) {
  const file: PolicyLoad = { loaded: true, path: '/t', policy: parsePolicy(YAML) }
  const home = new FakeCluster({ nodes: [homeNode('node-a', { pending: [homePkg('curl', '8.1-2', '8.1-1')] }), homeNode('node-b', { pending: [] })], guests: [] })
  home.ceph = null
  let release: () => void = () => {}
  const orig = home.nodeAptRefresh.bind(home)
  if (hangOn) home.nodeAptRefresh = async (n: string) => { if (n === hangOn) await new Promise<void>(r => { release = r }); else await orig(n) }
  const handles = (): CheckClusterHandle[] => [{ ref: HOME, exec: home, loadPolicy: () => file, remote: false }]
  const state = new MemoryCheckState()
  const checker = new UpdatesChecker({
    clusters: handles, loadPolicy: () => file, activeJob: async () => null, isUnlocked: () => true, state,
    gapMs: 0, clusterGapMs: 0, sleep: async () => {},
  })
  return { checker, state, release: () => release() }
}
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(f(), 'condition not reached') }

test('no progress when no check runs', () => {
  const { checker } = setup()
  assert.equal(checker.status().progress, null)
})

test('a finished check lists every machine and clears its progress', async () => {
  const { checker, state } = setup()
  await checker.run('manual')
  assert.equal(checker.status().progress, null)
  assert.equal(state.state.clusters.home.available, 1)
})

test('a slow machine shows as refreshing, can be skipped, and the check finishes without it', async () => {
  const { checker, state } = setup('node-a')
  const done = checker.run('manual')
  await until(() => checker.status().progress?.items.some(i => i.key === 'node:node-a' && i.state === 'refreshing') === true)
  const p = checker.status().progress!
  assert.equal(p.phase, 'refreshing')
  assert.match(p.note, /Read-only/)
  assert.deepEqual(p.items.map(i => i.key).sort(), ['node:node-a', 'node:node-b'])
  assert.equal(checker.skip('node:node-b'), false, 'a machine not being read cannot be skipped')
  assert.equal(checker.skip('node:node-a'), true)
  const st = await done
  await checker.idle(); assert.equal(checker.status().running, false); assert.ok(st)
  const r = state.state.clusters.home
  assert.ok(r.unread.some(u => /node-a/.test(u)), 'the skipped machine is listed as not read')
  assert.equal(r.result, 'partial')
})
