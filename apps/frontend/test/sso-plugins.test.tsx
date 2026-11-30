// The directory plug-in pages' pieces: avatars, people tiles, group bars, problem cards, the day bar, the connect panel's
// notes, and the pure logic. One test per page plus the logic.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/sso-plugins.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { PeopleTiles, GroupBars } from '../components/plugins/sso/LldapPage'
import { AutheliaPeople, ConfigHealth } from '../components/plugins/sso/AutheliaPage'
import { AuthentikPeople, Outposts } from '../components/plugins/sso/AuthentikPage'
import { ProblemCards, DayBar, fixBody } from '../components/plugins/sso/shared'
import { ago, connectMode, groupBars, hueOf, initials, personProblem, successShare, CONNECT_NOTE_SSO, type Problem } from '../components/plugins/sso/logic'

const NOW = Date.parse('2026-06-01T12:00:00Z')

test('logic: initials, a steady colour, relative times, bars, shares, who may connect, the add-person form', () => {
  assert.deepEqual([initials('Sam Lee'), initials('sam'), initials('a.b@x'), initials('')], ['SL', 'SA', 'AB', '?'])
  assert.equal(hueOf('sam'), hueOf('sam'))
  assert.deepEqual([ago(null, NOW), ago('2026-06-01T11:59:30Z', NOW), ago('2026-06-01T09:00:00Z', NOW), ago('2026-05-29T12:00:00Z', NOW)], ['never', 'just now', '3 h ago', '3 d ago'])
  assert.deepEqual(groupBars([{ name: 'a', members: 1 }, { name: 'b', members: 4 }]).map(g => [g.name, g.share]), [['b', 1], ['a', 0.25]])
  assert.deepEqual([successShare(0, 0), successShare(3, 1)], [1, 0.75])
  assert.deepEqual([connectMode('owner'), connectMode('admin'), connectMode(undefined)], ['owner', 'other', 'unknown'])
  assert.equal(personProblem({ username: 'a b', email: 'x@example.com', displayName: '', group: '' }) !== null, true)
  assert.equal(personProblem({ username: 'sam', email: 'sam@example.com', displayName: '', group: '' }), null)
})

test('problems: a fix button, "no automatic fix" when there is none, and the body each fix sends', () => {
  const ps: Problem[] = [
    { id: 'a', severity: 'bad', title: 'Down', detail: 'd', fix: { action: 'restart', label: 'Restart Authelia', confirm: 'c' } },
    { id: 'b', severity: 'warn', title: 'Odd', detail: 'd', fix: null },
  ]
  const html = renderToStaticMarkup(<ProblemCards problems={ps} busy={null} onFix={() => {}} empty="All well" />)
  assert.match(html, /Restart Authelia/); assert.match(html, /No automatic fix/); assert.equal((html.match(/<button/g) ?? []).length, 1)
  assert.match(renderToStaticMarkup(<ProblemCards problems={[]} busy={null} onFix={() => {}} empty="All well" />), /All well/)
  assert.deepEqual(fixBody({ ...ps[0], fix: { action: 'set-disabled', label: 'x', confirm: 'c', target: 'sam' } }, ''), { action: 'set-disabled', username: 'sam' })
  assert.deepEqual(fixBody({ ...ps[0], fix: { action: 'set-active', label: 'x', confirm: 'c', target: '4' } }, ''), { action: 'set-active', userId: '4', active: false })
  assert.equal(fixBody({ ...ps[0], fix: { action: 'set-email', label: 'x', confirm: 'c', target: 'sam', input: 'email' } }, 'nope'), null)
  assert.equal(fixBody({ ...ps[0], fix: { action: 'connect-signin', label: 'x', confirm: 'c', client: 'connect-signin' } }, ''), null)
})

test('LLDAP page: people tiles with group chips and buttons, group bars with counts', () => {
  const html = renderToStaticMarkup(<PeopleTiles busy={null} onAct={() => {}} groups={[{ id: 1, name: 'family', members: 1, builtIn: false }, { id: 2, name: 'friends', members: 0, builtIn: false }]}
    users={[{ id: 'sam', email: 'sam@example.com', displayName: 'Sam Lee', created: null, groups: ['family'] }, { id: 'kim', email: '', displayName: '', created: null, groups: [] }]} />)
  assert.match(html, /Sam Lee/); assert.match(html, /no email/); assert.match(html, /Remove from family/); assert.match(html, /Email reset link/); assert.equal((html.match(/>Delete</g) ?? []).length, 2); assert.match(html, /aria-label="SL|aria-label="Sam Lee/)
  const g = renderToStaticMarkup(<GroupBars groups={[{ id: 1, name: 'family', members: 3, builtIn: false }, { id: 2, name: 'lldap_admin', members: 1, builtIn: true }]} />)
  assert.match(g, /3 people/); assert.match(g, /built in/)
})

test('Authelia page: a disabled person is dashed and says so, with Enable; configuration health reads in words', () => {
  const html = renderToStaticMarkup(<AutheliaPeople busy={null} onAct={() => {}} users={[{ username: 'sam', displayName: 'Sam', email: 's@example.com', groups: ['admins'], disabled: true }, { username: 'kim', displayName: 'Kim', email: '', groups: [], disabled: false }]} />)
  assert.match(html, /data-disabled="true"/); assert.match(html, />disabled</); assert.match(html, />Enable</); assert.match(html, />Disable</); assert.match(html, /stroke-dasharray="4 4"/)
  const c = renderToStaticMarkup(<ConfigHealth c={{ parsed: true, defaultPolicy: 'bypass', storage: 'local', oidc: false, oidcClients: 0, hyperproxClient: false, inlineSecrets: ['a'], valid: false, validation: '' }} />)
  assert.match(c, /not valid/); assert.match(c, /bypass/); assert.match(c, /not set up/); assert.match(c, /1 in plain text/)
  assert.match(renderToStaticMarkup(<DayBar ok={3} bad={1} label="Sign-ins" />), /3 worked · 1 failed/)
})

test('Authentik page: people with last sign-in and activate or deactivate, recovery link, outposts with a pulse and a version warning', () => {
  const html = renderToStaticMarkup(<AuthentikPeople now={NOW} busy={null} onAct={() => {}} groups={['hyperprox-admins']} users={[{ id: 1, username: 'sam', name: 'Sam', email: 's@example.com', active: true, lastLogin: '2026-06-01T09:00:00Z', groups: [] }, { id: 2, username: 'kim', name: '', email: '', active: false, lastLogin: null, groups: ['hyperprox-admins'] }]} />)
  assert.match(html, /3 h ago/); assert.match(html, />Deactivate</); assert.match(html, />Activate</); assert.match(html, />Recovery link</); assert.match(html, />inactive</); assert.match(html, /never/)
  const o = renderToStaticMarkup(<Outposts now={NOW} list={[{ name: 'proxy', healthy: false, lastSeen: '2026-06-01T08:00:00Z', version: '2026.2.0', outdated: true }]} />)
  assert.match(o, /not reporting/); assert.match(o, /version differs/)
  assert.match(CONNECT_NOTE_SSO, /single sign-on session can never/i)
})
