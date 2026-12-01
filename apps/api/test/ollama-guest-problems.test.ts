// "Update Ollama to 0.40.19" and "Which container runs Ollama?": the update problem never ends in instructions to do it by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { problemsOf } from '../src/lib/ollama/service'

const base = { answering: true, error: null, models: [] as any[], host: null, canRestart: true, pulls: [], version: '0.40.5', latestVersion: '0.40.19', updateAvailable: true }
const guest = { vmid: 751, name: 'hyperprox', node: 'n1', type: 'lxc' as const, cluster: null, how: 'self' as const }

test('a known container: an Update button for that guest and version, no picker, no instructions', () => {
  const [p] = problemsOf({ ...base, guest })
  assert.deepEqual([p.app?.provider, p.app?.vmid, p.app?.version, p.app?.label], ['ollama', 751, '0.40.19', 'Update Ollama to 0.40.19'])
  assert.equal(p.pick ?? null, null)
  assert.doesNotMatch(p.detail, /install script|inside that container|cannot tell/)
  assert.match(p.detail, /hyperprox/)
})

test('an unknown container: the picker, and words that say HyperProx will update it once it knows', () => {
  const [p] = problemsOf({ ...base, guest: null })
  assert.equal(p.pick?.label, 'Which container runs Ollama?')
  assert.equal(p.app ?? null, null)
  assert.doesNotMatch(p.detail, /install script|Run Ollama/)
  assert.match(p.detail, /Pick it from the list and HyperProx updates it/)
})

test('an unknown container with nothing to update still asks; a known one does not', () => {
  const idle = { ...base, updateAvailable: false, latestVersion: '0.40.5' }
  assert.equal(problemsOf({ ...idle, guest: null }).find(p => p.id === 'no-guest')?.pick?.label, 'Which container runs Ollama?')
  assert.equal(problemsOf({ ...idle, guest }).length, 0)
})

test('an Ollama that is down and whose container is unknown offers the picker with the restart it cannot do yet', () => {
  const [p] = problemsOf({ ...base, answering: false, error: 'refused', canRestart: false, guest: null })
  assert.equal(p.fix, null); assert.equal(p.pick?.label, 'Which container runs Ollama?')
})

test('a container on another cluster says so instead of offering a button that cannot work', () => {
  const [p] = problemsOf({ ...base, guest: { ...guest, cluster: 'branch' } })
  assert.equal(p.app?.cluster, 'branch')
})
