'use client'

// What the "Update ..." dialogs show while they read the guest and plan: the three things being done, which one it is on,
// and the seconds so far. Never a bare "Reading..." that could be stuck.

import { useEffect, useState } from 'react'
import { LOADING_STEPS, loadingStep } from '@/lib/app-update'

export function PlanLoading() {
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
      <p className="text-xs">{s} s so far. It gives up after 60 s and changes nothing.</p>
    </div>
  )
}
