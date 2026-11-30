'use client'

import { useEffect, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { logoStyle, type Target } from '@/lib/templates'
import { JobView } from './shared'
import s from './templates.module.css'

interface Img { id: string; name: string; family: string; version: string; defaultUser: string; initials: string; hue: number; host: string }
interface Data { images: Img[]; importTargets: Target[]; diskTargets: Target[]; nextVmid: number | null; templates: number; bridges: string[] }

export function CloudTab({ canWrite, onDeploy }: { canWrite: boolean; onDeploy: () => void }) {
  const [d, setD] = useState<Data | null>(null)
  const [err, setErr] = useState('')
  const [img, setImg] = useState<Img | null>(null)
  const [f, setF] = useState({ node: '', vmid: '', name: '', storage: '', importStorage: '', cores: '2', memoryMb: '2048', diskGb: '10', bridge: '', ciUser: '', access: 'ssh-key', publicKey: '' })
  const [plan, setPlan] = useState<{ planId: string; lines: string[] } | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [job, setJob] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: string, v: string) => setF(x => ({ ...x, [k]: v }))

  useEffect(() => { (async () => {
    const r = await apiJson('/api/templates/cloud')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The cloud image list could not be read.')); return }
    setD(r.body.data)
  })() }, [])

  const open = (i: Img) => {
    if (!d) return
    const imp = d.importTargets[0], disk = d.diskTargets.find(t => t.node === imp?.node || t.shared) ?? d.diskTargets[0]
    setImg(i); setPlan(null); setProblems([]); setJob('')
    setF(x => ({ ...x, node: imp?.node ?? disk?.node ?? '', importStorage: imp?.storage ?? '', storage: disk?.storage ?? '', vmid: String(d.nextVmid ?? ''), name: `${i.id}`.replace(/\./g, ''), bridge: d.bridges[0] ?? '', ciUser: i.defaultUser }))
  }
  const review = async () => {
    setBusy(true); setProblems([])
    const r = await apiJson('/api/templates/cloud/plan', 'POST', { ...f, imageId: img!.id, vmid: Number(f.vmid), cores: Number(f.cores), memoryMb: Number(f.memoryMb), diskGb: Number(f.diskGb) })
    setBusy(false)
    if (r.ok) setPlan(r.body.data); else setProblems(r.body?.problems ?? [failureText(r.body?.error ?? 'The plan could not be checked.')])
  }
  const build = async () => {
    setBusy(true)
    const r = await apiJson('/api/templates/cloud/apply', 'POST', { planId: plan!.planId })
    setBusy(false)
    if (r.ok) setJob(r.body.data.jobId); else if (r.code !== 'confirm_cancelled') setProblems([failureText(r.body?.error ?? 'It could not be started.')])
  }
  const field = (k: string, label: string, type = 'text') => (
    <div className={s.field}><label htmlFor={`cl-${k}`}>{label}</label><input id={`cl-${k}`} className={s.input} type={type} value={(f as any)[k]} onChange={e => set(k, e.target.value)} autoCapitalize="off" spellCheck={false} /></div>
  )

  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!d) return <p className={s.note}>Reading…</p>
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <p className={s.note}>Quick start: HyperProx downloads an official cloud image (Proxmox checks it against the publisher's checksum), builds a VM with cloud-init, and turns it into a template. Then Your templates, further down, clones it in a few clicks. {d.templates > 0 && <>You already have {d.templates} cloud-init template{d.templates === 1 ? '' : 's'}: <button type="button" className={styles.btn} onClick={onDeploy}>Show them</button></>}</p>
      {d.importTargets.length === 0 && <p className={s.warn}>No storage accepts disk images to import. In Proxmox, open Datacenter, Storage, pick a file-based storage (a directory or share) and tick "Import" under Content.</p>}
      <ul className={s.grid} style={{ margin: 0, padding: 0 }}>
        {d.images.map(i => (
          <li key={i.id} className={s.tile} style={{ listStyle: 'none' }}>
            <div className={s.head}><span className={s.logo} style={logoStyle(i.hue)} aria-hidden>{i.initials}</span><div><h3 className={s.name}>{i.name}</h3><p className={s.sub}>from {i.host}</p></div></div>
            <div className={s.badges}><Pill tone="accent">cloud-init</Pill><Pill>user {i.defaultUser}</Pill></div>
            <div className={s.acts}>{canWrite && <button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={d.importTargets.length === 0} onClick={() => open(i)}>Build template</button>}</div>
          </li>
        ))}
      </ul>
      {img && (
        <section className={s.tile} aria-label={`Build a template from ${img.name}`} style={{ gap: 12 }}>
          <h3 className={s.name}>Build a template from {img.name}</h3>
          {!job && !plan && (<>
            <div className={s.form}>
              <div className={s.field}><label htmlFor="cl-imp">Keep the downloaded image on</label><select id="cl-imp" className={s.input} value={f.importStorage} onChange={e => { const t = d.importTargets.find(x => x.storage === e.target.value); set('importStorage', e.target.value); if (t) set('node', t.node) }}>{d.importTargets.map(t => <option key={t.storage + t.node} value={t.storage}>{t.storage}{t.shared ? ' (shared)' : ` on ${t.node}`}</option>)}</select></div>
              <div className={s.field}><label htmlFor="cl-disk">Template disk on</label><select id="cl-disk" className={s.input} value={f.storage} onChange={e => set('storage', e.target.value)}>{d.diskTargets.filter(t => t.shared || t.node === f.node).map(t => <option key={t.storage + t.node} value={t.storage}>{t.storage} · {t.freeGb} GB free</option>)}</select></div>
              {field('vmid', 'Template ID', 'number')}{field('name', 'Name')}{field('cores', 'Cores', 'number')}{field('memoryMb', 'Memory (MB)', 'number')}{field('diskGb', 'Disk (GB)', 'number')}
              <div className={s.field}><label htmlFor="cl-br">Bridge</label><select id="cl-br" className={s.input} value={f.bridge} onChange={e => set('bridge', e.target.value)}>{d.bridges.map(b => <option key={b}>{b}</option>)}</select></div>
              {field('ciUser', 'User name')}
              <div className={s.field}><label htmlFor="cl-acc">Login</label><select id="cl-acc" className={s.input} value={f.access} onChange={e => set('access', e.target.value)}><option value="ssh-key">SSH key (made for you, kept in the vault)</option><option value="password">Password (made for you, kept in the vault)</option><option value="both">Both</option></select></div>
              <div className={`${s.field} ${s.wide}`}><label htmlFor="cl-key">Your own public key instead (optional)</label><input id="cl-key" className={s.input} value={f.publicKey} onChange={e => set('publicKey', e.target.value)} placeholder="ssh-ed25519 AAAA…" /></div>
            </div>
            {problems.length > 0 && <ul className={s.bad} role="alert" style={{ margin: 0, paddingLeft: 24 }}>{problems.map(p => <li key={p}>{p}</li>)}</ul>}
            <div className={s.chips}><button type="button" className={styles.btn} onClick={() => setImg(null)}>Cancel</button><button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={review} disabled={busy}>{busy ? 'Checking…' : 'Review the plan'}</button></div>
          </>)}
          {!job && plan && (<>
            <p className={s.note}>Nothing has been done yet. Build will:</p>
            <ol className={s.plan}>{plan.lines.map(l => <li key={l}>{l}</li>)}</ol>
            {problems.length > 0 && <ul className={s.bad} role="alert" style={{ margin: 0, paddingLeft: 24 }}>{problems.map(p => <li key={p}>{p}</li>)}</ul>}
            <div className={s.chips}><button type="button" className={styles.btn} onClick={() => setPlan(null)}>Back</button><button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={build} disabled={busy}>Build</button></div>
          </>)}
          {job && <><JobView id={job} /><div className={s.chips}><button type="button" className={styles.btn} onClick={() => { setImg(null); setJob('') }}>Close</button><button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={onDeploy}>Go to Your templates</button></div></>}
        </section>
      )}
    </div>
  )
}
