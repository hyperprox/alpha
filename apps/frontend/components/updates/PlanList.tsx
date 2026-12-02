'use client'

import type { UpdatesPlan } from '@hyperprox/types'
import { ACTION_LABEL, Notice } from './ui'

export function PlanList({ plan }: { plan: UpdatesPlan }) {
  return (
    <div className="space-y-3">
      {plan.warnings.length > 0 && (
        <Notice tone="warn">
          <ul className="space-y-1">{plan.warnings.map((w, i) => <li key={i} className="break-words">{w}</li>)}</ul>
        </Notice>
      )}
      {plan.steps.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Nothing to do: every managed machine is current.</p>
      ) : (
        <ol className="divide-y rounded-md border" style={{ borderColor: 'var(--border)' }}>
          {plan.steps.map(s => (
            <li key={s.seq} className="px-3 py-1.5 text-sm sm:flex sm:items-baseline sm:gap-3" style={{ borderColor: 'var(--border-dim)' }}>
              {/* On a phone each step is a small card: number, machine and action on one line, the detail wrapped under it. */}
              <span className="flex items-baseline gap-2 sm:contents">
                <span className="w-8 shrink-0 text-right font-mono text-xs" style={{ color: 'var(--text-dimmer)' }}>{s.seq}</span>
                <span className="min-w-0 truncate font-mono text-xs sm:w-28 sm:shrink-0" style={{ color: 'var(--text-bright)' }} title={s.target}>{s.target}</span>
                <span className="shrink-0 text-xs sm:w-32" style={{ color: 'var(--accent)' }}>{ACTION_LABEL[s.action] ?? s.action}</span>
              </span>
              <span className="block break-words pl-10 text-xs sm:min-w-0 sm:flex-1 sm:truncate sm:pl-0" style={{ color: 'var(--text-muted)' }} title={s.detail}>{s.detail}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
