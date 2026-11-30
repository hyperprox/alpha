'use client'

// =============================================================================
//  HyperProx — Jellyfin plug-in page: now playing, libraries, problems with fixes, and the Library tab
//
//  Visual, not tables: each stream is a card with how it is delivered (direct play, direct stream, transcode and why),
//  its bandwidth and progress; libraries are bars; a problem is a card with a button. Every button that changes
//  something asks first (the in-page confirmation) and the server audits it; removal never uses Jellyfin's own delete.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson } from '@/lib/api'
import type { JellyfinVisual, JellyfinProblem, JellyfinSessionVisual } from '@hyperprox/types'

const MODE_TONE: Record<string, string> = { 'direct play': 'var(--ok, #4cd08a)', 'direct stream': 'var(--accent)', transcode: 'var(--warn)' }

export function jellyfinChips(v: JellyfinVisual): Array<{ label: string; value: string; tone?: 'good' | 'warn' | 'bad' }> {
  return [
    { label: 'Watching', value: String(v.counts.streams) },
    { label: 'Transcoding', value: String(v.counts.transcodes), tone: v.counts.transcodes > 1 ? 'warn' : 'good' },
    { label: 'Direct play', value: String(v.counts.direct) },
    { label: 'Bandwidth', value: `${v.bandwidth.totalMbps} Mbps` },
  ]
}

function Stream({ s }: { s: JellyfinSessionVisual }) {
  return (
    <li className="rounded-xl p-3" style={{ border: '1px solid var(--border-strong)', background: 'var(--ground-deep)' }}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-display text-[15px] font-semibold">{s.title}{s.number ? ` · ${s.number}` : ''}</span>
        <span className="rounded-full px-2 py-[1px] font-mono text-[10px] uppercase" style={{ color: MODE_TONE[s.mode] ?? 'var(--text)', border: `1px solid ${MODE_TONE[s.mode] ?? 'var(--border)'}` }}>{s.state === 'paused' ? 'paused' : s.mode}</span>
      </div>
      <div className="text-[12px]" style={{ color: 'var(--text-dim)' }}>{s.user} · {s.player}{s.mbps ? ` · ${s.mbps} Mbps` : ''}</div>
      <div className="mt-2 h-[4px] rounded" style={{ background: 'var(--border)' }}><div className="h-full rounded" style={{ width: `${s.progress}%`, background: 'var(--accent)' }} /></div>
      {s.mode === 'transcode' && s.reasons.length > 0 && (
        <div className="mt-2 text-[12px]" style={{ color: 'var(--warn-2, var(--text))' }}>Transcoding because {s.reasons.join('; ')}{s.hardware ? ` (hardware: ${s.hardware})` : ' (in software)'}.</div>
      )}
    </li>
  )
}

function Problem({ p, onFix, busy }: { p: JellyfinProblem; onFix: (p: JellyfinProblem) => void; busy: boolean }) {
  const c = p.level === 'error' ? 'var(--crit)' : p.level === 'warning' ? 'var(--warn)' : 'var(--accent)'
  return (
    <li role="alert" className="flex flex-wrap items-center gap-3 rounded-xl p-3" style={{ border: `1px solid ${c}`, background: 'var(--ground-deep)' }}>
      <span className="min-w-0 flex-1 text-[13px]">{p.message}</span>
      {p.link && <a className="text-[12px] underline" href={p.link.href} style={{ color: 'var(--accent)' }}>{p.link.label}</a>}
      {p.fix && <button type="button" disabled={busy} onClick={() => onFix(p)} className="rounded-lg px-3 py-1 text-[12px]" style={{ border: `1px solid ${c}`, color: c }}>{p.fix.label}</button>}
    </li>
  )
}

