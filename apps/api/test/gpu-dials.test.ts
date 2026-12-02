// The GPU dial card's data: video engines, throttle words, every process with its guest, package power and
// temperature for built-in graphics, and the last hour. No node and no Prometheus: recorded text and fakes.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { parseGpuDetail, throttleWords, pstateWords, GPU_DETAIL_SCRIPT } from '../src/lib/gpu-detail'
import { readGpuLive, readGpuHistory, mergeDetail, withLiveAndGuests, _resetGpuGuestCache } from '../src/lib/gpu-live'
import type { PromQuery } from '../src/lib/clusters/overview'

beforeEach(() => { _resetGpuGuestCache() })

const NV_OUT = [
  '#NV',
  '0, 23, 9, 1607, 3802, 22, P2, 0x0000000000000004, 3, 16, 3, 16, 2, 48, 180.00',
  '#PMON',
  '0|1207914|C|8|-|-|2378|303|llama-server',
  '0|41822|G|3|23|9|1930|301|Plex Transcoder',
  '0|900|C+G|0|-|-|120||Xorg',
  '#DRM',
  '#PIDS',
].join('\n')

test('NVIDIA detail: video engines, clocks, fan, state, PCIe and encoder sessions are read', () => {
  const d = parseGpuDetail(NV_OUT)
  assert.equal(d.nvidia.length, 1)
  const g = d.nvidia[0]
  assert.deepEqual([g.encPct, g.decPct, g.clockMHz, g.memClockMHz, g.fanPct, g.pstate], [23, 9, 1607, 3802, 22, 'P2'])
  assert.deepEqual(g.pcie, { gen: 3, width: 16, maxGen: 3, maxWidth: 16 })
  assert.deepEqual([g.encSessions, g.encFps, g.powerLimitW], [2, 48, 180])
})

test('NVIDIA processes: every one is listed, Plex Transcoder included, each with its guest id and memory', () => {
  const d = parseGpuDetail(NV_OUT)
  const p = d.nvProcs[0]
  assert.deepEqual(p.map(x => x.name), ['llama-server', 'Plex Transcoder', 'Xorg'])
  assert.equal(p[1].vmid, 301)
  assert.equal(p[1].memBytes, 1930 * 1024 * 1024)
  assert.deepEqual([p[1].enc, p[1].dec, p[1].kind], [23, 9, 'graphics'])
  assert.equal(p[0].enc, null, 'a dash is "not reported", not zero')
  assert.equal(p[2].vmid, null)
  assert.equal(p[2].kind, 'both')
})

test('throttle and state are said in plain words', () => {
  assert.equal(throttleWords(0), null)
  assert.equal(throttleWords(null), null)
  assert.equal(throttleWords(0x4), 'slowed down: power limit')
  assert.equal(throttleWords(0x20), 'slowed down: too hot')
  assert.equal(throttleWords(0x40 | 0x4), 'slowed down: too hot')
  assert.equal(pstateWords('P8'), 'idle (P8)')
  assert.equal(pstateWords('P0'), 'full speed (P0)')
  assert.equal(pstateWords('nonsense'), null)
})

test('built-in graphics processes come from DRM fdinfo, once per client, with their guest', () => {
  const out = [
    '#DRM',
    '/proc/500/fdinfo/12:drm-driver:\ti915',
    '/proc/500/fdinfo/12:drm-client-id:\t7',
    '/proc/500/fdinfo/12:drm-resident-system0:\t2048 KiB',
    '/proc/500/fdinfo/15:drm-driver:\ti915',
    '/proc/500/fdinfo/15:drm-client-id:\t7',
    '/proc/500/fdinfo/15:drm-resident-system0:\t2048 KiB',
    '/proc/610/fdinfo/9:drm-driver:\tamdgpu',
    '/proc/610/fdinfo/9:drm-client-id:\t3',
    '/proc/610/fdinfo/9:drm-memory-vram:\t10 MiB',
    '/proc/610/fdinfo/9:drm-memory-gtt:\t4096 KiB',
    '#PIDS',
    '500|203|ffmpeg',
    '610||Xorg',
  ].join('\n')
  const d = parseGpuDetail(out)
  assert.deepEqual(d.drmProcs.map(p => [p.pid, p.name, p.vmid, p.memBytes]), [[610, 'Xorg', null, 14 * 1024 * 1024], [500, 'ffmpeg', 203, 2048 * 1024]])
})

