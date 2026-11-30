import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runJellyfinSetup, tokenHeader } from '../src/lib/jellyfin/setup'

function fake(over: { wizardDone?: boolean; refuse?: string } = {}) {
  const calls: Array<{ method: string; url: string; json?: any; headers?: any }> = []
  const libs: string[] = []
  const http = async (r: any) => {
    calls.push({ method: r.method, url: r.url, json: r.json, headers: r.headers })
    const u = new URL(r.url)
    if (u.pathname === '/System/Info/Public') return { status: 200, headers: {}, body: JSON.stringify({ ProductName: 'Jellyfin Server', StartupWizardCompleted: over.wizardDone === true }) }
    if (u.pathname.startsWith('/Startup/')) return { status: over.refuse === u.pathname ? 500 : u.pathname === '/Startup/User' && r.method === 'GET' ? 200 : 204, headers: {}, body: '{}' }
    if (u.pathname === '/Users/AuthenticateByName') return { status: 200, headers: {}, body: JSON.stringify({ AccessToken: 'tok' }) }
    if (u.pathname === '/Library/VirtualFolders' && r.method === 'POST') { libs.push(u.searchParams.get('name')!); return { status: 204, headers: {}, body: '' } }
    if (u.pathname === '/Library/VirtualFolders') return { status: 200, headers: {}, body: JSON.stringify(libs.map(Name => ({ Name }))) }
    if (u.pathname === '/Library/Refresh') return { status: 204, headers: {}, body: '' }
    if (u.pathname === '/Auth/Keys' && r.method === 'POST') return { status: 204, headers: {}, body: '' }
    if (u.pathname === '/Auth/Keys') return { status: 200, headers: {}, body: JSON.stringify({ Items: [{ AppName: 'HyperProx', AccessToken: 'the-key' }] }) }
    if (u.pathname === '/System/Info') return { status: r.headers?.authorization?.includes('the-key') ? 200 : 401, headers: {}, body: '{}' }
    return { status: 404, headers: {}, body: '' }
  }
  const vault: any[] = []; const settings: any[] = []
  return { calls, vault, settings, deps: {
    http, wait: async () => {}, saveSecrets: async (c: string, p: string, v: any) => { vault.push([c, p, v]) },
    savePluginSettings: async (id: string, v: any) => { settings.push([id, v]) }, pluginSettings: async () => ({}),
  } }
}
const steps = () => { const m: Record<string, any> = {}; return { m, step: (id: string) => (m[id] ??= { status: 'running' }) } }
const libs = [
  { name: 'Movies', path: '/media/movies', type: 'movies', readOnly: true },
  { name: 'TV', path: '/media/tv', type: 'tvshows', readOnly: true },
  { name: 'Other', path: '/media/other', type: 'mixed', readOnly: false },
]

test('finishes first-run, makes one library per folder by type, starts the scan, makes and proves the key', async () => {
  const f = fake(); const s = steps()
  const out = await runJellyfinSetup({ ip: '10.0.0.5', admin: { user: 'admin', password: 'pw' }, libraries: libs, vault: { category: 'apps', provider: 'jellyfin-1' } }, s.step, f.deps)
  assert.equal(out.libraries, 3); assert.equal(out.connected, true)
  const made = f.calls.filter(c => c.method === 'POST' && c.url.includes('/Library/VirtualFolders'))
  assert.deepEqual(made.map(c => new URL(c.url).searchParams.get('collectionType')), ['movies', 'tvshows', null])
  assert.deepEqual(made[0].json, { LibraryOptions: { PathInfos: [{ Path: '/media/movies' }] } })
  assert.ok(f.calls.some(c => c.url.endsWith('/Library/Refresh')))
  assert.deepEqual(f.vault[0][2], { api_key: 'the-key' })
  assert.deepEqual(f.settings[0], ['jellyfin', { jellyfin_url: 'http://10.0.0.5:8096', jellyfin_key: 'the-key', jellyfin_user: 'admin', jellyfin_password: 'pw' }])
  assert.ok(Object.entries(s.m).every(([id, x]: [string, any]) => x.status === "done" || (id === "jellyfin-accel" && x.status === "skipped")))
  // the admin's sign-in token is used for requests only, never saved
  assert.ok(!JSON.stringify(f.vault).includes('tok"'))
  assert.match(tokenHeader('t').authorization, /Token="t"/)
})

test('refuses an already-completed Jellyfin and a refused first-run step; no libraries is a skipped step', async () => {
  await assert.rejects(runJellyfinSetup({ ip: 'x', admin: { user: 'a', password: 'p' }, libraries: [], vault: { category: 'a', provider: 'b' } }, steps().step, fake({ wizardDone: true }).deps), /already completed/)
  await assert.rejects(runJellyfinSetup({ ip: 'x', admin: { user: 'a', password: 'p' }, libraries: [], vault: { category: 'a', provider: 'b' } }, steps().step, fake({ refuse: '/Startup/User' }).deps), /first-run step/)
  const s = steps(); await runJellyfinSetup({ ip: 'x', admin: { user: 'a', password: 'p' }, libraries: [], vault: { category: 'a', provider: 'b' } }, s.step, fake().deps)
  assert.equal(s.m['jellyfin-libraries'].status, 'skipped')
})

test('a library Jellyfin does not keep is an error, not a success', async () => {
  const f = fake(); const orig = f.deps.http
  f.deps.http = async (r: any) => (new URL(r.url).pathname === '/Library/VirtualFolders' && r.method === 'GET' ? { status: 200, headers: {}, body: '[]' } : orig(r))
  await assert.rejects(runJellyfinSetup({ ip: 'x', admin: { user: 'a', password: 'p' }, libraries: libs, vault: { category: 'a', provider: 'b' } }, steps().step, f.deps), /did not keep these libraries/)
})
