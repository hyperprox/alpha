'use client'

import { useState } from 'react'
import type { UpdatesJob, UpdatesStep } from '@hyperprox/types'
import { ACTION_LABEL, StepIcon } from './ui'
import { isSettled, machinesOf, stageColumns, cellFor, type Machine } from './run-view'

/** Short column heads; the stepper above carries the full names. */
const SHORT: Record<string, string> = { apt: 'Upgrade', snapshot: 'Snapshot', docker: 'Images', check: 'Check', 'node-upgrade': 'Upgrade', 'node-reboot': 'Reboot', 'kernel-cleanup': 'Kernels', self: 'HyperProx', preflight: 'Preflight', refresh: 'Refresh', ceph: 'Ceph' }
const short = (a: string) => SHORT[a] ?? ACTION_LABEL[a] ?? a

const CELL = 64

function Cell({ s, action, open, onOpen }: { s: UpdatesStep | null; action: string; open: boolean; onOpen: () => void }) {
  if (!s) return <span aria-hidden className="inline-block" style={{ width: CELL }} />
  const why = s.reason ?? s.detail ?? s.status
  const label = `${short(action)}: ${s.status}${why && why !== s.status ? ` (${why})` : ''}`
  const common = { title: label, 'aria-label': label, style: { width: CELL, minHeight: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } as const }
  return s.output
    ? <button type="button" {...common} onClick={onOpen} aria-expanded={open} className="rounded hover:bg-[var(--ground-inset)]"><StepIcon status={s.status} /></button>
    : <span {...common}><StepIcon status={s.status} /></span>
}

function Row({ m, cols, onRollback, tpl, selected, onSelect }: { m: Machine; cols: string[]; onRollback?: (target: string) => void; tpl: string; selected?: string | null; onSelect?: (t: string) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const bad = m.steps.filter(s => s.status === 'failed')
  const shown = m.steps.find(s => s.id === open)
  return (
    <li data-machine={m.target} data-status={m.status} className="rounded-md border px-3 py-1"
        style={{ borderColor: m.status === 'failed' ? 'var(--crit)' : 'var(--border-dim)', background: m.status === 'failed' ? 'var(--surface-notice)' : undefined }}>
      <div className="run-row" style={{ ['--tpl' as string]: tpl }}>
        <span className="flex min-w-0 items-baseline gap-2 text-sm">
          {onSelect
            ? <button type="button" onClick={() => onSelect(m.target)} aria-pressed={selected === m.target} className="truncate text-left hover:underline" style={{ color: selected === m.target ? 'var(--accent)' : 'var(--text-bright)', minHeight: 32 }} title={`Show the output of ${m.label}`}>{m.label}</button>
            : <span className="truncate" style={{ color: 'var(--text-bright)' }} title={m.label}>{m.label}</span>}
          {m.note && <span className="shrink-0 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>{m.note}</span>}
        </span>
        <span className="run-cells">
          {cols.map(a => { const s = cellFor(m, a); return <Cell key={a} s={s} action={a} open={!!s && open === s.id} onOpen={() => s && setOpen(open === s.id ? null : s.id)} /> })}
        </span>
      </div>
      {bad.map(s => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 pb-1 text-xs" style={{ color: 'var(--crit-soft)' }}>
          <span>{short(s.action)}: {s.reason ?? s.detail ?? 'This step failed.'}</span>
          {onRollback && (s.action === 'app' || s.action === 'app-config') && (
            <button type="button" onClick={() => onRollback(s.target)} className="rounded border px-2 py-1" style={{ borderColor: 'var(--crit)', minHeight: 32 }}>Roll back {s.target}</button>
          )}
        </div>
      ))}
      {shown?.output && <pre className="mb-1 max-h-64 overflow-auto px-3 py-2 font-mono text-xs" style={{ background: 'var(--ground-inset)', color: 'var(--text)' }}>{shown.output}</pre>}
    </li>
  )
}

function Group({ title, rows, onRollback, startOpen, selected, onSelect }: { title: string; rows: Machine[]; onRollback?: (t: string) => void; startOpen?: boolean; selected?: string | null; onSelect?: (t: string) => void }) {
  const [showDone, setShowDone] = useState(!!startOpen)
  if (!rows.length) return null
  const cols = stageColumns(rows)
  const tpl = `minmax(0,1fr) repeat(${cols.length}, ${CELL}px)`
  const active = rows.filter(m => !isSettled(m))
  const settled = rows.filter(isSettled)
  return (
    <section aria-label={title} className="space-y-1">
      <div className="run-row run-head text-xs uppercase tracking-wider" style={{ ['--tpl' as string]: tpl, color: 'var(--text-muted)' }}>
        <h3 className="font-semibold">{title}</h3>
        <span className="run-cells" aria-hidden>{cols.map(a => <span key={a} className="inline-block text-center" style={{ width: CELL, fontSize: 10 }}>{short(a)}</span>)}</span>
      </div>
      {active.length > 0 && <ul className="space-y-1">{active.map(m => <Row key={m.target} m={m} cols={cols} tpl={tpl} onRollback={onRollback} selected={selected} onSelect={onSelect} />)}</ul>}
      {settled.length > 0 && (
        <>
          <button type="button" onClick={() => setShowDone(v => !v)} aria-expanded={showDone} className="inline-flex items-center text-sm underline-offset-2 hover:underline"
                  style={{ color: 'var(--text-soft)', minHeight: 44 }}>
            {settled.length} done ✓ · {showDone ? 'hide' : 'show'}
          </button>
          {showDone && <ul className="space-y-1">{settled.map(m => <Row key={m.target} m={m} cols={cols} tpl={tpl} onRollback={onRollback} selected={selected} onSelect={onSelect} />)}</ul>}
        </>
      )}
    </section>
  )
}

/** The steps of a run as a matrix: one row per machine, one column per stage, a mark in each cell. */
export function RunView({ job, onRollback, startOpen, selected, onSelect }: { job: Pick<UpdatesJob, 'plan' | 'steps'>; onRollback?: (target: string) => void; startOpen?: boolean; selected?: string | null; onSelect?: (target: string) => void }) {
  const rows = machinesOf(job.steps, job.plan)
  return (
    <div className="space-y-4" data-runview>
      <style>{`.run-row{display:grid;grid-template-columns:var(--tpl);align-items:center;column-gap:8px}.run-cells{display:flex;justify-content:flex-end}
        @media (max-width:640px){.run-row{grid-template-columns:1fr}.run-cells{justify-content:flex-start;flex-wrap:wrap}.run-head .run-cells{display:none}}`}</style>
      <Group title="Guests" rows={rows.filter(m => m.kind === 'guest')} onRollback={onRollback} startOpen={startOpen} selected={selected} onSelect={onSelect} />
      <Group title="Nodes and cluster" rows={rows.filter(m => m.kind === 'node')} onRollback={onRollback} startOpen={startOpen} selected={selected} onSelect={onSelect} />
    </div>
  )
}