test('garbage or empty output gives empty detail, never a throw', () => {
  assert.deepEqual(parseGpuDetail(''), { nvidia: [], nvProcs: {}, drmProcs: [] })
  assert.deepEqual(parseGpuDetail('nvidia-smi: failed\n#NV\nN/A, N/A\n').nvidia, [])
})

test('the node script only reads: no installs, no writes, no driver or service commands', () => {
  assert.doesNotMatch(GPU_DETAIL_SCRIPT.replace(/2?>\/dev\/null/g, ''), /\b(apt|dkms|modprobe|rmmod|insmod|systemctl|pct|qm|rm|mv|tee|kill)\b|>\s*\/|>>/)
  assert.match(GPU_DETAIL_SCRIPT, /nvidia-smi pmon -c 1/)
})

// ── figures ─────────────────────────────────────────────────────────────────

function prom(map: Array<[RegExp, Array<{ metric: Record<string, string>; value: number }>]>): PromQuery {
  return async expr => map.find(([re]) => re.test(expr))?.[1] ?? []
}

const AMD_ROWS: Array<[RegExp, Array<{ metric: Record<string, string>; value: number }>]> = [
  [/node_drm_gpu_busy_percent/, [{ metric: { node: 'n1', card: 'card1' }, value: 4 }]],
  [/node_drm_memory_vram_size_bytes/, [{ metric: { node: 'n1', card: 'card1' }, value: 3221225472 }]],
  [/node_drm_memory_vram_used_bytes/, [{ metric: { node: 'n1', card: 'card1' }, value: 19742720 }]],
  [/node_drm_memory_gtt_size_bytes/, [{ metric: { node: 'n1', card: 'card1' }, value: 6768021504 }]],
  [/node_rapl_package_joules_total/, [{ metric: { node: 'n1' }, value: 6.54 }]],
]

test('AMD APU with no GPU-only power: the whole-package power is shown and labelled Package', async () => {
  const [g] = (await readGpuLive(prom(AMD_ROWS))).amd('n1')
  assert.equal(g.powerW, 6.5)
  assert.equal(g.powerScope, 'package')
  assert.equal(g.packageW, 6.5)
})

test('AMD with GPU-only power keeps it as GPU power; with neither, power is null with no scope', async () => {
  const withGpu = [[/node_hwmon_power_average_watt/, [{ metric: { node: 'n1' }, value: 3.2 }]] as [RegExp, any], ...AMD_ROWS]
  const [a] = (await readGpuLive(prom(withGpu))).amd('n1')
  assert.deepEqual([a.powerW, a.powerScope], [3.2, 'gpu'])
  const [b] = (await readGpuLive(prom(AMD_ROWS.filter(r => !/rapl/.test(String(r[0])))))).amd('n1')
  assert.deepEqual([b.powerW, b.powerScope], [null, null])
})

const INTEL_ROWS: Array<[RegExp, Array<{ metric: Record<string, string>; value: number }>]> = [
  [/hyperprox_intel_gpu_info/, [{ metric: { node: 'n2', pci: '', status: 'ok' }, value: 1 }]],
  [/igpu_engines_\.\+_busy/, [{ metric: { node: 'n2', pci: '' }, value: 5 }]],
  [/igpu_power_gpu/, [{ metric: { node: 'n2', pci: '' }, value: 0 }]],
  [/igpu_frequency_actual/, [{ metric: { node: 'n2', pci: '' }, value: 350 }]],
  [/node_hwmon_temp_celsius/, [{ metric: { node: 'n2' }, value: 52 }]],
  [/node_rapl_package_joules_total/, [{ metric: { node: 'n2' }, value: 2.66 }]],
]

test('Intel iGPU: temperature is the processor package, power 0 W stays a real 0 with the chip power beside it', async () => {
  const [g] = (await readGpuLive(prom(INTEL_ROWS))).intel('n2')
  assert.deepEqual([g.tempC, g.tempScope], [52, 'package'])
  assert.deepEqual([g.powerW, g.powerScope, g.packageW], [0, 'gpu', 2.7])
})

