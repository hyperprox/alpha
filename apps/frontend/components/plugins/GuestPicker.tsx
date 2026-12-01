'use client'

// =============================================================================
//  HyperProx — "Which container runs <plug-in>?"
//
//  Shown where a plug-in could not tell which guest its app runs in (and, folded away, wherever it could, so a wrong
//  finding can be changed). The list is every guest HyperProx knows; the choice is remembered and asked for once
//  (GET and PUT /api/plugins/<id>/guest: admin, confirmed in the page, audited). "Find it by its address again"
//  forgets the choice. Nothing else is changed by picking.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { IN_PAGE } from '@/lib/confirm-bus'
import { styles as vs } from '@/components/visual/kit'
import { choiceLabel, choiceValue, howWords, orderedChoices, parseChoice, type GuestView, type PickPlugin } from '@/lib/guest-pick'

const dim = { color: 'var(--text-dim)' } as const

export function GuestPicker({ plugin, question, onChanged, folded = false }: { plugin: PickPlugin; question: string; onChanged?: () => void; folded?: boolean }) {
  const [v, setV] = useState<GuestView | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)

  const load = useCallback(async () => {
    const r = await apiJson<{ data: GuestView }>(`/api/plugins/${plugin}/guest`)
    if (r.ok && r.body) { setV(r.body.data); setValue(cur => cur || (r.body!.data.found ? choiceValue(r.body!.data.found) : '')) }
    else setNote({ text: r.error ?? 'Could not read the list of guests.', ok: false })
  }, [plugin])
  useEffect(() => { void load() }, [load])

  const save = async (body: { vmid: number | null; cluster?: string | null }) => {
    setBusy(true); setNote(null)
    const r = await apiJson<{ data: GuestView & { message: string } }>(`/api/plugins/${plugin}/guest`, 'PUT', body, IN_PAGE)
    setBusy(false)
    if (!r.ok || !r.body) { setNote({ text: r.error ?? 'Nothing was changed.', ok: false }); return }
    setV(r.body.data); setNote({ text: r.body.data.message, ok: true })
    setValue(r.body.data.found ? choiceValue(r.body.data.found) : '')
    onChanged?.()
  }

  const picked = parseChoice(value)
  const body = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {v?.found && <p className="text-sm" style={{ margin: 0 }}>Runs in <b>{v.found.name}</b> ({v.found.type === 'lxc' ? 'container' : 'VM'} {v.found.vmid}{v.found.cluster ? `, another cluster` : ''}): <span style={dim}>{howWords(v.found.how)}</span>.</p>}
      {v && !v.found && v.why && <p className="text-sm" style={{ margin: 0, ...dim }}>{v.why}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="text-sm" htmlFor={`guest-pick-${plugin}`} style={{ fontWeight: 600 }}>{question}</label>
        <select id={`guest-pick-${plugin}`} value={value} onChange={e => setValue(e.target.value)} disabled={busy || !v} style={{ minWidth: 220, flex: 1 }}>
          <option value="">Choose from the list…</option>
          {orderedChoices(v?.choices ?? []).map(c => <option key={choiceValue(c)} value={choiceValue(c)}>{choiceLabel(c)}</option>)}
        </select>
        <button type="button" className={`${vs.btn} ${vs.btnPri}`} disabled={busy || !picked} onClick={() => picked && void save({ vmid: picked.vmid, cluster: picked.cluster })}>{busy ? 'Saving…' : 'Use this one'}</button>
        {v?.found?.how === 'picked' && <button type="button" className={vs.btn} disabled={busy} onClick={() => void save({ vmid: null })}>Find it by its address again</button>}
      </div>
      {note && <p className="text-sm" role="status" style={{ margin: 0, color: note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{note.text}</p>}
    </div>
  )
  return folded ? <details><summary style={{ cursor: 'pointer', fontSize: 13, ...dim }}>Not the right container? Change it</summary><div style={{ marginTop: 8 }}>{body}</div></details> : body
}
