// Warnings the owner accepted (GET /api/accepted-warnings): shown greyed, not counted. Accepting is confirmed on the
// page by the shared confirm dialog (the API asks for it), so the hook only sends the request and re-reads.
import { useCallback, useEffect, useState } from 'react'
import { apiJson } from './api'

export type Accepted = Record<string, { by: string; at?: string }>

export function useAcceptedWarnings() {
  const [accepted, setAccepted] = useState<Accepted | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(async () => {
    const r = await apiJson<{ data: Accepted }>('/api/accepted-warnings')
    if (r.ok && r.body?.data) { setAccepted(r.body.data); setError(null) } else { setAccepted(prev => prev ?? {}); setError(r.error ?? 'The accepted warnings could not be read.') }
  }, [])
  useEffect(() => { void load() }, [load])
  const change = useCallback(async (code: string, on: boolean) => {
    setBusy(code); setError(null)
    const r = await apiJson(`/api/accepted-warnings/${encodeURIComponent(code)}`, on ? 'PUT' : 'DELETE')
    setBusy(null)
    if (r.ok) await load()
    else if (r.code !== 'confirm_cancelled') setError(r.error ?? 'That could not be saved.')
  }, [load])
  return { accepted, error, busy, accept: (c: string) => change(c, true), unaccept: (c: string) => change(c, false) }
}
