// Starting, stopping and watching the local model: the GPU check, the CPU way out, idle unload, the fixed scripts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LocalControl, LocalRefusal, emptyRuntime, factsScript, parseFacts, startCpuScript, startScript, stopScript, gpuNeedBytes, type GpuFacts, type LocalDeps, type Runtime, type ServerFacts } from '../src/lib/ai/operator/local-control'
import { normalizeSettings } from '../src/lib/ai/operator/types'
import Fastify from 'fastify'
import { MemoryOperatorStore, OperatorService } from '../src/lib/ai/operator'
import { makeOperatorRoutes } from '../src/routes/ai-operator'
import { requiredRole } from '../src/lib/roles'
import { tokenForbidden } from '../src/lib/api-tokens'
import { setAuditSink } from '../src/lib/audit'
import { injectConfirmed } from './fakes/confirm'
import type { LocalHealth, LocalState } from '../src/lib/ai/operator/local-health'

const GB = 1024 ** 3
const guest = { vmid: 105, type: 'lxc' as const, name: 'llmbox', node: 'node1' }
const EXEC = 'ExecStart=/opt/local-ai/llama-server -m /opt/local-ai/m.gguf -ngl 99 --n-cpu-moe 26 --host 10.0.0.5 --port 8090'

function rig(o: { health?: LocalState; active?: boolean; gpu?: Partial<GpuFacts> | null; ram?: number; unloadMin?: number; url?: string; busy?: boolean } = {}) {
  const t = { now: 1_000_000 }
  const st = { health: o.health ?? 'offline', active: o.active ?? false, ram: o.ram ?? 30 * GB }
  const calls: string[] = []
  const audits: Array<[string, any]> = []
  let rt: Runtime = emptyRuntime()
  const settings = normalizeSettings({ localBaseUrl: o.url ?? 'http://10.0.0.5:8090/v1', localAutoUnloadMin: o.unloadMin ?? 15 })
  const deps: LocalDeps = {
    settings: async () => settings,
    health: async (): Promise<LocalHealth> => ({ state: st.health, detail: 'd', checkedAt: t.now }),
    findGuest: async () => guest,
    isOllama: async () => false,
    facts: async (): Promise<ServerFacts> => ({ unit: 'local-ai.service', active: st.active, exec: EXEC, modelBytes: 16 * GB, ramAvailBytes: st.ram, onCpu: false }),
    gpu: async () => (o.gpu === null ? null : { hasGpu: true, totalBytes: 8 * GB, usedBytes: 6.1 * GB, users: ['plex', 'tunarr'], ...(o.gpu ?? {}) }),
    run: async (_g, script) => { calls.push(script); if (/systemctl start/.test(script)) st.active = true; if (/systemctl stop/.test(script)) { st.active = false; st.health = 'offline' } return { code: 0, output: 'active' } },
    ollama: { facts: async () => null, load: async () => undefined, unload: async () => undefined },
    busy: async () => o.busy ?? false,
    runtime: { get: async () => rt, put: async r => { rt = r } },
    audit: async (a, d) => { audits.push([a, d]) },
    recommend: async () => ({ model: 'llama3.2:3b', sizeGb: 2, note: 'n' }),
    now: () => t.now,
  }
  return { ctl: new LocalControl(deps), st, t, calls, audits, rt: () => rt, deps, settings }
}

test('a stopped service reads as not running with a Start; no address reads as not set up with a recommended model', async () => {
  const r = rig()
  const s = await r.ctl.status()
  assert.equal(s.state, 'not_running'); assert.equal(s.canStart, true); assert.equal(s.kind, 'llama-server')
  const none = await rig({ url: '' }).ctl.status()
  assert.equal(none.state, 'unconfigured'); assert.equal(none.setup?.model, 'llama3.2:3b'); assert.equal(none.setup?.href, '/plugins/ollama')
})

test('Plex and Tunarr on the GPU: auto refuses with the numbers and offers CPU or anyway; nothing was started', async () => {
  const r = rig()
  await assert.rejects(r.ctl.start('auto', 'geoff'), (e: any) => {
    assert.ok(e instanceof LocalRefusal); assert.equal(e.code, 'gpu_tight')
    assert.match(e.message, /Plex and Tunarr are using the GPU/); assert.match(e.message, /needs 6\.6 GB, 1\.9 GB free/)
    assert.deepEqual(e.extra.options, ['cpu', 'anyway']); return true
  })
  assert.equal(r.calls.length, 0); assert.equal(r.audits.length, 0)
})

test('plenty of free video memory loads on the GPU, audited first, and the chip says loading until the server answers', async () => {
  const r = rig({ gpu: { usedBytes: 0, users: [] } })
  const out = await r.ctl.start('auto', 'geoff')
  assert.equal(out.mode, 'gpu'); assert.equal(r.audits[0][0], 'ai.operator.local.start'); assert.equal(r.audits[0][1].mode, 'gpu')
  assert.match(r.calls[0], /systemctl start/); assert.doesNotMatch(r.calls[0], /CUDA_VISIBLE/)
  r.st.health = 'offline'; r.t.now += 20_000
  const s = await r.ctl.status(true)
  assert.equal(s.state, 'starting'); assert.equal(s.loading?.elapsedS, 20)
  r.st.health = 'ready'; r.t.now += 40_000
  const done = await r.ctl.status(true)
  assert.equal(done.state, 'ready'); assert.equal(done.canStop, true); assert.equal(r.rt().lastLoadS, 60)
})

