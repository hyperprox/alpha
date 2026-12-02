// The dashboard's GPU card: every GPU, whatever its maker, is the same dial card. Each says which node it is in, who
// uses it (guests and every process), and shows Load, Memory, Temp, Power and Video as dials, with the last hour
// under them. A figure the hardware does not give is a quiet "not reported" dial, never a broken one.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/*.test.tsx
import './css-stub'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { GPUPanel, GpuRow, type GPUInfoFull } from '../components/dashboard/GpuCard'
import {
  guestsLine, primaryNvidia, sizeShort, hasFigures, whereLine, orderGpus, dialsFor, withNvidiaInfo, powerScale, clocksLine, pcieLine, procLine, uniqueGpus,
  type NodeGPUStatus, type GpuLiveFigures,
} from '../lib/gpu-card'

const blank: GpuLiveFigures = { kind: 'intel', busy: null, engines: null, freqMHz: null, powerW: null, vramUsed: null, vramTotal: null, gttUsed: null, gttTotal: null, tempC: null, note: null }
const intel: GpuLiveFigures = { ...blank, busy: 62, engines: { render: 37, video: 62, enhance: 5 }, freqMHz: 950, powerW: 0, powerScope: 'gpu', packageW: 2.7, tempC: 52, tempScope: 'package' }
const amd: GpuLiveFigures = { ...blank, kind: 'amd', busy: 21, vramUsed: 19742720, vramTotal: 3221225472, gttUsed: 12832768, gttTotal: 6768021504, tempC: 79, tempScope: 'gpu', powerW: 6.5, powerScope: 'package', packageW: 6.5, memKind: 'vram' }
const nvLive: GpuLiveFigures = {
  ...blank, kind: 'nvidia', busy: 18, vramUsed: 2147483648, vramTotal: 8589934592, tempC: 47, tempScope: 'gpu', powerW: 40, powerScope: 'gpu', powerLimitW: 180, memKind: 'vram',
  encPct: 23, decPct: 9, freqMHz: 1607, memClockMHz: 3802, fanPct: 22, pstate: 'working (P2)', throttle: 'slowed down: power limit', pcie: { gen: 3, width: 8, maxGen: 3, maxWidth: 16 },
  encSessions: 2, encFps: 48,
  procs: [
    { pid: 41822, name: 'Plex Transcoder', vmid: 301, guest: 'plex', guestType: 'lxc', memBytes: 1930 * 1024 * 1024, kind: 'graphics', sm: 3, enc: 23, dec: 9 },
    { pid: 7, name: 'llama-server', vmid: 303, guest: 'unmanic', guestType: 'lxc', memBytes: 2378 * 1024 * 1024, kind: 'compute', sm: 8, enc: null, dec: null },
  ],
  history: { load: [1, 5, 9, 4], mem: [20, 22, 25], temp: [44, 46, 47], power: [30, 41, 40] },
}

const NV: GPUInfoFull = {
  name: 'NVIDIA GeForce GTX 1070 Ti', vram_total: 8192, vram_used: 2048, vram_free: 6144, gpu_util: 18, temp: 47, power_draw: 40, power_limit: 180, vram_pct: 25, power_pct: 22,
  consumers: [{ pid: 7, vram_mb: 1024, process: 'Plex', ct_id: '101', ct_name: 'media', vram_pct: 12 }],
}
const status = (over: Partial<Record<string, any>> = {}): NodeGPUStatus[] => [
  { node: 'node-c', reachable: true, port: 9835, install: null, gpus: [{ type: 'nvidia', vendorName: 'NVIDIA', deviceName: 'NVIDIA GeForce GTX 1070 Ti', pciId: '0000:0a:00.0', dedicated: true, live: nvLive,
    guests: [{ vmid: 101, name: 'media', type: 'lxc', status: 'running' }, { vmid: 301, name: 'cuda-vm', type: 'qemu', status: 'stopped' }] }] },
  { node: 'node-a', reachable: true, port: 8081, install: null, gpus: [{ type: 'intel-igpu', vendorName: 'Intel', deviceName: 'Intel HD Graphics 630', pciId: '0000:00:02.0', dedicated: false, live: intel, guests: [{ vmid: 102, name: 'encoder', type: 'lxc', status: 'running' }], ...over.a }] },
  { node: 'node-b', reachable: true, port: 9100, install: null, gpus: [{ type: 'amd', vendorName: 'AMD', deviceName: 'AMD Radeon Vega Mobile Series', pciId: '0000:05:00.0', dedicated: false, live: amd, guests: [], ...over.b }] },
]

