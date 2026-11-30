'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { bestTarget, sizeText, type Target, type Volume } from '@/lib/templates'
import { TaskBar, TileCard } from './shared'
import s from './templates.module.css'

export function IsoTab({ canWrite }: { canWrite: boolean }) {
  const [data, setData] = useState<{ volumes: Volume[]; targets: Target[] } | null>(null)
  const [err, setErr] = useState('')
  const [f, setF] = useState({ url: '', filename: '', checksum: '', algorithm: 'sha256', noChecksum: false, kind: 'iso', where: '' })
  const [probe, setProbe] = useState('')
  const [msg, setMsg] = useState('')
  const [tasks, setTasks] = useState<Array<{ key: string; node: string; upid: string; label: string }>>([])

  const load = useCallback(async () => {
    const r = await apiJson('/api/templates/iso')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The ISO list could not be read.')); return }
    setErr(''); setData(r.body.data)
  }, [])
  useEffect(() => { load() }, [load])

  const targets = data?.targets ?? []
  const chosen = targets.find(t => `${t.node}/${t.storage}` === f.where) ?? bestTarget(targets)
  const set = (k: string, v: string | boolean) => setF(x => ({ ...x, [k]: v }))

  const look = async () => {
    if (!chosen) return
    setProbe('')
    const r = await apiJson('/api/templates/probe', 'POST', { node: chosen.node, url: f.url })
    setProbe(r.ok ? `${r.body.data.filename ?? 'file'}${r.body.data.size ? `, ${sizeText(r.body.data.size)}` : ''}` : failureText(r.body?.error ?? 'Proxmox could not look at that address.'))
    if (r.ok && r.body.data.filename && !f.filename) set('filename', r.body.data.filename)
  }
  const start = async () => {
    if (!chosen) return
    setMsg('')
    const r = await apiJson('/api/templates/download', 'POST', { node: chosen.node, storage: chosen.storage, kind: 'iso', url: f.url, filename: f.filename || undefined, checksum: f.checksum || undefined, algorithm: f.checksum ? f.algorithm : undefined, noChecksum: f.noChecksum })
    if (r.ok) { setTasks(x => [...x, { key: r.body.data.upid, node: r.body.data.node, upid: r.body.data.upid, label: `${r.body.data.filename} to ${chosen.storage}` }]); setF(x => ({ ...x, url: '', filename: '', checksum: '' })); setProbe('') }
    else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'The download could not be started.', ) )
  }
  const remove = async (v: Volume) => {
    setMsg('')
    const r = await apiJson('/api/templates/volumes/delete', 'POST', { node: v.node, volid: v.volid, kind: 'iso' })
    if (r.ok) load(); else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'It could not be deleted.'))
  }

  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!data) return <p className={s.note}>Reading ISO images…</p>
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {canWrite && (
        <section className={s.tile} aria-label="Download an ISO from a web address" style={{ gap: 12 }}>
          <h3 className={s.name}>Download an image</h3>
          <div className={s.form}>
            <div className={`${s.field} ${s.wide}`}><label htmlFor="iso-url">Web address</label><input id="iso-url" className={s.input} value={f.url} onChange={e => set('url', e.target.value)} placeholder="https://…/distro.iso" inputMode="url" /></div>
            <div className={s.field}><label htmlFor="iso-name">Save as (optional)</label><input id="iso-name" className={s.input} value={f.filename} onChange={e => set('filename', e.target.value)} placeholder="distro.iso" /></div>
            <div className={s.field}><label htmlFor="iso-store">Storage</label>
              <select id="iso-store" className={s.input} value={chosen ? `${chosen.node}/${chosen.storage}` : ''} onChange={e => set('where', e.target.value)}>{targets.map(t => <option key={`${t.node}/${t.storage}`} value={`${t.node}/${t.storage}`}>{t.storage}{t.shared ? ' (shared)' : ` on ${t.node}`}, {t.freeGb} GB free</option>)}</select></div>
            <div className={s.field}><label htmlFor="iso-sum">Checksum the publisher lists</label><input id="iso-sum" className={s.input} value={f.checksum} onChange={e => set('checksum', e.target.value)} placeholder="sha256 or sha512 hex" autoCapitalize="off" spellCheck={false} /></div>
            <div className={s.field}><label htmlFor="iso-alg">Checksum type</label><select id="iso-alg" className={s.input} value={f.algorithm} onChange={e => set('algorithm', e.target.value)}><option>sha256</option><option>sha384</option><option>sha512</option></select></div>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}><input type="checkbox" checked={f.noChecksum} onChange={e => set('noChecksum', e.target.checked)} style={{ width: 20, height: 20 }} /> Download without checking (not recommended)</label>
          <div className={s.chips}>
            <button type="button" className={styles.btn} onClick={look} disabled={!f.url || !chosen}>Look at it first</button>
            <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={start} disabled={!f.url || !chosen || (!f.checksum && !f.noChecksum)}>Download</button>
            {probe && <span className={s.note}>{probe}</span>}
          </div>
          <p className={s.note}>Proxmox downloads it and checks the checksum itself; a file that does not match is thrown away. Uploading from this browser is not offered: use a web address.</p>
        </section>
      )}
      {msg && <p className={s.bad} role="alert">{msg}</p>}
      {tasks.map(t => <TaskBar key={t.key} node={t.node} upid={t.upid} label={t.label} onDone={() => { load(); setTasks(x => x.filter(y => y.key !== t.key)) }} />)}
      {data.volumes.length === 0 ? <p className={s.note}>No ISO images yet.</p> : (
        <ul className={s.grid} style={{ margin: 0, padding: 0 }}>
          {data.volumes.map(v => (
            <TileCard key={v.volid + v.node} initials="ISO" hue={210} name={v.name} sub={v.volid} on
              badges={<><Pill tone="good">{v.storage}{v.shared ? ' · shared' : ` · ${v.node}`}</Pill><Pill>{sizeText(v.size)}</Pill>{v.usedBy.length ? <Pill tone="warn">In use by {v.usedBy.join(', ')}</Pill> : v.usageKnown ? <Pill>Not in use</Pill> : <Pill tone="warn">Use unknown</Pill>}</>}>
              {canWrite && <button type="button" className={styles.btn} disabled={v.usedBy.length > 0} onClick={() => remove(v)} aria-label={`Delete ${v.name}`}>Delete</button>}
            </TileCard>
          ))}
        </ul>
      )}
    </div>
  )
}