test('NVIDIA power draw is read per card from the exporter', async () => {
  const rows: typeof AMD_ROWS = [
    [/nvidia_smi_utilization_gpu_ratio/, [{ metric: { node: 'n3', uuid: 'a' }, value: 0.2 }]],
    [/nvidia_smi_memory_total_bytes/, [{ metric: { node: 'n3', uuid: 'a' }, value: 8589934592 }]],
    [/nvidia_smi_power_draw_watts/, [{ metric: { node: 'n3', uuid: 'a' }, value: 41.46 }]],
    [/nvidia_smi_fan_speed_ratio/, [{ metric: { node: 'n3', uuid: 'a' }, value: 0.21 }]],
  ]
  const [g] = (await readGpuLive(prom(rows))).nvidia('n3')
  assert.deepEqual([g.powerW, g.powerScope, g.fanPct], [41.5, 'gpu', 21])
})

test('merging node detail adds Plex to the NVIDIA card, named by guest, biggest memory first', async () => {
  const rows: typeof AMD_ROWS = [[/nvidia_smi_utilization_gpu_ratio/, [{ metric: { node: 'n3', uuid: 'a' }, value: 0.2 }]]]
  const [g] = (await readGpuLive(prom(rows))).nvidia('n3')
  const m = mergeDetail(g, 'nvidia', 0, parseGpuDetail(NV_OUT), [{ vmid: 301, name: 'plex', type: 'lxc', status: 'running' }, { vmid: 303, name: 'unmanic', type: 'lxc', status: 'running' }])
  assert.deepEqual(m.procs!.map(p => [p.name, p.guest, p.vmid]), [['llama-server', 'unmanic', 303], ['Plex Transcoder', 'plex', 301], ['Xorg', null, null]])
  assert.deepEqual([m.encPct, m.decPct, m.freqMHz, m.pstate, m.throttle], [23, 9, 1607, 'working (P2)', 'slowed down: power limit'])
  assert.equal(mergeDetail(g, 'nvidia', 0, null, []), g, 'no node reading leaves the card as it was')
})

test('history: the last hour per GPU kind and node; nothing recorded is null, and a failing Prometheus does not throw', async () => {
  const range = async (expr: string) => /nvidia_smi_utilization/.test(expr) ? [{ metric: { node: 'n3' }, values: [1, 2, 3] }] : []
  const h = await readGpuHistory(range as any, 10_000)
  assert.deepEqual(h('nvidia', 'n3')!.load, [1, 2, 3])
  assert.equal(h('amd', 'n3'), null)
  assert.equal(h('nvidia', 'other'), null)
  const none = await readGpuHistory(async () => { throw new Error('down') }, 10_000)
  assert.equal(none('nvidia', 'n3'), null)
})

test('withLiveAndGuests attaches history and processes to the right GPU, and treats "amd-igpu" as AMD', async () => {
  const live = await readGpuLive(prom(AMD_ROWS))
  const h = await readGpuHistory(async () => [{ metric: { node: 'n1' }, values: [4, 5] }] as any, 10_000)
  const out = withLiveAndGuests([{ node: 'n1', type: 'amd-igpu', dedicated: false }], live, { n1: { discrete: [], integrated: [] } }, { detail: { n1: parseGpuDetail('') }, history: h })
  assert.equal(out[0].live?.kind, 'amd')
  assert.deepEqual(out[0].live?.history?.load, [4, 5])
  assert.deepEqual(out[0].live?.procs, [])
})

test('the GPU list order is fixed whatever order Proxmox lists the nodes in, and a GPU keeps its figures when sorted', async () => {
  const { sortNodeStatus } = await import('../src/routes/gpu')
  const mk = (node: string, dedicated: boolean, pciId = '0000:00:02.0') => ({ node, gpus: [{ dedicated, pciId, live: { busy: node.length } }] })
  const nodes = [mk('n1', false, '0000:05:00.0'), mk('n7', true, '0000:42:00.0'), mk('n4', false), mk('n2', false), mk('n3', false)]
  const want = ['n7', 'n1', 'n2', 'n3', 'n4']
  let seed = 3
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  for (let i = 0; i < 10; i++) {
    const out = sortNodeStatus([...nodes].sort(() => rnd() - 0.5))
    assert.deepEqual(out.map(n => n.node), want)
    assert.equal((out[1].gpus[0] as any).live.busy, 2, 'figures stay with their GPU')
  }
})