const rowOf = (html: string, node: string) => html.split(`data-gpu-row="${node}"`)[1].split('data-gpu-row=')[0]
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length

test('every GPU is the same dial card: NVIDIA, Intel and AMD each show Load, Memory, Temp, Power and Video', () => {
  const html = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>)
  for (const node of ['node-c', 'node-a', 'node-b']) {
    const row = rowOf(html, node)
    for (const key of ['load', 'mem', 'temp', 'power', 'video']) assert.match(row, new RegExp(`data-dial="${key}"`), `${node} has a ${key} dial`)
  }
  assert.equal(count(html, /data-gpu-row=/g), 3)
})

test('the NVIDIA card keeps the live panel figures, says where it is and who uses it, and comes first', () => {
  const html = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>)
  assert.ok(html.indexOf('data-gpu-row="node-c"') < html.indexOf('data-gpu-row="node-a"'))
  const row = rowOf(html, 'node-c')
  assert.match(row, /GeForce GTX 1070 Ti/)
  assert.match(row, /Used by: media \(CT 101\), cuda-vm \(VM 301\) - stopped/)
  assert.match(row, /aria-label="Load 18%"/)
  assert.match(row, /aria-label="VRAM 25%"/)
  assert.match(row, /limit 180W/)
  assert.match(row, /Video memory: 2\.0 GB of 8\.0 GB in use/)
})

test('NVIDIA extras: video engines, fan, clocks, throttle reason in words, PCIe link and encoder sessions', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-c')
  assert.match(row, /aria-label="Video 23%"/)
  assert.match(row, /enc 23% · dec 9%/)
  assert.match(row, /aria-label="Fan 22%"/)
  assert.match(row, /1607 MHz core · 3802 MHz memory/)
  assert.match(row, /slowed down: power limit/)
  assert.match(row, /PCIe 3\.0 x8 \(slot allows 3\.0 x16\)/)
  assert.match(row, /2 encoder sessions · 48 fps/)
})

test('every process is listed with its guest and memory, Plex Transcoder included, and the last hour sits under the dials', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-c')
  assert.match(row, /Plex Transcoder/); assert.match(row, /plex \(CT 301\)/); assert.match(row, /1\.9 GB/)
  assert.match(row, /llama-server/); assert.match(row, /unmanic \(CT 303\)/)
  for (const k of ['load', 'mem', 'temp', 'power']) assert.match(row, new RegExp(`data-spark="${k}"`))
  assert.doesNotMatch(row, /data-spark="video"/)
})

test('Intel: the temperature dial says Package with its reason; 0 W is a real reading with the chip power beside it', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-a')
  assert.match(row, /aria-label="Temp 52°"/)
  assert.match(row, /Package/)
  assert.match(row, /Graphics is built into the processor; this is the chip&#x27;s temperature\./)
  assert.match(row, /aria-label="Power 0W"/)
  assert.match(row, /chip 2\.7W/)
  assert.match(row, /aria-label="Video 62%"/)
  assert.match(row, /Used by: encoder \(CT 102\)/)
})

test('Intel memory is shared and unreported: a "not reported" dial with a plain reason, never a broken one', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-a')
  assert.match(row, /data-dial="mem" data-missing="true"/)
  assert.match(row, /Intel graphics uses system memory/)
  assert.match(row, /not reported/)
  assert.doesNotMatch(row, /NaN/)
})

test('AMD: VRAM dial, GTT line, and power labelled Package (whole chip) when the chip only reports that', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-b')
  assert.match(row, /aria-label="VRAM 1%"/)
  assert.match(row, /Shared \(GTT\) 12 MB \/ 6\.3 GB/)
  assert.match(row, /aria-label="Power 7W"|aria-label="Power 6W"/)
  assert.match(row, /Package/)
  assert.match(row, /only the whole processor package/)
  assert.match(row, /data-dial="video" data-missing="true"/)
})

