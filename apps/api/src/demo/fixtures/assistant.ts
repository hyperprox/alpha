// Demo fixtures: the AI side panel. Every answer is pre-written (built from the same invented guests as the rest of the
// demo) and picked by a plain keyword match on the question. Nothing here calls a model, reads a key or leaves the
// process; the question text is used only to choose among the answers below and is never echoed back.
import type { FixtureRoute } from './types'
import { NOT_FOUND } from './types'
import { GUESTS } from './data'
import { inventory } from './apps'

export const DEMO_NOTE = 'Demo: answers are pre-written. Install HyperProx and connect a model to ask your own questions.'

interface Canned { id: string; prompt: string; words: RegExp; answer: () => string }

const gib = (n: number) => `${n.toFixed(1)} GiB`

const CANNED: Canned[] = [
  {
    id: 'updates', prompt: 'Which guests are behind on updates?', words: /updat|behind|patch|outdated|upgrade|packages?/i,
    answer: () => {
      const behind = (inventory().guests as Array<{ vmid: number; name: string; managed: boolean; pending: unknown[] }>)
        .filter(g => g.managed && g.pending.length).sort((a, b) => b.pending.length - a.pending.length || a.vmid - b.vmid)
      const top = behind.slice(0, 6).map(g => `${g.vmid} ${g.name} (${g.pending.length} packages)`).join(', ')
      return `${behind.length} running guests have packages waiting. The most behind: ${top}. Nothing is overdue by more than a few days, and the Updates page can run all of them in one go, one node at a time, with a snapshot first. MeshCentral also has a security release (1.1.53) that fixes a sign-in bypass, so start there.`
    },
  },
  {
    id: 'stuck', prompt: 'Why is this download stuck?', words: /stuck|stall|download|queue|torrent|seed|import|slow horses|andor/i,
    answer: () => 'Two items in the Arr Stack queue need attention. Slow.Horses.S04E02 is stalled at 12%: no seeders have been seen for two hours, so it will not finish by itself. Searching for another release of that episode is the usual fix. Andor.S02 finished downloading but was not imported, because a better quality file already exists for episode 7. Clearing it from the queue, or deleting the library episode first, lets it through. The other downloads are moving normally.',
  },
  {
    id: 'ram', prompt: "What's using the most RAM?", words: /ram|memory|mem\b|heavy|hungry/i,
    answer: () => {
      const top = GUESTS.filter(g => g.status === 'running').map(g => ({ g, used: g.memGiB * g.memUse })).sort((a, b) => b.used - a.used).slice(0, 5)
      return `Right now: ${top.map(t => `${t.g.name} (${t.g.vmid}) is using ${gib(t.used)} of ${t.g.memGiB} GiB`).join('; ')}. minecraft is the one closest to its limit at ${Math.round(GUESTS.find(g => g.name === 'minecraft')!.memUse * 100)}%, so it is the first to give more memory if it starts swapping. No node is above 60% memory.`
    },
  },
  {
    id: 'stopped', prompt: 'Which guests are stopped?', words: /stopped|off|down|not running|shut/i,
    answer: () => {
      const off = GUESTS.filter(g => g.status === 'stopped')
      return `${off.length} guests are stopped: ${off.map(g => `${g.vmid} ${g.name}`).join(', ')}. All three are ones you started by hand and shut down on purpose, so none of them is a fault. Stopped guests keep their disks but use no memory or CPU.`
    },
  },
  {
    id: 'health', prompt: 'Is the cluster healthy?', words: /health|cluster|ceph|ok\b|storage|disk|space|backup|status/i,
    answer: () => 'Yes. All three nodes are online and in quorum, Ceph reports HEALTH_OK with all 385 placement groups active and clean, and the last backups finished without errors. The fullest storage is media_data at 59%, and vm-pool is at 42%. Neither is close to a limit.',
  },
]

const NONE = 'I can only answer the suggested questions in this demo. Pick one of the prompts above and I will answer it from the demo cluster. Connect a model in your own install and you can ask anything about your cluster.'

function pick(q: string): { id: string; text: string } {
  const text = q.trim().slice(0, 300)
  const exact = CANNED.find(c => c.prompt.toLowerCase() === text.toLowerCase())
  const hit = exact ?? CANNED.find(c => c.words.test(text))
  return hit ? { id: hit.id, text } : { id: 'none', text }
}

const result = (answer: string) => ({
  status: 'answered' as const, answer, tier: 'local' as const, model: 'pre-written', confidence: 'demo', chain: [], notes: [DEMO_NOTE],
  costUsd: 0, redacted: false, localOnly: true,
})

export const ASSISTANT_ROUTES: FixtureRoute[] = [
  { path: '/api/ai/operator/demo', get: () => ({ ok: true, demo: true, note: DEMO_NOTE, prompts: CANNED.map(c => ({ id: c.id, text: c.prompt })) }) },
  // Starting a question: the job id names the pre-written answer. The question text arrives in the query and nowhere else.
  { path: '/api/ai/operator/ask', post: (_p, q) => ({ ok: true, demo: true, jobId: `demo-${pick(String(q.q ?? '')).id}` }) },
  {
    path: '/api/ai/operator/ask/:id',
    get: p => {
      const id = p.id.replace(/^demo-/, '')
      const c = CANNED.find(x => x.id === id)
      if (c) return { ok: true, demo: true, state: 'done', result: result(c.answer()) }
      if (id === 'none') return { ok: true, demo: true, state: 'done', result: result(NONE) }
      return NOT_FOUND
    },
  },
]
