'use client'

// =============================================================================
//  Settings → Audit log
//  The last 200 things people and API tokens did through HyperProx: when, who,
//  what, on what, and how it went. Read-only. Owners and admins only; the API
//  checks it too (GET /api/audit). Rows carry names, ids, counts and outcomes,
//  never a value that looks like a secret.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson, atLeast } from '@/lib/api'
import { useReconnected, useSession } from '@/lib/session'
import { ErrorNotice } from '@/components/layout/ErrorNotice'
import { GhostButton, INPUT, LABEL, Notice } from '@/components/vault/ui'
import { HudHeader, Page, Panel, Pill, styles as ks, type StatChip } from '@/components/visual/kit'
import { exact, inWords } from '../when'

interface Entry {
  id: string
  at: string
  by: string | null
  tokenName: string | null
  action: string
  resource: string
  result: 'ok' | 'failed' | ''
  details: Record<string, unknown>
}
interface Page200 { entries: Entry[]; people: string[]; readAt: string; scanned: number }

/** Details as short "name: value" words for the row; values are already scrubbed by the API. */
function detailWords(d: Record<string, unknown>): string {
  return Object.entries(d)
    .filter(([k]) => k !== 'by' && k !== 'tokenName')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join(' · ')
}

export default function AuditPage() {
  const { role } = useSession()
  const canUse = atLeast(role, 'admin')
  const [data, setData] = useState<Page200 | null>(null)
  const [who, setWho] = useState('')
  const [error, setError] = useState('')
  const [ref, setRef] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (person: string) => {
    setBusy(true)
    const q = person ? `?who=${encodeURIComponent(person)}` : ''
    const r = await apiJson<{ data: Page200 }>(`/api/audit${q}`)
    setBusy(false)
    if (!r.ok || !r.body?.data) { setError(`Couldn't read the audit log: ${r.error ?? 'the server did not answer.'}`); setRef(r.requestId); return }
    setError(''); setRef(undefined)
    // Keep the full list of people when a filter is on: the choice would otherwise shrink to the one picked.
    setData(prev => ({ ...r.body!.data, people: person && prev ? prev.people : r.body!.data.people }))
  }, [])

  useEffect(() => { if (role === undefined || canUse) void load(who) }, [load, who, role, canUse])
  useReconnected(() => { if (role === undefined || canUse) void load(who) })

  if (role && !canUse) {
    return (
      <Page>
        <Panel title="Audit log"><Notice kind="info">Only owners and admins can read the audit log.</Notice></Panel>
      </Page>
    )
  }

  const rows = data?.entries ?? []
  const failed = rows.filter(r => r.result === 'failed').length
  const chips: StatChip[] = [
    { label: 'shown', value: data ? rows.length : '…', tone: 'accent' },
    { label: 'failed', value: data ? failed : '…', tone: failed ? 'warn' : undefined },
    { label: 'newest', value: data ? (rows[0] ? (inWords(rows[0].at) ?? '—') : 'none yet') : '…' },
    { label: 'read', value: data ? new Date(data.readAt).toLocaleTimeString() : '…' },
  ]

  return (
    <Page>
      <HudHeader level={2} label="Audit log overview" icon="check"
        eyebrow={<><Link href="/settings" style={{ color: 'inherit' }}>&larr; Settings</Link> · Audit log</>}
        title={data === null ? (error ? 'Audit log' : 'Reading the audit log...') : rows.length === 0 ? 'Nothing recorded yet' : `Last ${rows.length} recorded action${rows.length === 1 ? '' : 's'}`}
        chips={chips}
        intro={<p className="text-sm max-w-3xl" style={{ margin: 0, color: 'var(--text-soft)' }}>
          What HyperProx recorded about who did what: changes to people, tokens, secrets and settings, and each time a stored
          login was used. Newest first. Times are your local time. Values such as passwords and tokens are never recorded.
        </p>} />

      {error && <ErrorNotice message={error} reference={ref}><GhostButton onClick={() => void load(who)}>Try again</GhostButton></ErrorNotice>}

      <Panel title="Recorded actions" sub={data ? `read ${new Date(data.readAt).toLocaleString()}` : undefined}>
        <div className="flex flex-wrap items-end gap-3" style={{ marginBottom: 12 }}>
          <div style={{ minWidth: 240, flex: '0 1 320px' }}>
            <label htmlFor="audit-who" style={LABEL}>Show one person or token</label>
            <select id="audit-who" value={who} onChange={e => setWho(e.target.value)} style={{ ...INPUT, cursor: 'pointer' }}>
              <option value="">Everyone</option>
              {(data?.people ?? []).map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <GhostButton onClick={() => void load(who)} disabled={busy}>{busy ? 'Reading...' : 'Read again'}</GhostButton>
        </div>
        {data === null && !error ? (
          <p className={`${ks.empty} animate-pulse`}>Reading the audit log...</p>
        ) : data === null ? (
          <p className={ks.empty}>The audit log is not available right now.</p>
        ) : rows.length === 0 ? (
          <Notice kind="info">{who ? 'Nothing recorded for that person in the recent rows.' : 'Nothing has been recorded yet.'}</Notice>
        ) : (
          <div className={ks.tableWrap}>
            <table className={ks.table}>
              <thead>
                <tr><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Result</th><th>Details</th></tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap" title={inWords(r.at) ?? undefined} style={{ color: 'var(--text-soft)' }}>{exact(r.at)}</td>
                    <td className="break-all" style={{ color: 'var(--text-bright)' }}>
                      {r.by ?? '—'}{r.tokenName ? <span style={{ color: 'var(--text-muted)' }}> (API token {r.tokenName})</span> : null}
                    </td>
                    <td className="break-all" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-bright)' }}>{r.action}</td>
                    <td className="break-all" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-soft)' }}>{r.resource}</td>
                    <td>{r.result === 'failed' ? <Pill tone="warn">failed</Pill> : r.result === 'ok' ? <Pill tone="good">ok</Pill> : <span style={{ color: 'var(--text-muted)' }}>recorded</span>}</td>
                    <td className="break-words" style={{ color: 'var(--text-muted)', fontSize: 12 }}>{detailWords(r.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs" style={{ margin: '12px 0 0', color: 'var(--text-muted)' }}>
          Shows the newest 200 rows{data ? ` of the last ${data.scanned} read` : ''}. It is read-only: nothing here can be changed or deleted.
        </p>
      </Panel>
    </Page>
  )
}