test('a figure the chip does not report is an honest "not reported" dial with its reason', () => {
  const d = dialsFor('amd', { ...amd, powerW: null, powerScope: null, tempC: null })
  const power = d.find(x => x.key === 'power')!, temp = d.find(x => x.key === 'temp')!
  assert.equal(power.value, null); assert.match(power.why, /does not report its power/)
  assert.equal(temp.value, null)
  const html = renderToStaticMarkup(<GpuRow node="node-b" reachable g={{ type: 'amd', vendorName: 'AMD', deviceName: 'AMD Radeon Vega', dedicated: false, live: { ...amd, powerW: null, powerScope: null } }}/>)
  assert.match(html, /data-dial="power" data-missing="true"/)
  assert.doesNotMatch(html, /—/ , 'no bare dash stands in for a dial')
})

test('no figures at all: a dash, the reason, and "monitored" only as a small status', () => {
  const html = renderToStaticMarkup(<GpuRow node="node-a" reachable g={{ type: 'intel-igpu', vendorName: 'Intel', deviceName: 'Intel HD Graphics 630', dedicated: false, live: { ...blank, note: 'intel_gpu_top could not open the device' } }}/>)
  assert.match(html, /monitored/)
  assert.match(html, /intel_gpu_top could not open the device/)
  assert.doesNotMatch(html, /data-metrics/)
  const old = renderToStaticMarkup(<GpuRow node="node-a" reachable g={{ type: 'intel-igpu', vendorName: 'Intel', deviceName: 'Intel HD Graphics 630', dedicated: false }}/>)
  assert.match(old, /monitored/)
})

test('a GPU no guest uses says so; it still has a Used by line', () => {
  const row = rowOf(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>), 'node-b')
  assert.match(row, /Used by: no guest is given this GPU/)
})

test('an unmonitored GPU still says where it is and links to setup', () => {
  const html = renderToStaticMarkup(<GpuRow node="node-d" reachable={false} g={{ type: 'amd', vendorName: 'AMD', deviceName: 'AMD Radeon Vega', dedicated: false }}/>)
  assert.match(html, /node-d/)
  assert.match(html, /not monitored · set up/)
})

test('without NVIDIA telemetry the built-in GPUs still show their dials, node first', () => {
  const html = renderToStaticMarkup(<GPUPanel gpu={null} gpuStatus={status().slice(1)}/>)
  assert.match(html, /ACTIVE/)
  assert.ok(html.indexOf('node-a') < html.indexOf('HD Graphics 630'))
  assert.match(html, /data-metrics="intel"/); assert.match(html, /data-metrics="amd"/)
})

test('a GPU listed twice is shown once: a repeated node, or a repeated PCI address on one node', () => {
  const s = status()
  const twiceNode = [...s, s[2]]
  const html = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={twiceNode}/>)
  assert.equal(count(html, /data-gpu-row="node-b"/g), 1)
  const dupPci = status(); dupPci[2].gpus.push({ ...dupPci[2].gpus[0] })
  assert.equal(count(renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={dupPci}/>), /data-gpu-row="node-b"/g), 1)
  // the same GPU in two lists of the same panel does not happen: the NVIDIA card is not repeated below itself
  assert.equal(count(html, /data-gpu-row="node-c"/g), 1)
  assert.equal(uniqueGpus(twiceNode).length, 3)
})

test('no GPU at all', () => {
  assert.match(renderToStaticMarkup(<GPUPanel gpu={null} gpuStatus={[]}/>), /No GPU detected/)
})

test('phone width: three dials across, each a fixed small size, no horizontal overflow', () => {
  const html = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={status()}/>)
  assert.match(html, /grid grid-cols-3/)
  assert.match(html, /<svg width="84"/)
  assert.doesNotMatch(html, /overflow-x/)
})

