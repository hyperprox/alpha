'use client'

// "Find it for me" on an add form: the cluster scan already knows where a backup server, NAS or similar runs, so the
// form offers those addresses instead of making a person type one. Read-only (the same scan as Scan for services).

import { useState } from 'react'
import { GhostButton } from '@/components/vault/ui'

interface Finding { pluginId: string; label: string; address: string; source: string }

/** An address handed over by a link (?url=...), for a form to start with. */
export function urlFromLink(): string {
  try {
    const v = new URLSearchParams(window.location.search).get('url') ?? ''
    return /^https?:\/\/[^\s]{1,200}$/.test(v) ? v : ''
  } catch { return '' }
}

export function FindServer({ pluginId, what, onPick }: { pluginId: string; what: string; onPick: (address: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<Finding[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const find = async () => {
    setBusy(true); setErr(null)
    try {
      const res = await fetch('/api/plugins/discover').then(r => r.json())
      if (!res.success) { setErr(res.error ?? 'The scan did not work.'); return }
      const list = (res.data as Finding[]).filter(f => f.pluginId === pluginId)
      setFound(list)
      if (list.length === 1) onPick(list[0].address)
    } catch { setErr('The scan did not work.') } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <GhostButton type="button" disabled={busy} onClick={() => void find()}>{busy ? 'Looking…' : `Find my ${what}`}</GhostButton>
      {err && <small style={{ color: 'var(--crit-soft)' }}>{err}</small>}
      {found && found.length === 0 && <small style={{ color: 'var(--text-muted)' }}>None found among the guests HyperProx can see. Type its address instead.</small>}
      {found?.map(f => <GhostButton key={f.address} type="button" onClick={() => onPick(f.address)}>{f.label} at {f.address}{f.source ? ` (on ${f.source})` : ''}</GhostButton>)}
    </div>
  )
}
