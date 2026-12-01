'use client'

// =============================================================================
//  HyperProx — terminal access to a remote server's node
//
//  Says plainly what setting up does (one labelled line added to that node's root authorized_keys) and what removing
//  does (takes exactly that line out). The one-time login is only for a server HyperProx holds no login for; it is
//  sent once and never kept.
// =============================================================================

import { useState } from 'react'
import { apiJson } from '@/lib/api'
import { styles } from '@/components/visual/kit'

const PANEL = { background: 'linear-gradient(135deg, var(--surface), var(--surface-hi))', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow), 0 0 40px -18px var(--accent)' }
const FIELD = { background: 'var(--ground-deep)', borderColor: 'var(--border-strong)', color: 'var(--text-bright)' }

export interface RemoteAccessTarget { clusterId: string; clusterName: string; node: string; mode: 'setup' | 'remove' }

export function RemoteAccessDialog({ target, onDone, onClose }: { target: RemoteAccessTarget; onDone: (message: string) => void; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [manual, setManual] = useState<string | null>(null)
  const setup = target.mode === 'setup'
  const url = `/api/clusters/${encodeURIComponent(target.clusterId)}/deck/${encodeURIComponent(target.node)}`

  const run = async (forgetLocal = false) => {
    setBusy(true); setErr(null)
    const r = setup
      ? await apiJson(url, 'POST', password ? { login: { username: 'root', password } } : {})
      : await apiJson(url, 'DELETE', { forgetLocal })
    setBusy(false)
    if (r.ok) {
      onDone(setup ? (r.body?.data?.words ?? `Terminal access set up for ${target.node}.`) : `Terminal access removed from ${target.node}.`)
      return
    }
    setErr(r.error ?? 'That did not work.')
    if (!setup && /Forget anyway/.test(r.error ?? '')) setManual('forget')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[14vh]" style={{ background: 'color-mix(in srgb, var(--ground-deep) 75%, transparent)' }}
      onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div role="dialog" aria-label={setup ? 'Set up terminal access' : 'Remove terminal access'} className="w-full max-w-md rounded-xl border p-5" style={PANEL}>
        <h2 className="text-[16px]" style={{ color: 'var(--text-bright)' }}>{setup ? 'Set up terminal access' : 'Remove terminal access'}</h2>
        <p className="mt-1 text-[13px]" style={{ color: 'var(--text-muted)' }}>{target.clusterName} / {target.node}</p>

        {setup ? (
          <>
            <p className="mt-3 text-[13px]" style={{ color: 'var(--text)' }}>
              This adds HyperProx&apos;s own key to that server&apos;s root <code>authorized_keys</code>, as one line labelled <code>hyperprox-deck:…</code>.
              HyperProx made the key for this node alone and keeps it in its vault. It signs in once to prove the key works. You can take the line out again at any time with Remove access.
            </p>
            <label className="mt-3 block text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Root password for that node (only if HyperProx holds no login for it; used once, never saved)
              <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="off"
                className="mt-1 h-10 w-full rounded-md border px-3 font-mono text-[13px] outline-none" style={FIELD} />
            </label>
          </>
        ) : (
          <p className="mt-3 text-[13px]" style={{ color: 'var(--text)' }}>
            This takes exactly HyperProx&apos;s line out of root&apos;s <code>authorized_keys</code> on that node and deletes the key from the vault. Terminals to that node and its guests stop working until you set access up again.
          </p>
        )}

        {err && <p role="alert" className="mt-3 text-[13px]" style={{ color: 'var(--crit-soft, var(--crit))', overflowWrap: 'anywhere' }}>{err}</p>}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button className={styles.btn} onClick={onClose} disabled={busy}>Cancel</button>
          {manual && <button className={styles.btn} onClick={() => run(true)} disabled={busy}>Forget anyway</button>}
          <button className={`${styles.btn} ${styles.btnPri}`} onClick={() => run()} disabled={busy}>
            {busy ? 'Working…' : setup ? 'Set up access' : 'Remove access'}
          </button>
        </div>
      </div>
    </div>
  )
}