test('on the CPU the drop-in hides the GPU and drops the GPU layers; nothing else is touched', async () => {
  const r = rig()
  const out = await r.ctl.start('cpu', 'geoff')
  assert.equal(out.mode, 'cpu'); assert.match(r.calls[0], /CUDA_VISIBLE_DEVICES=-1/); assert.match(r.calls[0], /-ngl 0/); assert.match(r.calls[0], /n-cpu-moe/)
  assert.match(r.calls[0], /\/run\/systemd\/system/); assert.doesNotMatch(r.calls[0], />>/)
})

test('anyway loads on the GPU even when it is tight; too little RAM refuses both ways', async () => {
  const r = rig()
  assert.equal((await r.ctl.start('anyway', 'geoff')).mode, 'gpu')
  const small = rig({ ram: 4 * GB })
  await assert.rejects(small.ctl.start('cpu', 'geoff'), (e: any) => e.code === 'no_memory' && /on the CPU/.test(e.message))
  await assert.rejects(rig({ ram: 4 * GB, gpu: { usedBytes: 0 } }).ctl.start('auto', 'geoff'), (e: any) => e.code === 'no_memory')
})

test('an unreadable GPU asks first rather than guessing', async () => {
  const r = rig({ gpu: { totalBytes: null, usedBytes: null, users: [] } })
  await assert.rejects(r.ctl.start('auto', 'geoff'), (e: any) => e.code === 'gpu_tight' && /cannot read/.test(e.message))
})

test('idle unload: a model we started is stopped after the idle time, not before, not while busy; use restarts the clock', async () => {
  const r = rig({ gpu: { usedBytes: 0, users: [] } })
  await r.ctl.start('auto', 'geoff'); r.st.health = 'ready'
  r.t.now += 14 * 60_000
  assert.equal(await r.ctl.tick(), 'kept')
  await r.ctl.touch()                                  // a question came in at 14 minutes
  r.t.now += 14 * 60_000
  assert.equal(await r.ctl.tick(), 'kept')
  const busy = rig({ gpu: { usedBytes: 0, users: [] }, busy: true })
  await busy.ctl.start('auto', 'g'); busy.st.health = 'ready'; busy.t.now += 20 * 60_000
  assert.equal(await busy.ctl.tick(), 'kept')
  r.t.now += 2 * 60_000
  assert.equal(await r.ctl.tick(), 'unloaded')
  assert.ok(r.audits.some(([a, d]) => a === 'ai.operator.local.auto-unload' && d.by === 'system'))
  assert.match(r.calls[r.calls.length - 1], /systemctl stop/)
  assert.equal(r.rt().startedByUs, false)
})

test('a server somebody else started is never stopped automatically; 0 minutes turns idle unload off', async () => {
  const other = rig({ health: 'ready', active: true })
  other.t.now += 99 * 60_000
  assert.equal(await other.ctl.tick(), 'idle-off'); assert.equal(other.calls.length, 0)
  const off = rig({ unloadMin: 0, gpu: { usedBytes: 0, users: [] } })
  await off.ctl.start('auto', 'g'); off.st.health = 'ready'; off.t.now += 99 * 60_000
  assert.equal(await off.ctl.tick(), 'idle-off')
})

test('a manual stop is audited and runs only the fixed stop script', async () => {
  const r = rig({ health: 'ready', active: true })
  await r.ctl.stop('geoff')
  assert.equal(r.audits[0][0], 'ai.operator.local.stop'); assert.match(r.calls[0], /systemctl stop "\$U"/)
})

test('scripts: unit names and ports are checked, the facts script is read-only', () => {
  for (const bad of ['a;rm -rf /.service', 'x y.service', 'x', '../x.service', '']) {
    assert.throws(() => startScript(bad)); assert.throws(() => startCpuScript(bad)); assert.throws(() => stopScript(bad))
  }
  assert.throws(() => factsScript(0)); assert.throws(() => factsScript(70000)); assert.throws(() => factsScript(Number('8090; rm')))
  assert.doesNotMatch(factsScript(8090), /systemctl (start|stop|restart)|\brm\b| > /)
  const p = parseFacts('unit=local-ai.service\nram=1000\nactive=active\nmodel=5\ncpu=1\nexec=ExecStart=x')
  assert.equal(p.unit, 'local-ai.service'); assert.equal(p.active, true); assert.equal(p.onCpu, true)
  assert.equal(parseFacts('unit=bad name;x').unit, null)
})

