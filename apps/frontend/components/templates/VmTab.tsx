'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { initialsOf, hueOf } from '@/lib/templates'
import type { VmTemplate } from '@/lib/templates'
import { TileCard } from './shared'
import s from './templates.module.css'

interface Cand { vmid: number; name: string; node: string; status: string; ha: boolean }

export function VmTab({ onClone, canWrite }: { onClone: (t: VmTemplate) => void; canWrite: boolean }) {
  const [data, setData] = useState<{ templates: VmTemplate[]; candidates: Cand[] } | null>(null)
  const [err, setErr] = useState('')
  const [pick, setPick] = useState('')
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    const r = await apiJson('/api/templates/vm')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The VM list could not be read.')); return }
    setErr(''); setData(r.body.data)
  }, [])
  useEffect(() => { load() }, [load])
  const convert = async () => {
    setMsg('')
    const r = await apiJson('/api/templates/vm/convert', 'POST', { vmid: Number(pick) })
    if (r.ok) { setPick(''); load() } else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'It could not be made a template.'))
  }
  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!data) return <p className={s.note}>Reading VM templates…</p>
  const stopped = data.candidates.filter(c => c.status === 'stopped' && !c.ha)
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {canWrite && (
        <section className={s.tile} aria-label="Turn a VM into a template" style={{ gap: 10 }}>
          <h3 className={s.name}>Turn a VM into a template</h3>
          <p className={s.note}>Only a stopped VM can be converted, and it is one way: a template can be cloned but not started again. Shut the VM down first; VMs in HA are left out.</p>
          <div className={s.chips}>
            <select className={s.input} style={{ maxWidth: 320 }} value={pick} onChange={e => setPick(e.target.value)} aria-label="VM to convert">
              <option value="">{stopped.length ? 'Pick a stopped VM' : 'No stopped VM is available'}</option>
              {stopped.map(c => <option key={c.vmid} value={c.vmid}>{c.vmid} · {c.name} · {c.node}</option>)}
            </select>
            <button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={!pick} onClick={convert}>Make template</button>
          </div>
          {msg && <p className={s.bad} role="alert">{msg}</p>}
        </section>
      )}
      {data.templates.length === 0 ? <p className={s.note}>No VM templates yet. Convert a stopped VM above, or build one from a cloud image in the next tab.</p> : (
        <ul className={s.grid} style={{ margin: 0, padding: 0 }}>
          {data.templates.map(t => (
            <TileCard key={t.vmid} initials={initialsOf(t.name)} hue={hueOf(t.name)} name={t.name || `VM ${t.vmid}`} sub={`VM ${t.vmid} on ${t.node}`}
              desc={`${t.cores} cores, ${t.memoryMb} MB, disks on ${t.storage.join(', ') || 'unknown'}`}
              badges={<>{t.cloudInit ? <Pill tone="accent">cloud-init</Pill> : <Pill>no cloud-init</Pill>}{t.clones.length > 0 && <Pill tone="warn">{t.clones.length} linked clone{t.clones.length === 1 ? '' : 's'}</Pill>}</>}>
              {canWrite && <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={() => onClone(t)}>Create VM from it</button>}
            </TileCard>
          ))}
        </ul>
      )}
    </div>
  )
}