export function JellyfinView({ v, reload }: { v: JellyfinVisual; reload: () => void }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const biggest = Math.max(1, ...v.libraries.map(l => l.count))
  const fix = async (p: JellyfinProblem) => {
    if (!p.fix) return
    if (p.fix.id === 'update') { window.location.href = '/updates'; return }
    setBusy(true); setMsg('')
    const r = await apiJson<{ data: { message: string } }>(`/api/plugins/jellyfin/fix/${p.fix.id}`, 'POST', {}, IN_PAGE)
    setBusy(false); setMsg(r.ok ? r.body!.data.message : (r.error ?? 'That did not work.')); if (r.ok) reload()
  }
  return (
    <div className="space-y-5" data-testid="jellyfin-view">
      {v.problems.length > 0 && <ul className="space-y-2">{v.problems.map(p => <Problem key={p.id} p={p} onFix={fix} busy={busy} />)}</ul>}
      {msg && <p role="status" className="text-[13px]" style={{ color: 'var(--text-dim)' }}>{msg}</p>}
      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>Playing now</h3>
        {v.sessions.length === 0 ? <p className="text-[13px]" style={{ color: 'var(--text-dim)' }}>Nobody is watching anything.</p>
          : <ul className="grid gap-3 md:grid-cols-2">{v.sessions.map((s, i) => <Stream key={i} s={s} />)}</ul>}
      </section>
      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>Libraries</h3>
        {v.libraries.length === 0 ? <p className="text-[13px]" style={{ color: 'var(--text-dim)' }}>No libraries yet. Add one in Jellyfin under Dashboard, Libraries.</p>
          : <ul className="space-y-2">{v.libraries.map(l => (
              <li key={l.name}>
                <div className="flex justify-between text-[13px]"><span>{l.name} <span style={{ color: 'var(--text-dim)' }}>· {l.type}</span></span><span className="font-mono">{l.count}</span></div>
                <div className="h-[6px] rounded" style={{ background: 'var(--border)' }}><div className="h-full rounded" style={{ width: `${Math.max(2, l.count / biggest * 100)}%`, background: 'var(--accent)' }} /></div>
              </li>))}</ul>}
      </section>
      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>Activity</h3>
        {v.recent.length === 0 ? <p className="text-[13px]" style={{ color: 'var(--text-dim)' }}>No activity recorded yet.</p>
          : <ul className="space-y-1 text-[13px]">{v.recent.map((r, i) => <li key={i}><span className="font-mono text-[11px]" style={{ color: 'var(--text-dim)' }}>{r.at ? new Date(r.at).toLocaleString() : '—'}</span> {r.title}</li>)}</ul>}
      </section>
    </div>
  )
}

// ── Library tab ───────────────────────────────────────────────────────────

interface Lib {
  libraries: Array<{ name: string; type: string; count: number }>
  neverWatched: Array<{ id: string; title: string; year: number | null; kind: string; library: string; addedAt: number | null; sizeBytes: number | null }>
  duplicates: Array<Array<{ id: string; title: string; year: number | null; library: string; sizeBytes: number | null; path: string | null }>>
  totalBytes: number
}
interface Plan { id: string; items: Array<{ id: string; title: string; via: string; note: string; sizeBytes: number; blocked: string | null }>; skipped: Array<{ id: string; reason: string }>; totalBytes: number }

const gb = (b: number | null) => (b ? `${(b / 1e9).toFixed(1)} GB` : '—')

