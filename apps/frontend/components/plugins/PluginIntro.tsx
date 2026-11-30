'use client'

// The top of a plug-in's own page: what it does, in a sentence or two, from the plug-in's own `about` field.
// Open the first time; "Got it" folds it to a one-line "What does this do?" and it stays folded for that plug-in.

import { useEffect, useState } from 'react'
import { Page } from '@/components/visual/kit'

const key = (id: string) => `hx.plugin-intro.${id}`
const cache = new Map<string, string | null>()

export function PluginIntro({ id }: { id: string }) {
  const [about, setAbout] = useState<string | null | undefined>(cache.get(id))
  const [open, setOpen] = useState(true)
  useEffect(() => {
    try { if (localStorage.getItem(key(id)) === 'folded') setOpen(false) } catch { /* private window: stays open */ }
    if (cache.has(id)) return
    let live = true
    fetch('/api/plugins').then(r => r.json()).then(r => {
      const rows: Array<{ id: string; about?: string }> = r?.data ?? []
      for (const p of rows) cache.set(p.id, p.about ?? null)
      if (live) setAbout(cache.get(id) ?? null)
    }).catch(() => { if (live) setAbout(null) })
    return () => { live = false }
  }, [id])
  if (!about) return null
  const set = (v: boolean) => { setOpen(v); try { localStorage.setItem(key(id), v ? 'open' : 'folded') } catch { /* ignore */ } }
  return <Page className="!pb-0">{open ? (
    <div role="note" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border px-3 py-2 text-sm"
         style={{ background: 'var(--surface-notice)', borderColor: 'var(--border-soft)', color: 'var(--text-soft)' }}>
      <span className="min-w-0 flex-1" style={{ lineHeight: 1.5 }}>{about}</span>
      <button type="button" onClick={() => set(false)} className="underline-offset-2 hover:underline" style={{ color: 'var(--text-muted)', minHeight: 44 }}>Got it</button>
    </div>
  ) : (
    <button type="button" onClick={() => set(true)} className="mb-3 text-xs underline-offset-2 hover:underline" style={{ color: 'var(--text-muted)', minHeight: 32 }}>What does this do?</button>
  )}</Page>
}
