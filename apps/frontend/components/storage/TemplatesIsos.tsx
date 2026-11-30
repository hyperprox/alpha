'use client'

// =============================================================================
//  Storage > Templates & ISOs: what each storage holds for Proxmox to install from
//  Downloaded container templates and ISO images per storage with the space they use, ISO download from a web address
//  (checksum checked by Proxmox), and delete. Browsing and installing templates is in the Catalogue.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { bestTarget, sizeText, type Target, type Volume } from '@/lib/templates'
import { TaskBar } from '@/components/templates/shared'
import s from '@/components/templates/templates.module.css'

type Kind = 'iso' | 'vztmpl'

/** One storage and what it holds, for the page and its tests. */
export function groupByStorage(targets: Target[], ct: Volume[], iso: Volume[]) {
  const key = (x: { node: string; storage: string; shared: boolean }) => x.shared ? x.storage : `${x.storage}@${x.node}`
  const map = new Map<string, { target: Target; ct: Volume[]; iso: Volume[] }>()
  for (const t of targets) if (!map.has(key(t))) map.set(key(t), { target: t, ct: [], iso: [] })
  for (const v of ct) map.get(key(v))?.ct.push(v)
  for (const v of iso) map.get(key(v))?.iso.push(v)
  return [...map.values()].map(g => ({ ...g, used: [...g.ct, ...g.iso].reduce((a, v) => a + v.size, 0) }))
    .sort((a, b) => a.target.storage.localeCompare(b.target.storage))
}

export function TemplatesIsos({ canWrite }: { canWrite: boolean }) {
  const [data, setData] = useState<{ iso: Volume[]; ct: Volume[]; targets: Target[]; isoTargets: Target[] } | null>(null)
  const [err, setErr] = useState('')
  const [f, setF] = useState({ url: '', filename: '', checksum: '', algorithm: 'sha256', noChecksum: false, kind: 'iso', where: '' })
  const [probe, setProbe] = useState('')
  const [msg, setMsg] = useState('')
  const [tasks, setTasks] = useState<Array<{ key: string; node: string; upid: string; label: string }>>([])


  const load = useCallback(async () => {
    const [i, c] = await Promise.all([apiJson('/api/templates/iso'), apiJson('/api/templates/vztmpl')])
    if (!i.ok || !c.ok) { setErr(failureText((i.ok ? c : i).body?.error ?? 'The list could not be read.')); return }
    const all = [...c.body.data.targets, ...i.body.data.targets]
    setErr(''); setData({ iso: i.body.data.volumes, ct: c.body.data.volumes, targets: all, isoTargets: i.body.data.targets })
  }, [])
  useEffect(() => { load() }, [load])

  const targets = data?.isoTargets ?? []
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
  const remove = async (v: Volume, kind: Kind) => {
    setMsg('')
    const r = await apiJson('/api/templates/volumes/delete', 'POST', { node: v.node, volid: v.volid, kind })
    if (r.ok) load(); else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'It could not be deleted.'))
  }

  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!data) return <p className={s.note}>Reading templates and ISO images…</p>
  const groups = groupByStorage(data.targets, data.ct, data.iso)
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
      {groups.length === 0 ? <p className={s.note}>No storage on this cluster holds container templates or ISO images. In Proxmox, open Datacenter, Storage, pick one and tick the content types.</p> : groups.map(g => {
        const total = g.target.totalGb, usedGb = g.used / 1024 ** 3
        const row = (v: Volume, kind: Kind) => (
          <li key={v.volid + v.node} className={s.row}>
            <div className={s.grow}>
              <strong>{v.name}</strong> <Pill>{kind === 'iso' ? 'ISO' : 'Container template'}</Pill>
              <p className={s.sub}>{v.volid} · {sizeText(v.size)}</p>
              <p className={s.sub}>{kind === 'iso' ? (v.usedBy.length ? `In use by ${v.usedBy.join(', ')}` : v.usageKnown ? 'Not in use' : 'Use unknown: a guest could not be read') : 'Containers made from it keep working; deleting only removes the file.'}</p>
            </div>
            {canWrite && <button type="button" className={styles.btn} disabled={v.usedBy.length > 0} onClick={() => remove(v, kind)} aria-label={`Delete ${v.name} from ${v.storage}`}>Delete</button>}
          </li>
        )
        return (
          <section key={g.target.storage + g.target.node} className={s.tile} aria-label={`${g.target.storage} templates and ISOs`} style={{ gap: 10 }}>
            <div className={s.head}><div style={{ minWidth: 0 }}>
              <h3 className={s.name}>{g.target.storage}</h3>
              <p className={s.sub}>{g.target.shared ? 'shared by every node' : `on ${g.target.node}`} · {g.ct.length} template{g.ct.length === 1 ? '' : 's'}, {g.iso.length} ISO{g.iso.length === 1 ? '' : 's'} · {sizeText(g.used)} used by them · {g.target.freeGb} GB free{total ? ` of ${total} GB` : ''}{total ? ` (${Math.round(usedGb / total * 1000) / 10}% of the storage)` : ''}</p>
            </div></div>
            {g.ct.length + g.iso.length === 0 ? <p className={s.note}>Nothing downloaded here yet.</p> : <ul className={s.list} style={{ margin: 0, padding: 0 }}>{g.ct.map(v => row(v, 'vztmpl'))}{g.iso.map(v => row(v, 'iso'))}</ul>}
          </section>
        )
      })}
      <p className={s.note}>Looking for something to install? <Link href="/catalogue#base-systems" style={{ color: 'var(--accent)' }}>Browse base systems and TurnKey in the Catalogue</Link>.</p>
    </div>
  )
}
