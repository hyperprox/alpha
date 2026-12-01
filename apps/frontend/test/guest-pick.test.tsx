// The picker's pure parts, the queued "Starting as soon as the daily check finishes" state, the Roll back words, and the
// Ollama problem card drawing the picker instead of telling the person to run a script.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/guest-pick.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import { choiceLabel, choiceValue, howWords, orderedChoices, parseChoice, type GuestChoice } from '../lib/guest-pick'
import { isQueued, queuedWords, rollbackBody, rollbackLabel, startRefusal, QUEUE_POLL_MS } from '../lib/app-update'
import { ProblemList } from '../components/plugins/ollama/OllamaPage'
import type { Problem } from '../components/plugins/ollama/logic'

const c = (vmid: number, over: Partial<GuestChoice> = {}): GuestChoice => ({ vmid, name: `g${vmid}`, node: 'n1', type: 'lxc', running: true, cluster: null, ...over })

test('choices: labelled with kind and node, remote ones say so, running first, values round-trip', () => {
  assert.equal(choiceLabel(c(700)), '700 g700 (container, n1)')
  assert.equal(choiceLabel(c(5, { type: 'qemu', running: false })), '5 g5 (VM, n1, stopped)')
  assert.equal(choiceLabel(c(500, { cluster: 'branch' }), id => id.toUpperCase()), '500 g500 (container, BRANCH, n1)')
  assert.deepEqual(orderedChoices([c(9, { running: false }), c(500, { cluster: 'b' }), c(3), c(1)]).map(x => x.vmid), [1, 3, 9, 500])
  for (const x of [c(700), c(500, { cluster: 'branch' })]) assert.deepEqual(parseChoice(choiceValue(x)), { vmid: x.vmid, cluster: x.cluster })
  assert.equal(parseChoice('700; rm'), null); assert.equal(parseChoice(''), null)
  assert.equal(howWords('self'), 'it runs beside HyperProx')
})

test('a check that is still reading is "queued", asked again every few seconds, never an error', () => {
  assert.equal(isQueued({ status: 409, code: 'check_busy' }), true)
  assert.equal(isQueued({ status: 409, code: 'job_active' }), false)
  assert.match(queuedWords, /^Starting as soon as the daily check finishes/)
  assert.ok(QUEUE_POLL_MS <= 10_000)
})

test('Roll back: the button names the version; the request names one app; a failure is in plain words', () => {
  assert.equal(rollbackLabel('qBittorrent', '5.2.0'), 'Roll back qBittorrent to 5.2.0')
  assert.equal(rollbackLabel('qBittorrent', null), 'Roll back qBittorrent')
  assert.deepEqual(rollbackBody(700, 'arrstack', 'abc123abc123'), { vmid: 700, provider: 'arrstack', key: 'abc123abc123' })
  assert.match(startRefusal({ status: 409, code: 'rollback_failed', error: 'the old image is no longer on this guest, so it cannot be put back' }), /old image is no longer/)
})

test('the Ollama problem card: an unknown container draws the picker, never the "run the script" text', () => {
  const p: Problem = { id: 'update', severity: 'warn', title: 'Ollama 0.40.19 is available', detail: 'Pick it from the list and HyperProx updates it from here.', fix: null, help: null, app: null, pick: { label: 'Which container runs Ollama?' } }
  const html = renderToStaticMarkup(<ProblemList problems={[p]} busy={null} onFix={() => {}} />)
  assert.match(html, /Which container runs Ollama\?/)
  assert.doesNotMatch(html, /install script|Run Ollama/)
  const known: Problem = { ...p, pick: null, app: { provider: 'ollama', vmid: 751, version: '0.40.19', label: 'Update Ollama to 0.40.19' } }
  const h2 = renderToStaticMarkup(<ProblemList problems={[known]} busy={null} onFix={() => {}} />)
  assert.match(h2, /Update Ollama to 0\.40\.19/); assert.doesNotMatch(h2, /Which container/)
})
