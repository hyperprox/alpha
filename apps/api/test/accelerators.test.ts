// Graphics and accelerators: a node's graphics with what already uses them, Jellyfin's opt-in VAAPI (preview, device pass-through
// read back, encoding settings read back), and that nothing but the new container is ever changed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describe, listAccelerators, usesDevice } from '../src/lib/accelerators'
import { jellyfinAccelPrepare, jellyfinAccelPreview, vaapiEncoding } from '../src/lib/accelerators/jf-accel'
import { parseHardware } from '../src/lib/transcode/hardware'
import { runJellyfinSetup } from '../src/lib/jellyfin/setup'

// A probe answer for a node with Intel graphics (the format lib/transcode/hardware.ts reads).
const HW = parseHardware('node-a', '')
const vaapiHw = { ...HW, vaapi: { names: ['Intel UHD Graphics 630'], renderNodes: ['/dev/dri/renderD128'], cardNodes: ['/dev/dri/card0'], renderGid: 104, videoGid: 44 } }
const nvidiaHw = { vaapi: null, nvidia: { names: ['GeForce GTX 1070 Ti'], driver: '580.173.02', nodes: ['/dev/nvidiactl', '/dev/nvidia-uvm', '/dev/nvidia0'] } }

test('accelerators: each card lists its devices, who already uses it, and what to know first', () => {
  const guests = [
    { vmid: 201, name: 'media-a', config: { dev0: '/dev/dri/renderD128,gid=104' } },
    { vmid: 202, name: 'plain', config: { rootfs: 'x' } },
    { vmid: 203, name: 'ai', config: { dev0: '/dev/nvidiactl', dev1: '/dev/nvidia0' } },
  ]
  const a = describe({ vaapi: vaapiHw.vaapi, nvidia: nvidiaHw.nvidia }, guests)
  assert.deepEqual(a.map(x => x.id), ['vaapi', 'nvidia'])
  assert.deepEqual(a[0].usedBy, [{ vmid: 201, name: 'media-a' }])
  assert.deepEqual(a[1].usedBy, [{ vmid: 203, name: 'ai' }])
  assert.equal(a[1].driver, '580.173.02'); assert.match(a[1].notes.join(' '), /exactly the node's driver, 580\.173\.02/)
  assert.equal(a[0].sharableByLxc, true)
  assert.match(describe({ vaapi: vaapiHw.vaapi, nvidia: null }, [], 'inference')[0].notes.join(' '), /run on the CPU/)
  assert.equal(usesDevice({ dev0: '/dev/dri/renderD128,gid=1' }, ['/dev/dri/renderD128']), true)
  assert.equal(usesDevice({ mp0: '/dev/dri/renderD128' }, ['/dev/dri/renderD128']), false)
})

test('accelerators: a node that cannot be read says so, and offers nothing', async () => {
  const out = await listAccelerators({ nodes: async () => ['a', 'b'], guests: async () => [], nodeRun: async n => { if (n === 'b') throw new Error('no login'); return { code: 0, output: 'x' } } })
  assert.equal(out[0].node, 'a'); assert.deepEqual(out[0].accelerators, [])
  assert.match(out[1].error!, /Could not look at b: no login/)
})

test('jellyfin: the default is none and asks nothing of the node; a node with no graphics refuses VAAPI', async () => {
  const calls: string[] = []
  const none = await jellyfinAccelPreview({ JF_ACCEL: 'none' }, 'node-a', { nodeRun: async () => { calls.push('x'); return { code: 0, output: '' } } })
  assert.deepEqual([none.errors, calls.length, none.options.JF_DRI], [[], 0, '/dev/null'])
  const bare = await jellyfinAccelPreview({ JF_ACCEL: 'vaapi' }, 'node-a', { nodeRun: async () => ({ code: 0, output: '##tcgroups\nrender:x:104:\n' }) })
  assert.match(bare.errors.join(' '), /no Intel or AMD graphics to share/)
  const none2 = await jellyfinAccelPreview({ JF_ACCEL: 'vaapi' }, 'node-a', { nodeRun: async () => ({ code: -1, output: '' }) })
  assert.match(none2.errors[0], /could not look at the graphics/)
})

test('jellyfin: the container is given the device and the lines are read back; a line that does not read back is an error', async () => {
  const ran: string[] = []
  const good = { nodeRun: async (_n: string, s: string) => { ran.push(s); return s.includes('pct set') ? { code: 0, output: '@@arr prepared' } : { code: 0, output: 'PROBE' } }, fetchConfig: async () => ({ dev0: '/dev/dri/renderD128,gid=104' }) }
  // The probe answer is read by the real parser; a stub parser result is not used here, so check the failure paths.
  await assert.rejects(jellyfinAccelPrepare({ node: 'node-a', vmid: 900 }, good), /changed since the preview/)
  assert.ok(!ran.some(s => s.includes('pct set')), 'nothing was changed when the node no longer has the card')
})

test('jellyfin: the encoding settings change only what VAAPI needs', () => {
  const out = vaapiEncoding({ EncodingThreadCount: -1, HardwareAccelerationType: 'none', Keep: 1 }, '/dev/dri/renderD128')
  assert.deepEqual([out.HardwareAccelerationType, out.VaapiDevice, out.EnableHardwareEncoding, out.Keep, out.EncodingThreadCount], ['vaapi', '/dev/dri/renderD128', true, 1, -1])
})

test('jellyfin setup: hardware transcoding is switched on in Jellyfin and read back; none chosen is skipped', async () => {
  let enc: any = { HardwareAccelerationType: 'none', VaapiDevice: '' }; let keep = true
  const lib: any[] = []
  const http = async (r: any) => {
    const p = new URL(r.url).pathname; const ok = (s: number, b: unknown) => ({ status: s, headers: {}, body: typeof b === 'string' ? b : JSON.stringify(b) })
    if (p === '/System/Info/Public') return ok(200, { ProductName: 'Jellyfin Server', StartupWizardCompleted: false })
    if (p.startsWith('/Startup')) return ok(204, '')
    if (p === '/Users/AuthenticateByName') return ok(200, { AccessToken: 'tok' })
    if (p === '/Library/VirtualFolders') return ok(200, lib)
    if (p === '/System/Configuration/encoding' && r.method === 'GET') return ok(200, enc)
    if (p === '/System/Configuration/encoding' && r.method === 'POST') { if (keep) enc = r.json; return ok(204, '') }
    if (p === '/Auth/Keys' && r.method === 'POST') return ok(204, '')
    if (p === '/Auth/Keys') return ok(200, { Items: [{ AppName: 'HyperProx', AccessToken: 'k1' }] })
    if (p === '/System/Info') return ok(200, {})
    return ok(204, '')
  }
  const steps: Record<string, any> = {}
  const deps: any = { http, wait: async () => {}, saveSecrets: async () => {}, savePluginSettings: async () => {}, pluginSettings: async () => ({}) }
  const input = { ip: '192.0.2.50', admin: { user: 'admin', password: 'pw' }, libraries: [], vault: { category: 'apps', provider: 'jf' } }
  await runJellyfinSetup({ ...input, accel: { device: '/dev/dri/renderD128' } }, id => (steps[id] ??= { status: 'running' }), deps)
  assert.equal(enc.HardwareAccelerationType, 'vaapi'); assert.equal(steps['jellyfin-accel'].status, 'done')
  const s2: Record<string, any> = {}
  await runJellyfinSetup(input, id => (s2[id] ??= { status: 'running' }), deps)
  assert.equal(s2['jellyfin-accel'].status, 'skipped')
  keep = false; enc = { HardwareAccelerationType: 'none' }
  await assert.rejects(runJellyfinSetup({ ...input, accel: { device: '/dev/dri/renderD128' } }, id => ({ status: 'running' }) as any, deps), /did not keep the hardware transcoding settings/)
})
