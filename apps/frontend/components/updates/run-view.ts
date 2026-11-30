// =============================================================================
//  HyperProx — a run, one row per machine
//
//  A run's steps come as one flat list (a snapshot step and an upgrade step per guest, then the node steps). Read
//  that way it is long and says everything twice. This groups the steps by what they act on, so a machine is one row
//  with its steps inline, orders the rows worst-first, and sets the finished ones aside.
// =============================================================================
import type { UpdatesStep, UpdatesStepStatus, UpdatesPlan } from '@hyperprox/types'

export interface Machine {
  target: string
  label: string
  kind: 'guest' | 'node'
  status: UpdatesStepStatus
  steps: UpdatesStep[]
  /** What the upgrade step said ("7 packages"), shown beside the name. */
  note: string | null
}

const RANK: Record<string, number> = { failed: 0, running: 1, pending: 2, skipped: 3, ok: 4 }

/** The row's state: failed beats running beats waiting; all-skipped is skipped; otherwise done. */
export function machineStatus(steps: UpdatesStep[]): UpdatesStepStatus {
  if (steps.some(s => s.status === 'failed')) return 'failed'
  if (steps.some(s => s.status === 'running')) return 'running'
  if (steps.every(s => s.status === 'pending')) return 'pending'
  if (steps.some(s => s.status === 'pending')) return 'running'
  return steps.every(s => s.status === 'skipped') ? 'skipped' : 'ok'
}

/** Rows for a run: guests (numeric targets) and nodes/cluster steps, each worst first, then in step order. */
export function machinesOf(steps: UpdatesStep[], plan?: Pick<UpdatesPlan, 'items' | 'stepOffset'>): Machine[] {
  const off = plan?.stepOffset ?? 0
  const labelFor = new Map<string, string>()
  for (const it of plan?.items ?? []) for (const q of it.seqs) {
    const s = steps.find(x => x.seq - off === q)
    if (s && !labelFor.has(s.target)) labelFor.set(s.target, it.label)
  }
  const by = new Map<string, UpdatesStep[]>()
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) by.set(s.target, [...(by.get(s.target) ?? []), s])
  const rows: Machine[] = [...by].map(([target, ss], i) => {
    const up = ss.find(s => s.action === 'apt' || s.action === 'node-upgrade' || s.action === 'apt-packages' || s.action === 'node-packages')
    return { target, label: labelFor.get(target) ?? target, kind: /^\d+$/.test(target) ? 'guest' as const : 'node' as const,
      status: machineStatus(ss), steps: ss, note: up?.detail ?? null, _i: i } as Machine & { _i: number }
  })
  return rows.sort((a, b) => (RANK[a.status] ?? 5) - (RANK[b.status] ?? 5) || (a as any)._i - (b as any)._i)
}

/** Finished rows are collapsed by default; failed, running and waiting ones never are. */
export const isSettled = (m: Machine) => m.status === 'ok' || m.status === 'skipped'

/** The stage columns of a group, in the order the stages first appear in the run (the stepper's order). */
export function stageColumns(rows: Machine[]): string[] {
  const out: string[] = []
  for (const m of rows) for (const s of m.steps) if (!out.includes(s.action)) out.push(s.action)
  return out
}

/** A machine's step in one stage; if it has several, the one that matters most (failed, then running, then the rest). */
export function cellFor(m: Machine, action: string): UpdatesStep | null {
  const mine = m.steps.filter(s => s.action === action)
  return mine.sort((a, b) => (RANK[a.status] ?? 5) - (RANK[b.status] ?? 5))[0] ?? null
}