test('the guess of what a load takes: learned beats the guess, -ngl 0 is nothing, cpu-moe is about a third', () => {
  const f = { unit: 'u.service', active: false, exec: EXEC, modelBytes: 16 * GB, ramAvailBytes: null, onCpu: false }
  assert.equal(gpuNeedBytes(f, 5.5 * GB), 5.5 * GB)
  assert.equal(gpuNeedBytes({ ...f, exec: 'x -ngl 0 --port 1' }, null), 0)
  assert.ok(gpuNeedBytes(f, null) > 6 * GB && gpuNeedBytes(f, null) < 7 * GB)
})

test('settings keep the idle minutes in range', () => {
  assert.equal(normalizeSettings({}).localAutoUnloadMin, 15)
  assert.equal(normalizeSettings({ localAutoUnloadMin: -5 }).localAutoUnloadMin, 0)
  assert.equal(normalizeSettings({ localAutoUnloadMin: 99999 }).localAutoUnloadMin, 1440)
})

function routes(o: Parameters<typeof rig>[0] = {}, role = 'admin') {
  const r = rig(o)
  const store = new MemoryOperatorStore(); store.settings = r.settings
  const { settings: _s, health: _h, ...local } = r.deps
  const svc = new OperatorService({
    store, call: async () => { throw new Error('no') }, vaultUnlocked: () => true, localKeyStored: async () => false, anthropicKeyStored: async () => true,
    saveLocalKey: async () => undefined, clearLocalKey: async () => undefined,
    probe: async () => ({ state: r.st.health, detail: 'd', checkedAt: 0 }), local,
  })
  const app = Fastify({ logger: false })
  app.addHook('onRequest', async (req: any) => { req.session = { sid: 'sess-1', email: 'admin@example.org', role } })
  app.register(makeOperatorRoutes({ service: () => svc }), { prefix: '/api/ai/operator' })
  setAuditSink({ async write() { /* the rig records its own */ } })
  return { app, r }
}

test('routes: the roles, and no token can start or stop the model', () => {
  assert.equal(requiredRole('POST', '/api/ai/operator/local/start'), 'admin'); assert.equal(requiredRole('POST', '/api/ai/operator/local/stop'), 'admin')
  for (const p of ['/api/ai/operator/local/start', '/api/ai/operator/local/stop']) assert.equal(tokenForbidden('POST', p), true, p)
})

test('routes: a viewer cannot read the controls; Start needs a confirmation and runs nothing before it', async () => {
  const v = routes({}, 'viewer')
  assert.equal((await v.app.inject({ method: 'GET', url: '/api/ai/operator/local' })).statusCode, 403)
  const { app, r } = routes({ gpu: { usedBytes: 0, users: [] } })
  const g = await app.inject({ method: 'GET', url: '/api/ai/operator/local' })
  assert.equal(g.json().local.state, 'not_running'); assert.equal(g.json().local.canStart, true)
  const no = await app.inject({ method: 'POST', url: '/api/ai/operator/local/start', payload: { mode: 'auto' } })
  assert.equal(no.statusCode, 403); assert.equal(no.json().code, 'confirm_required'); assert.equal(r.calls.length, 0)
  assert.equal((await app.inject({ method: 'POST', url: '/api/ai/operator/local/start', payload: { mode: 'rm -rf' } })).statusCode, 400)
  const ok = await injectConfirmed(app, { method: 'POST', url: '/api/ai/operator/local/start', payload: { mode: 'auto' } })
  assert.equal(ok.statusCode, 200); assert.match(r.calls[0], /systemctl start/); assert.equal(r.audits[0][0], 'ai.operator.local.start')
})

test('routes: a squeezed GPU answers 409 with the numbers and the options, before any confirmation; CPU then goes through', async () => {
  const { app, r } = routes()
  const t = await app.inject({ method: 'POST', url: '/api/ai/operator/local/start', payload: { mode: 'auto' } })
  assert.equal(t.statusCode, 409); assert.equal(t.json().code, 'gpu_tight'); assert.deepEqual(t.json().options, ['cpu', 'anyway'])
  assert.match(t.json().error, /Plex and Tunarr are using the GPU: loading needs/); assert.equal(r.calls.length, 0)
  const cpu = await injectConfirmed(app, { method: 'POST', url: '/api/ai/operator/local/start', payload: { mode: 'cpu' } })
  assert.equal(cpu.statusCode, 200); assert.equal(cpu.json().mode, 'cpu'); assert.match(r.calls[0], /CUDA_VISIBLE_DEVICES=-1/)
})

test('routes: Unload is confirmed, and refused when nothing is loaded', async () => {
  const idle = routes()
  assert.equal((await idle.app.inject({ method: 'POST', url: '/api/ai/operator/local/stop', payload: {} })).statusCode, 409)
  const { app, r } = routes({ health: 'ready', active: true })
  const no = await app.inject({ method: 'POST', url: '/api/ai/operator/local/stop', payload: {} })
  assert.equal(no.json().code, 'confirm_required'); assert.equal(r.calls.length, 0)
  const ok = await injectConfirmed(app, { method: 'POST', url: '/api/ai/operator/local/stop', payload: {} })
  assert.equal(ok.statusCode, 200); assert.match(r.calls[0], /systemctl stop/)
})
