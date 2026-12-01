// An app of its own inside HyperProx's container (Ollama, the optional local AI) is updated by a run like any guest's app,
// with a snapshot first. Every other app there, and the container's packages, keep their rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePolicy } from '../src/lib/updates/policy'
import { buildPlan } from '../src/lib/updates/planner'
import { buildTargets, buildSelectedPlan, targetId } from '../src/lib/updates/targets'
import type { UpdatesGuest, UpdatesInventory } from '../src/lib/updates/types'

const app = (provider: string, key: string, vmid = 150) => ({
  provider, name: provider === 'ollama' ? 'Ollama' : 'Demo', key, installed: '0.40.5', latest: '0.40.19', location: '/opt/x', runAs: 'root',
  service: null, running: true, how: '', mode: 'auto' as const, isSecurity: false, notes: [], issues: [], rollback: '', approvalId: `app:${vmid}:${provider}:${key}@0.40.19`,
})
const self = (over: Partial<UpdatesGuest> = {}): UpdatesGuest => ({
  vmid: 150, type: 'lxc', name: 'hyperprox', node: 'node-a', running: true, managed: true, pending: [], rebootRequired: false, haManaged: false,
  snapshotCapable: true, docker: 'none', apps: [app('ollama', 'aaaaaaaaaaaa'), app('demoapp', 'bbbbbbbbbbbb')], ...over,
} as UpdatesGuest)
const inv = (g: UpdatesGuest): UpdatesInventory => ({ refreshedAt: '', nodes: [], guests: [g] })
const policy = parsePolicy('apps:\n  ollama: auto\n  demoapp: auto\n')
const steps = (p: { steps: Array<{ target: string; action: string }> }) => p.steps.map(s => `${s.target}:${s.action}`)

test('a run plans Ollama in HyperProx\'s own container, with a snapshot, and leaves other apps there alone', () => {
  const p = buildPlan(inv(self()), policy, { selfVmid: 150 })
  assert.deepEqual(steps(p), ['150:snapshot', '150:app'])
  assert.match(p.steps[1].detail!, /Ollama 0\.40\.5 → 0\.40\.19/)
  assert.ok(p.warnings.some(w => /apps inside it are not updated/.test(w)), 'the other app is still named as not updated')
})

test('when the container\'s own packages are upgraded too, the app waits for another run', () => {
  const g = self({ pending: [{ name: 'curl', from: '1', to: '2' }] as any })
  const p = buildPlan(inv(g), policy, { selfVmid: 150 })
  assert.ok(!steps(p).includes('150:app'))
  assert.ok(steps(p).includes('150:self'))
  assert.ok(p.warnings.some(w => /app update waits for the next run/.test(w)))
})

test('the Ollama row is selectable in HyperProx\'s container; another app\'s row is blocked', () => {
  const rows = buildTargets(inv(self()), policy, { selfVmid: 150 })
  const oll = rows.find(r => r.id === targetId.app(150, 'aaaaaaaaaaaa'))!
  const demo = rows.find(r => r.id === targetId.app(150, 'bbbbbbbbbbbb'))!
  assert.equal(oll.selectable, true, oll.blocked)
  assert.match(demo.blocked ?? '', /not updated by a run/)
})

test('choosing Ollama in HyperProx\'s container plans a snapshot and the app; choosing the other app is refused', () => {
  const ok = buildSelectedPlan(inv(self()), policy, { selfVmid: 150, selection: [targetId.app(150, 'aaaaaaaaaaaa')] })
  assert.deepEqual(steps(ok), ['150:snapshot', '150:app'])
  assert.equal(ok.refused?.length ?? 0, 0)
  const no = buildSelectedPlan(inv(self()), policy, { selfVmid: 150, selection: [targetId.app(150, 'bbbbbbbbbbbb')] })
  assert.deepEqual(steps(no), [])
  assert.match(no.refused![0].reason, /not updated by a run/)
})
