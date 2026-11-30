'use client'

// The running check, made visible: one headline with elapsed time and time left, a slim bar, what it is doing in words,
// the counts so far, and a compact list. Busy, failed and slow machines stay on show; finished and waiting ones collapse.
// A slow machine offers "Skip and finish without it".

import { useEffect, useState } from 'react'
import type { UpdatesCheckProgress } from '@hyperprox/types'
import { Btn } from './ui'
import { groupRows, rowText, summarize, type Mark } from '@/lib/updates-progress'

const MARK: Record<Mark, string> = { waiting: '·', checking: '…', done: '✓', failed: '!' }
const COLOR: Record<Mark, string> = { waiting: 'var(--text-muted)', checking: 'var(--text-bright)', done: 'var(--good)', failed: 'var(--crit)' }

export function CheckProgress({ progress, onSkip }: { progress: UpdatesCheckProgress; onSkip: (key: string) => void }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const s = summarize(progress, now)
  const g = groupRows(progress, now)
  const row = (i: (typeof progress.items)[number]) => {
    const r = rowText(i)
    return (
      <li key={i.key} className="flex flex-wrap items-center gap-2">
        <span className="font-mono" style={{ width: 16, textAlign: 'center', color: COLOR[r.mark] }} aria-hidden>{MARK[r.mark]}</span>
        <span>{i.name}</span>
        <span className="text-xs" style={{ color: r.mark === 'failed' ? 'var(--crit)' : 'var(--text-muted)' }}>{r.text}</span>
        {g.slowKeys.has(i.key) && (
          <>
            <span className="text-xs" style={{ color: 'var(--warn-2)' }}>taking longer than usual</span>
            <Btn small onClick={() => onSkip(i.key)}>Skip and finish without it</Btn>
          </>
        )}
      </li>
    )
  }
  return (
    <div className="space-y-2 rounded-[10px] border p-3 text-sm" style={{ background: 'var(--ground-inset)', borderColor: 'var(--hx-line)' }} aria-label="Check progress">
      <p className="font-semibold" style={{ color: 'var(--text-bright)' }}>{s.headline}</p>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.fraction * 100)} style={{ height: 4, borderRadius: 2, background: 'var(--hx-line)' }}>
        <div style={{ width: `${Math.round(s.fraction * 100)}%`, height: 4, borderRadius: 2, background: 'var(--accent)', transition: 'width .6s' }} />
      </div>
      <p style={{ color: 'var(--text-muted)' }}>{s.note}</p>
      <p style={{ color: 'var(--text-soft)' }}>{s.soFarText}</p>
      {g.visible.length > 0 && <ul className="grid gap-1" aria-label="Machines being read">{g.visible.map(row)}</ul>}
      {g.done.length > 0 && (
        <details><summary className="cursor-pointer text-xs" style={{ color: 'var(--text-muted)' }}>{g.done.length} done</summary><ul className="mt-1 grid gap-1">{g.done.map(row)}</ul></details>
      )}
      {g.waiting.length > 0 && (
        <details><summary className="cursor-pointer text-xs" style={{ color: 'var(--text-muted)' }}>{g.waiting.length} waiting</summary><ul className="mt-1 grid gap-1">{g.waiting.map(row)}</ul></details>
      )}
    </div>
  )
}
