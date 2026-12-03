'use client'

// =============================================================================
//  HyperProx — Plex.tv identity card (the Plex page, and the Home Assistant Health tab)
//
//  Plex page: is plex.tv's record of the server right? When it is not, the Plex website cannot see the server while
//  apps that remember its address keep working, so nothing looks broken. The button "Re-register with Plex.tv" restarts
//  Plex and checks again. The dialog first says who is watching, and offers to wait until nobody is.
//  Home Assistant Health tab: when Home Assistant's Plex integration wrote the bad record, "Repair Plex link" removes that
//  integration entry, runs the same restart, and says the one step left for a person (adding Plex again is a sign-in).
//  The API (routes/plex-identity.ts) holds every rule; this only asks, and always confirms in this dialog first.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson, atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { GhostButton, Modal, Notice, PrimaryButton } from '@/components/vault/ui'
import { homeCard, jobText, plexCard, watchingText, type IdentityData } from '@/lib/plex-identity'

const API = '/api/plugins/plex/identity'

function useIdentity() {
  const [d, setD] = useState<IdentityData | null>(null)
  const load = useCallback(async (fresh = false) => {
    const r = await apiJson<{ data: IdentityData }>(`${API}${fresh ? '?refresh=1' : ''}`)
    if (r.ok && r.body?.data) setD(r.body.data)
  }, [])
  useEffect(() => { void load() }, [load])
  const active = !!d?.job && d.job.phase !== 'done'
  // Every minute normally; every 4 seconds while a fix is running.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void load(active) }, active ? 4_000 : 60_000)
    return () => clearInterval(t)
  }, [load, active])
  return { d, load, active }
}

const box = (c: string): React.CSSProperties => ({ border: `1px solid color-mix(in srgb, ${c} 45%, transparent)`, background: 'var(--ground-deep)', borderRadius: 12, padding: 14 })

export function PlexIdentityCard({ home = false }: { home?: boolean }) {
  const { role } = useSession()
  const { d, load, active } = useIdentity()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const run = async (mode: 'now' | 'idle') => {
    setBusy(true); setErr(null); setNote(null)
    // The dialog above already said what will happen and who is watching: that is the confirmation the API asks for.
    const r = await apiJson<{ data: { nextStep?: string; removed?: string[] } }>(`${API}/${home ? 'ha-repair' : 'reregister'}`, 'POST', { mode }, IN_PAGE)
    setBusy(false)
    if (!r.ok) { setErr(r.error ?? 'That did not work.'); return }
    setOpen(false); setNote(home ? `Removed from Home Assistant: ${(r.body?.data.removed ?? []).join(', ')}. ${r.body?.data.nextStep ?? ''}` : null)
    void load(true)
  }
  const cancel = async () => { await apiJson(`${API}/cancel`, 'POST', {}); void load(true) }

  const progress = jobText(d?.job ?? null)
  const jobBox = progress && (
    <p role="status" className="text-[13px]" style={{ color: 'var(--text-dim)' }}>
      {progress}{' '}
      {d?.job?.phase === 'waiting-idle' && atLeast(role, 'operator') && <button type="button" className="underline" style={{ color: 'var(--accent)' }} onClick={() => void cancel()}>Cancel</button>}
    </p>
  )

  const dialog = (title: string, what: string, bothWays: boolean) => open && (
    <Modal title={title} onClose={() => setOpen(false)} footer={<>
      <GhostButton type="button" onClick={() => setOpen(false)}>Cancel</GhostButton>
      <GhostButton type="button" disabled={busy} onClick={() => void run('idle')}>Restart when nobody is watching</GhostButton>
      <PrimaryButton type="button" disabled={busy} onClick={() => void run('now')}>{busy ? 'Working…' : 'Restart now'}</PrimaryButton>
    </>}>
      <div className="space-y-3 text-sm">
        <p>{what}</p>
        <p style={{ color: d?.watching?.count ? 'var(--warn-2)' : 'var(--text-soft)' }}>{watchingText(d?.watching ?? null)}</p>
        {bothWays && <p style={{ color: 'var(--text-dim)' }}>"When nobody is watching" checks every 30 seconds and gives up after 6 hours. Nothing is restarted until you choose one of the two.</p>}
        {err && <Notice kind="error">{err}</Notice>}
      </div>
    </Modal>
  )

  if (!home) {
    const c = plexCard(d)
    if (c.kind === 'hidden') return null
    if (c.kind === 'ok') return <p className="text-[12px]" style={{ color: 'var(--text-dim)' }} data-testid="plex-identity-ok">Plex.tv identity: {c.text}</p>
    if (c.kind === 'unknown') return <p className="text-[12px]" style={{ color: 'var(--text-dim)' }}>Plex.tv identity: {c.text}</p>
    return (
      <section role="alert" aria-label="Plex.tv identity" style={box('var(--crit)')} data-testid="plex-identity-problem">
        <h3 className="font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--crit)' }}>Plex.tv identity</h3>
        <p className="mt-1 text-[14px]">{c.text}</p>
        {c.details.map(x => <p key={x} className="text-[12px]" style={{ color: 'var(--text-dim)' }}>{x}</p>)}
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-dim)' }}>Apps that remember your server's address keep working, so this is easy to miss.</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {atLeast(role, 'operator') && !active && <PrimaryButton type="button" onClick={() => { setErr(null); void load(true); setOpen(true) }}>Re-register with Plex.tv</PrimaryButton>}
          {atLeast(role, 'operator') && <button type="button" className="text-[12px] underline" style={{ color: 'var(--accent)' }} onClick={() => void load(true)}>Check again</button>}
          {d?.check?.homeAssistantClash && <a className="text-[12px] underline" style={{ color: 'var(--accent)' }} href="/plugins/home-assistant">Home Assistant wrote this record: repair it there</a>}
        </div>
        {jobBox}
        {dialog('Re-register with Plex.tv', 'Plex is restarted so it writes its own plex.tv record again, then HyperProx checks the record after about a minute.', true)}
      </section>
    )
  }

  const h = homeCard(d)
  if (h.kind === 'hidden') return null
  if (h.kind === 'ok') return <p className="text-[12px]" style={{ color: 'var(--text-dim)' }}>Plex integration identity clash: none. {h.text}</p>
  return (
    <section role="alert" aria-label="Plex integration identity clash" style={box('var(--crit)')} data-testid="plex-clash-problem">
      <h3 className="font-mono text-[11px] uppercase tracking-widest" style={{ color: 'var(--crit)' }}>Plex integration identity clash</h3>
      <p className="mt-1 text-[14px]">{h.text}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {atLeast(role, 'admin') && h.canRepair && !active && <PrimaryButton type="button" onClick={() => { setErr(null); void load(true); setOpen(true) }}>Repair Plex link</PrimaryButton>}
        {!atLeast(role, 'admin') && <span className="text-[12px]" style={{ color: 'var(--text-dim)' }}>An administrator can repair this.</span>}
      </div>
      {jobBox}
      {note && <p role="status" className="mt-2 text-[13px]">{note}</p>}
      {dialog('Repair Plex link', `Home Assistant's Plex entry ${h.entries.map(e => `"${e}"`).join(', ')} is removed from Home Assistant, then Plex is restarted so it registers with plex.tv again. ${h.nextStep}`, true)}
    </section>
  )
}
