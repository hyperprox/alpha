'use client'

// Installs that are running now, read from the server, so a reload or a closed wizard never hides one.
// Each shows the step it is on and a bar; it goes away by itself when the install ends (the outcome
// is on the Websites list, or under "failed installs" on the Catalogue).

import { useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { Panel, ProgressBar, styles } from '@/components/visual/kit'

export interface RunningInstall { jobId: string; recipeId: string; startedAt: number; vmid?: number; node?: string; steps: Array<{ id: string; label: string; status: string }> }

/** How far through the steps a job is, as a percent, and the label of the step it is on. */
export function installProgress(j: Pick<RunningInstall, 'steps'>): { percent: number | null; current: string } {
  const total = j.steps.length
  if (!total) return { percent: null, current: 'starting' }
  const done = j.steps.filter(s => s.status === 'done' || s.status === 'ok' || s.status === 'skipped').length
  const cur = j.steps.find(s => s.status === 'running') ?? j.steps.find(s => !['done', 'ok', 'skipped'].includes(s.status))
  return { percent: Math.round((done / total) * 100), current: cur?.label ?? 'finishing' }
}

export function RunningInstalls({ recipeName, onChange, skipId }: { recipeName?: (id: string) => string; onChange?: () => void; /** A job the page already shows in full (the one it started itself). */ skipId?: string }) {
  const [jobs, setJobs] = useState<RunningInstall[]>([])
  const [readAt, setReadAt] = useState<Date | null>(null)

  useEffect(() => {
    let live = true
    let had = false
    const read = async () => {
      const r = await apiJson<{ data: { jobs: RunningInstall[] } }>('/api/catalogue/wizard/running')
      if (!live || !r.ok) return
      const list = r.body?.data.jobs ?? []
      setJobs(list); setReadAt(new Date())
      if (had && list.length === 0) onChange?.()
      had = list.length > 0
    }
    void read()
    const t = setInterval(() => { if (!document.hidden) void read() }, 4000)
    return () => { live = false; clearInterval(t) }
  }, [onChange])

  const shown = jobs.filter(j => j.jobId !== skipId)
  if (!shown.length) return null
  return (
    <Panel title="Installs running now" sub={readAt ? `read ${readAt.toLocaleTimeString()}` : undefined}>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }} aria-label="Installs running now">
        {shown.map(j => {
          const p = installProgress(j)
          const name = recipeName?.(j.recipeId) ?? j.recipeId
          return (
            <li key={j.jobId}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14 }}>
                <b>{name}{j.vmid ? ` · container ${j.vmid}` : ''}</b>
                <span className={styles.empty} style={{ margin: 0 }}>{p.percent !== null ? `${p.percent}%` : ''} {p.current}</span>
              </div>
              <ProgressBar value={p.percent} label={`Installing ${name}`} />
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}