test('helpers', () => {
  assert.equal(whereLine('node-b'), 'in node-b')
  assert.equal(guestsLine([]), null)
  assert.equal(guestsLine(undefined), null)
  assert.match(guestsLine(Array.from({ length: 8 }, (_, i) => ({ vmid: 100 + i, name: `g${i}`, type: 'lxc' as const, status: 'running' })))!, /and 2 more$/)
  assert.deepEqual(primaryNvidia(status(), 'NVIDIA GeForce GTX 1070 Ti'), { node: 'node-c', index: 0 })
  assert.equal(primaryNvidia(status().slice(1), 'x'), null)
  assert.equal(sizeShort(null), '—'); assert.equal(sizeShort(5 * 1024 ** 2), '5 MB')
  assert.equal(hasFigures(blank), false); assert.equal(hasFigures(intel), true)
  assert.equal(powerScale(0), 15); assert.equal(powerScale(6.5), 15); assert.equal(powerScale(20), 35); assert.equal(powerScale(90), 120)
  assert.equal(clocksLine(blank), null); assert.equal(pcieLine(null), null)
  assert.equal(pcieLine({ gen: 4, width: 16, maxGen: 4, maxWidth: 16 }), 'PCIe 4.0 x16')
  assert.deepEqual(procLine({ pid: 1, name: 'x', vmid: null, guest: null, guestType: null, memBytes: null, kind: null, sm: null, enc: null, dec: null }), { name: 'x', where: 'on the node', mem: null, engines: null })
  const merged = withNvidiaInfo(null, NV)!
  assert.equal(merged.busy, 18); assert.equal(merged.powerLimitW, 180); assert.equal(merged.procs![0].guest, 'media')
  assert.equal(withNvidiaInfo(nvLive, null), nvLive)
})

test('ten polls with the nodes in a different order and figures coming and going: same card order, same dial slots', () => {
  const order = (html: string) => [...html.matchAll(/data-gpu-row="([^"]+)"/g)].map(m => m[1])
  const slots = (html: string, node: string) => [...rowOf(html, node).matchAll(/data-dial="(\w+)"/g)].map(m => m[1]).join(',')
  let seed = 7
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const base = status()
  const first = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={base}/>)
  const wantOrder = order(first)
  assert.deepEqual(wantOrder, ['node-c', 'node-a', 'node-b'], 'dedicated first, then by node name')
  const wantSlots = Object.fromEntries(wantOrder.map(n => [n, slots(first, n)]))
  for (let i = 0; i < 10; i++) {
    const shuffled = [...base].sort(() => rnd() - 0.5)
    const poll = shuffled.map(n => ({ ...n, gpus: n.gpus.map(g => {
      const l: any = { ...g.live }
      for (const k of ['tempC', 'powerW', 'freqMHz', 'encPct', 'fanPct', 'history', 'procs']) if (rnd() < 0.4) l[k] = null
      return { ...g, live: l }
    }) }))
    const html = renderToStaticMarkup(<GPUPanel gpu={rnd() < 0.5 ? NV : null} gpuStatus={poll}/>)
    assert.deepEqual(order(html), wantOrder, `poll ${i}: order`)
    for (const n of wantOrder) assert.equal(slots(html, n), wantSlots[n], `poll ${i}: ${n} keeps its dial slots`)
    // the detail lines keep their slots too: a missing figure says "not reported" in place
    assert.equal(count(rowOf(html, 'node-c'), /data-line=/g), 4)
  }
  // the classification of a GPU is its own: the AMD APU is Built-in on every poll
  assert.match(rowOf(first, 'node-b'), /Built-in/)
})

test('a node whose exporter answers slowly does not move its card: unreachable keeps its place in the order', () => {
  const s = status(); s[1].reachable = false
  const html = renderToStaticMarkup(<GPUPanel gpu={NV} gpuStatus={s}/>)
  assert.deepEqual([...html.matchAll(/data-gpu-row="([^"]+)"/g)].map(m => m[1]), ['node-c', 'node-a', 'node-b'])
})

test('orderGpus: dedicated, then node, then PCI address', () => {
  const r = (node: string, dedicated: boolean, pciId: string) => ({ node, g: { dedicated, pciId } })
  assert.deepEqual(orderGpus([r('b', false, '0000:05:00.0'), r('a', false, '0000:06:00.0'), r('a', false, '0000:00:02.0'), r('z', true, '0000:01:00.0')]).map(x => `${x.node}${x.g.pciId}`),
    ['z0000:01:00.0', 'a0000:00:02.0', 'a0000:06:00.0', 'b0000:05:00.0'])
})
