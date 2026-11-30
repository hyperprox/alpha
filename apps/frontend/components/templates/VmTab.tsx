'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { Pill, styles } from '@/components/visual/kit'
import { initialsOf, hueOf } from '@/lib/templates'
import type { VmTemplate } from '@/lib/templates'
import { TileCard } from './shared'
import s from './templates.module.css'



export function VmTab({ onClone, canWrite }: { onClone: (t: VmTemplate) => void; canWrite: boolean }) {
  const [data, setData] = useState<{ templates: VmTemplate[]; candidates: unknown[] } | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    const r = await apiJson('/api/templates/vm')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The VM list could not be read.')); return }
    setErr(''); setData(r.body.data)
  }, [])
  useEffect(() => { load() }, [load])
  if (err) return <p className={s.bad} role="alert">{err}</p>
  if (!data) return <p className={s.note}>Reading VM templates…</p>
  
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data.templates.length === 0 ? <p className={s.note}>No VM templates yet. Build one from a cloud image under Base systems, or open a stopped VM under Guests and choose Convert to template.</p> : (
        <ul className={s.grid} style={{ margin: 0, padding: 0 }}>
          {data.templates.map(t => (
            <TileCard key={t.vmid} initials={initialsOf(t.name)} hue={hueOf(t.name)} name={t.name || `VM ${t.vmid}`} sub={`VM ${t.vmid} on ${t.node}`}
              desc={`${t.cores} cores, ${t.memoryMb} MB, disks on ${t.storage.join(', ') || 'unknown'}`}
              badges={<>{t.cloudInit ? <Pill tone="accent">cloud-init</Pill> : <Pill>no cloud-init</Pill>}{t.clones.length > 0 && <Pill tone="warn">{t.clones.length} linked clone{t.clones.length === 1 ? '' : 's'}</Pill>}</>}>
              {canWrite && <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={() => onClone(t)}>Clone…</button>}
            </TileCard>
          ))}
        </ul>
      )}
    </div>
  )
}
