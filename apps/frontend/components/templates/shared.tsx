'use client'

// Pieces the Templates tabs share: a download's progress, a tracked job's live output, a template tile.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { ProgressBar, Pill, styles } from '@/components/visual/kit'
import { logoStyle, sizeText } from '@/lib/templates'
import s from './templates.module.css'

/** Polls a Proxmox task until it stops; shows the percentage Proxmox's log reports and the last line. */
export function TaskBar({ node, upid, label, onDone }: { node: string; upid: string; label: string; onDone: (ok: boolean) => void }) {
  const [t, setT] = useState<{ status: string; exitstatus?: string; percent: number | null; log: string[] } | null>(null)
  const done = useRef(false)
  useEffect(() => {
    let stop = false
    const tick = async () => {
      const r = await apiJson(`/api/templates/tasks/${encodeURIComponent(node)}/${encodeURIComponent(upid)}`)
      if (stop) return
      if (r.ok) {
        setT(r.body.data)
        if (r.body.data.status === 'stopped' && !done.current) { done.current = true; onDone(r.body.data.exitstatus === 'OK') ; return }
      }
      setTimeout(tick, 2000)
    }
    tick()
    return () => { stop = true }
  }, [node, upid]) // eslint-disable-line react-hooks/exhaustive-deps
  const fin = t?.status === 'stopped'
  const ok = t?.exitstatus === 'OK'
  return (
    <div className={s.row} role="status" aria-live="polite">
      <div className={s.grow}>
        <strong>{label}</strong>
        <ProgressBar value={fin ? (ok ? 100 : 0) : t?.percent ?? null} label={`${label} progress`} />
        <p className={s.sub}>{fin ? (ok ? 'Finished.' : `Failed: ${t?.exitstatus}`) : t?.percent != null ? `${t.percent}%` : 'Working…'} {t?.log.at(-1)?.slice(0, 120)}</p>
      </div>
    </div>
  )
}

export interface Job { jobId: string; status: 'running' | 'done' | 'failed'; title: string; steps: Array<{ id: string; label: string; status: string }>; log: string[]; error?: string; vmid: number; node: string; kind: 'ct' | 'vm' }

/** A tracked job: its steps and the live log, until it ends. */
export function JobView({ id, onEnd }: { id: string; onEnd?: (j: Job) => void }) {
  const [j, setJ] = useState<Job | null>(null)
  const [err, setErr] = useState('')
  const ended = useRef(false)
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let stop = false
    const tick = async () => {
      const r = await apiJson(`/api/templates/jobs/${encodeURIComponent(id)}`)
      if (stop) return
      if (!r.ok) { setErr(failureText(r.body?.error ?? 'The job could not be read.')); return }
      setJ(r.body.data)
      if (r.body.data.status !== 'running') { if (!ended.current) { ended.current = true; onEnd?.(r.body.data) } return }
      setTimeout(tick, 1500)
    }
    tick()
    return () => { stop = true }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { logRef.current?.scrollTo({ top: 1e9 }) }, [j?.log.length])
  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!j) return <p className={s.note}>Starting…</p>
  return (
    <div style={{ display: 'grid', gap: 12 }} aria-live="polite">
      <ul className={s.steps}>{j.steps.map(st => <li key={st.id} className={s.step}><span className={s.dot} data-s={st.status} aria-hidden /><span>{st.label}</span><span className={styles.srOnly}> {st.status}</span></li>)}</ul>
      <pre ref={logRef} className={s.log} aria-label="Live output">{j.log.join('\n') || 'Waiting for output…'}</pre>
      {j.status === 'done' && <p className={s.good} role="status">Done.</p>}
      {j.status === 'failed' && <p className={s.bad} role="alert">It stopped: {j.error}</p>}
    </div>
  )
}

export function TileCard({ initials, hue, name, sub, desc, badges, on, children }: { initials: string; hue: number; name: string; sub?: string; desc?: string; badges?: ReactNode; on?: boolean; children?: ReactNode }) {
  return (
    <li className={`${s.tile} ${on ? s.tileOn : ''}`} style={{ listStyle: 'none' }}>
      <div className={s.head}>
        <span className={s.logo} style={logoStyle(hue)} aria-hidden>{initials}</span>
        <div style={{ minWidth: 0 }}><h3 className={s.name}>{name}</h3>{sub && <p className={s.sub}>{sub}</p>}</div>
      </div>
      {desc && <p className={s.desc}>{desc}</p>}
      {badges && <div className={s.badges}>{badges}</div>}
      {children && <div className={s.acts}>{children}</div>}
    </li>
  )
}

export const DownloadedBadges = ({ on }: { on: Array<{ storage: string; node: string; size: number }> }) => (
  <>{on.length ? on.map(d => <Pill key={d.storage + d.node} tone="good" title={`${d.storage} on ${d.node}`}>Downloaded on {d.storage} · {sizeText(d.size)}</Pill>) : <Pill>Not downloaded</Pill>}</>
)
