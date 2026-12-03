// Plex.tv identity: what the cards say, from what the API sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeCard, jobText, plexCard, watchingText, type IdentityData } from '../lib/plex-identity'

const bad: IdentityData = {
  configured: true,
  check: { state: 'problem', headline: "Plex.tv thinks your server is a Home Assistant remote, so the Plex website can't see it.", problems: [], homeAssistantClash: true,
    record: { name: 'Example Server', platform: 'Home Assistant', product: 'Home Assistant', provides: 'controller', productVersion: '2026.11.4', presence: true } },
  watching: { count: 2, people: [{ user: 'ann', title: 'Paper Moons' }, { user: 'bo', title: 'Harbour Lights' }] },
  job: null,
  ha: { entries: [{ entryId: 'AAAAAAAAAA', title: 'Example Server', state: 'loaded', flagged: true }], clash: true, canRepair: true, message: 'Home Assistant\'s Plex integration is the cause.', nextStep: 'In Home Assistant: Add integration → Plex → sign in.' },
}

test('the Plex card says the problem in plain words and shows what plex.tv holds', () => {
  const c = plexCard(bad)
  assert.equal(c.kind, 'problem')
  if (c.kind === 'problem') { assert.match(c.text, /Home Assistant remote/); assert.match(c.details[0], /provides "controller"/) }
  assert.equal(plexCard({ ...bad, check: { ...bad.check!, state: 'ok', headline: 'Plex.tv lists your server correctly.' } }).kind, 'ok')
  assert.equal(plexCard({ ...bad, configured: false }).kind, 'hidden')
  assert.equal(plexCard(null).kind, 'hidden')
})

test('who is watching: names for operators, a count for viewers, never an invented answer', () => {
  assert.match(watchingText(bad.watching), /2 people are watching right now: ann \(Paper Moons\), bo \(Harbour Lights\)/)
  assert.match(watchingText({ count: 2, people: [] }), /^2 people are watching right now\. A restart/)
  assert.equal(watchingText({ count: 0, people: [] }), 'Nobody is watching right now.')
  assert.match(watchingText(null), /could not check/)
})

test('the Home Assistant card appears only with a clash it can name, and carries the one manual step', () => {
  const h = homeCard(bad)
  assert.equal(h.kind, 'problem')
  if (h.kind === 'problem') { assert.deepEqual(h.entries, ['Example Server']); assert.equal(h.canRepair, true); assert.match(h.nextStep, /Add integration → Plex → sign in/) }
  assert.equal(homeCard({ ...bad, ha: null }).kind, 'hidden', 'a viewer is sent no Home Assistant data')
  assert.equal(homeCard({ ...bad, ha: { ...bad.ha!, clash: false, entries: [], message: 'Home Assistant has no Plex integration.' } }).kind, 'ok')
})

test('a running fix is described, and a finished one says how it went', () => {
  assert.match(jobText({ mode: 'idle', phase: 'waiting-idle', watching: 2 })!, /Waiting until nobody is watching \(2 watching now\)/)
  assert.match(jobText({ mode: 'now', phase: 'settling' })!, /checking its record/)
  assert.equal(jobText({ mode: 'now', phase: 'done', result: { fixed: true, message: 'Plex was restarted and plex.tv now lists it as a server again.' } }), 'Plex was restarted and plex.tv now lists it as a server again.')
  assert.equal(jobText(null), null)
})