export function JellyfinLibrary() {
  const [d, setD] = useState<Lib | null>(null)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState<string[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [out, setOut] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const r = await apiJson<{ data: Lib }>('/api/plugins/jellyfin/library')
    if (r.ok) { setD(r.body!.data); setErr('') } else setErr(r.error ?? 'The library could not be read.')
  }, [])
  useEffect(() => { void load() }, [load])
  const preview = async () => {
    setBusy(true); setOut([]); setErr('')
    const r = await apiJson<{ data: Plan }>('/api/plugins/jellyfin/library/preview', 'POST', { ids: sel })
    setBusy(false)
    if (r.ok) setPlan(r.body!.data); else setErr(r.error ?? 'The preview failed.')
  }
  const copyPreview = async (copyId: string, keepId: string) => {
    setBusy(true); setOut([]); setErr('')
    const r = await apiJson<{ data: Plan }>('/api/plugins/jellyfin/library/preview-copy', 'POST', { copyId, keepId })
    setBusy(false)
    if (r.ok) setPlan(r.body!.data); else setErr(r.error ?? 'The preview failed.')
  }
  const remove = async () => {
    if (!plan) return
    setBusy(true)
    const r = await apiJson<{ data: { results: Array<{ title: string; removed: boolean; message: string }> } }>('/api/plugins/jellyfin/library/remove', 'POST', { previewId: plan.id }, IN_PAGE)
    setBusy(false)
    if (r.ok) { setOut(r.body!.data.results.map(x => `${x.removed ? 'Removed' : 'Kept'}: ${x.title}. ${x.message}`)); setPlan(null); setSel([]); void load() } else setErr(r.error ?? 'Nothing was removed.')
  }
  if (!d) return <p className="text-[13px]" style={{ color: err ? 'var(--crit-soft)' : 'var(--text-dim)' }}>{err || 'Reading the library…'}</p>
  return (
    <div className="space-y-5" data-testid="jellyfin-library">
      {err && <p role="alert" className="text-[13px]" style={{ color: 'var(--crit-soft)' }}>{err}</p>}
      <p className="text-[12px]" style={{ color: 'var(--text-dim)' }}>Removal goes through Radarr or Sonarr, which delete the files and keep them from coming back. HyperProx never deletes through Jellyfin.</p>
      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>Never watched ({d.neverWatched.length})</h3>
        {d.neverWatched.length === 0 ? <p className="text-[13px]" style={{ color: 'var(--text-dim)' }}>Everything old enough has been watched.</p> : (
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {d.neverWatched.map(r => (
              <li key={r.id} className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" aria-label={`Select ${r.title}`} checked={sel.includes(r.id)} onChange={e => setSel(e.target.checked ? [...sel, r.id] : sel.filter(x => x !== r.id))} />
                <span className="min-w-0 flex-1 truncate">{r.title}{r.year ? ` (${r.year})` : ''} <span style={{ color: 'var(--text-dim)' }}>· {r.library}</span></span>
                <span className="font-mono text-[11px]">{gb(r.sizeBytes)}</span>
              </li>))}
          </ul>)}
        <button type="button" disabled={busy || !sel.length} onClick={() => void preview()} className="mt-2 rounded-lg px-3 py-1 text-[12px]" style={{ border: '1px solid var(--border-strong)' }}>Preview removing {sel.length || ''}</button>
      </section>
      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>Duplicate copies ({d.duplicates.length})</h3>
        {d.duplicates.length === 0 ? <p className="text-[13px]" style={{ color: 'var(--text-dim)' }}>No film appears twice.</p> : (
          <ul className="space-y-3">
            {d.duplicates.map((g, i) => (
              <li key={i} className="rounded-lg p-2" style={{ border: '1px solid var(--border)' }}>
                <div className="text-[13px] font-semibold">{g[0].title}{g[0].year ? ` (${g[0].year})` : ''}</div>
                {g.map(c => (
                  <div key={c.id} className="flex items-center gap-2 text-[12px]">
                    <span className="min-w-0 flex-1 truncate font-mono" title={c.path ?? ''}>{c.path ?? c.library}</span><span>{gb(c.sizeBytes)}</span>
                    {g.filter(o => o.id !== c.id).slice(0, 1).map(keep => <button key={keep.id} type="button" disabled={busy} onClick={() => void copyPreview(c.id, keep.id)} className="rounded px-2 py-[1px]" style={{ border: '1px solid var(--border-strong)' }}>Remove this copy</button>)}
                  </div>))}
              </li>))}
          </ul>)}
      </section>
      {plan && (
        <section className="rounded-xl p-3" style={{ border: '1px solid var(--warn)' }}>
          <h3 className="mb-2 text-[13px] font-semibold">This would delete {gb(plan.totalBytes)}</h3>
          <ul className="space-y-1 text-[12px]">
            {plan.items.map(i => <li key={i.id}>{i.title} <span style={{ color: 'var(--text-dim)' }}>· via {i.via}. {i.blocked ?? i.note}</span></li>)}
            {plan.skipped.map(s => <li key={s.id} style={{ color: 'var(--text-dim)' }}>Left out: {s.reason}</li>)}
          </ul>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={busy || !plan.items.some(i => !i.blocked)} onClick={() => void remove()} className="rounded-lg px-3 py-1 text-[12px]" style={{ border: '1px solid var(--crit)', color: 'var(--crit-soft)' }}>Delete these files</button>
            <button type="button" onClick={() => setPlan(null)} className="rounded-lg px-3 py-1 text-[12px]" style={{ border: '1px solid var(--border-strong)' }}>Cancel</button>
          </div>
        </section>)}
      {out.length > 0 && <ul role="status" className="space-y-1 text-[12px]">{out.map((o, i) => <li key={i}>{o}</li>)}</ul>}
    </div>
  )
}
