'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { bestTarget, sizeText, type Category, type Target, type Tile, type Volume } from '@/lib/templates'
import { DownloadedBadges, TaskBar, TileCard } from './shared'
import s from './templates.module.css'

export function ContainerTab({ onCreate, canWrite }: { onCreate: (volid: string) => void; canWrite: boolean }) {
  const [data, setData] = useState<{ node: string; tiles: Tile[]; categories: Category[]; targets: Target[]; downloaded: Volume[] } | null>(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('all')
  const [onlyHave, setOnlyHave] = useState(false)
  const [tasks, setTasks] = useState<Array<{ key: string; node: string; upid: string; label: string }>>([])
  const [target, setTarget] = useState('')
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    const r = await apiJson('/api/templates/ct')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The template list could not be read.')); return }
    setErr(''); setData(r.body.data)
  }, [])
  useEffect(() => { load() }, [load])

  const targets = data?.targets ?? []
  const chosen = targets.find(t => `${t.node}/${t.storage}` === target) ?? bestTarget(targets)
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (data?.tiles ?? []).filter(t => (cat === 'all' || t.category === cat) && (!onlyHave || t.downloadedOn.length) &&
      words.every(w => `${t.name} ${t.headline} ${t.description} ${t.template}`.toLowerCase().includes(w)))
  }, [data, q, cat, onlyHave])

  const download = async (t: Tile) => {
    if (!chosen) return
    setMsg('')
    const r = await apiJson('/api/templates/ct/download', 'POST', { node: chosen.node, storage: chosen.storage, template: t.template })
    if (r.ok) setTasks(x => [...x, { key: t.template, node: r.body.data.node, upid: r.body.data.upid, label: `${t.name} to ${chosen.storage}` }])
    else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'The download could not be started.'))
  }
  const remove = async (v: Volume) => {
    setMsg('')
    const r = await apiJson('/api/templates/volumes/delete', 'POST', { node: v.node, volid: v.volid, kind: 'vztmpl' })
    if (r.ok) load(); else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'It could not be deleted.'))
  }

  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!data) return <p className={s.note}>Reading Proxmox's template list…</p>
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className={s.chips}>
        <input className={s.search} type="search" placeholder="Search templates (debian, wordpress, nextcloud…)" value={q} onChange={e => setQ(e.target.value)} aria-label="Search templates" />
        {targets.length > 0 && (
          <label className={s.field} style={{ minWidth: 200 }}>
            <span className={s.lbl}>Download to</span>
            <select className={s.input} value={chosen ? `${chosen.node}/${chosen.storage}` : ''} onChange={e => setTarget(e.target.value)}>
              {targets.map(t => <option key={`${t.node}/${t.storage}`} value={`${t.node}/${t.storage}`}>{t.storage}{t.shared ? ' (shared)' : ` on ${t.node}`} · {t.freeGb} GB free</option>)}
            </select>
          </label>
        )}
      </div>
      {targets.length === 0 && <p className={s.warn}>No storage on this cluster is set up for container templates. In Proxmox, open Datacenter, Storage, pick one and tick "Container template" under Content.</p>}
      <div className={s.chips} role="group" aria-label="Categories">
        {[{ id: 'all', label: 'All', count: data.tiles.length }, ...data.categories].map(c => (
          <button key={c.id} type="button" aria-pressed={cat === c.id} className={`${styles.btn} ${cat === c.id ? styles.btnPri : ''}`} onClick={() => setCat(c.id)}>{c.label} <span className="font-mono" style={{ fontSize: 11, opacity: 0.75 }}>{c.count}</span></button>
        ))}
        <button type="button" aria-pressed={onlyHave} className={`${styles.btn} ${onlyHave ? styles.btnPri : ''}`} onClick={() => setOnlyHave(v => !v)}>Downloaded</button>
      </div>
      {msg && <p className={s.bad} role="alert">{msg}</p>}
      {tasks.map(t => <TaskBar key={t.key} node={t.node} upid={t.upid} label={t.label} onDone={() => { load(); setTasks(x => x.filter(y => y.key !== t.key)) }} />)}
      {shown.length === 0 ? <p className={s.note}>Nothing matches.</p> : (
        <ul className={s.grid} style={{ margin: 0, padding: 0 }}>
          {shown.map(t => {
            const have = t.downloadedOn[0]
            const vol = have ? data.downloaded.find(v => v.name === t.template && v.storage === have.storage) : undefined
            return (
              <TileCard key={t.template} initials={t.initials} hue={t.hue} name={t.name} sub={t.template} desc={t.headline === t.name ? t.description : t.headline} on={Boolean(have)}
                badges={<><Pill>{t.section === 'turnkey' ? 'TurnKey' : t.section === 'mail' ? 'Appliance' : 'System'}</Pill><DownloadedBadges on={t.downloadedOn} /></>}>
                {canWrite && have && <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={() => onCreate(vol?.volid ?? `${have.storage}:vztmpl/${t.template}`)}>Create container</button>}
                {canWrite && !have && <button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={!chosen || tasks.some(x => x.key === t.template)} onClick={() => download(t)}>Download</button>}
                {canWrite && vol && <button type="button" className={styles.btn} onClick={() => remove(vol)} aria-label={`Delete ${t.name} from ${vol.storage}`}>Delete</button>}
                {t.infopage && <a className={styles.btn} href={t.infopage} target="_blank" rel="noreferrer" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>About</a>}
              </TileCard>
            )
          })}
        </ul>
      )}
      <p className={s.note}>Downloaded files on this cluster: {data.downloaded.length} ({sizeText(data.downloaded.reduce((a, v) => a + v.size, 0))}). A container template cannot be traced to the containers made from it, so Delete only removes the file; existing containers are not affected.</p>
    </div>
  )
}
