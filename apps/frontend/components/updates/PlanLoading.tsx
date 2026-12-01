'use client'

// What the "Update ..." dialogs show while they read the guest and plan: the three things being done, which one it is on,
// and the seconds so far. Never a bare "Reading..." that could be stuck.

import { useEffect, useState } from 'react'
import { LOADING_STEPS, loadingStep, readingWords, type ReadingProgress } from '@/lib/app-update'

export function PlanLoading({ progress }: { progress?: ReadingProgress | null }) {
  const [s, setS] = useState(0)
  useEffect(() => { const t = setInterval(() => setS(x => x + 1), 1000); return () => clearInterval(t) }, [])
  const at = loadingStep(s)
  return (
    <div role="status" className="space-y-1 text-sm" style={{ color: 'var(--text-muted)' }}>
      <ol className="m-0 list-none space-y-0.5 p-0" aria-label="What is being done">
        {LOADING_STEPS.map((w, i) => (
          <li key={w} style={{ color: i === at ? 'var(--text)' : undefined, fontWeight: i === at ? 600 : undefined }}>
            {i < at ? '✓ ' : i === at ? '… ' : '· '}{w}
          </li>
        ))}
      </ol>
      <p className="text-xs" aria-live="polite">{readingWords(progress)} {s} s so far. Nothing is changed while it reads.</p>
    </div>
  )
}
