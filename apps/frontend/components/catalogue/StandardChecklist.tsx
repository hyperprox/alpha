'use client'

// =============================================================================
//  HyperProx — the Catalogue standard on the page
//
//  Seven points for every app: a web address, proxy host and certificate; its login in the vault; a backup; monitoring
//  with alerts; a place under the update policy; a plug-in panel; and, for media apps, a connection to your library.
//  Here it appears twice: in an install's review (what the install will do about each point, with the optional ones
//  switchable), and in an installed app's Catalogue drawer (what holds now, and a "Set this up" button for each missing
//  point, so apps that were installed before the standard can be brought up to it too).
// =============================================================================

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { IN_PAGE } from '@/lib/confirm-bus'
import { GhostButton, Notice } from '@/components/vault/ui'
import { PublishBlock, type PublishChoice } from './PublishBlock'

export type PointState = 'ok' | 'missing' | 'na' | 'unknown'
export interface StdFix { label: 'Set this up'; kind: 'action' | 'link'; href?: string; needs?: 'name' | 'login' }
export interface StdPoint { id: string; label: string; state: PointState; detail: string; fix?: StdFix; optional?: boolean }
export type PlanState = 'will' | 'later' | 'na'
export interface StdPlanItem { id: string; label: string; state: PlanState; detail: string }
export type StdChoices = { backup: boolean; monitoring: boolean; updates: boolean; plugin: boolean }
export const STD_DEFAULTS: StdChoices = { backup: true, monitoring: true, updates: true, plugin: true }
/** The points the person may switch off in the install plan. */
export const SWITCHABLE = ['backup', 'monitoring', 'updates', 'plugin'] as const

const MARK: Record<PointState, { text: string; colour: string }> = {
  ok:      { text: '✓',       colour: 'var(--good)' },
  missing: { text: 'Missing', colour: 'var(--warn)' },
  na:      { text: 'N/A',     colour: 'var(--text-dim)' },
  unknown: { text: 'Unknown', colour: 'var(--text-dim)' },
}

/** "5 of 7" from a list of points: the ones that apply, and how many of them hold. */
export function countOf(points: Array<{ state: PointState; optional?: boolean }>): { ok: number; applies: number } {
  const applies = points.filter(p => p.state !== 'na' && !p.optional)
  return { ok: applies.filter(p => p.state === 'ok').length, applies: applies.length }
}

const row = { display: 'grid', gridTemplateColumns: '64px 1fr', gap: 8, alignItems: 'start', padding: '6px 0', borderTop: '1px solid var(--border)' } as const

export function StandardList({ points, busy, onFix }: { points: StdPoint[]; busy?: string | null; onFix?: (p: StdPoint) => void }) {
  const c = countOf(points)
  return (
    <section aria-label="Catalogue standard" style={{ margin: '0 0 14px' }}>
      <h3 className="font-display" style={{ margin: '0 0 4px', fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>
        Standard · {c.ok} of {c.applies}
      </h3>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
        {points.map(p => (
          <li key={p.id} style={row}>
            <span className="font-mono" style={{ fontSize: 12, color: MARK[p.state].colour }} aria-label={p.state === 'ok' ? 'holds' : p.state === 'na' ? 'not applicable' : p.state}>{p.state === 'missing' && p.optional ? 'Optional' : MARK[p.state].text}</span>
            <span>
              <span style={{ fontSize: 13, color: 'var(--text-bright)' }}>{p.label}</span>
              <span style={{ display: 'block', fontSize: 12, lineHeight: 1.5, color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>{p.detail}</span>
              {p.state === 'missing' && p.fix && onFix && (p.fix.kind === 'link' && p.fix.href
                ? <Link href={p.fix.href} style={{ color: 'var(--accent)', minHeight: 44, display: 'inline-flex', alignItems: 'center', fontSize: 13 }}>{p.fix.label} →</Link>
                : <GhostButton type="button" onClick={() => onFix(p)} disabled={busy === p.id} aria-label={`Set up ${p.label}`}>{busy === p.id ? 'Setting up…' : p.fix.label}</GhostButton>)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The install review: what the install does about each point; the optional steps have a switch. */
export function PlanStandard({ items, choices, onChoices, disabled }: { items: StdPlanItem[]; choices: StdChoices; onChoices: (c: StdChoices) => void; disabled?: boolean }) {
  const will = items.filter(i => i.state === 'will' && i.id !== 'accelerator').length
  const applies = items.filter(i => i.state !== 'na' && i.id !== 'accelerator').length
  const word: Record<PlanState, string> = { will: '✓ Will be set up', later: 'Later', na: 'N/A' }
  return (
    <section aria-label="Catalogue standard for this install" style={{ margin: '0 0 8px' }}>
      <p className="font-mono text-[10px] uppercase tracking-[0.14em] mb-1" style={{ color: 'var(--text-muted)' }}>Standard · {will} of {applies} done by this install</p>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
        {items.map(i => {
          const key = (SWITCHABLE as readonly string[]).includes(i.id) ? (i.id as keyof StdChoices) : null
          return (
            <li key={i.id} style={row}>
              <span className="font-mono" style={{ fontSize: 11, color: i.state === 'will' ? 'var(--good)' : 'var(--text-dim)' }}>{word[i.state]}</span>
              <span>
                <span style={{ fontSize: 13, color: 'var(--text-bright)' }}>{i.label}</span>
                <span style={{ display: 'block', fontSize: 12, lineHeight: 1.5, color: 'var(--text-dim)' }}>{i.detail}</span>
                {key && i.state !== 'na' && (
                  <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12, minHeight: 32, color: 'var(--text)' }}>
                    <input type="checkbox" checked={choices[key]} disabled={disabled} onChange={e => onChoices({ ...choices, [key]: e.target.checked })} />
                    Do this step in the install
                  </label>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** An installed app's points, read now, with "Set this up" for each missing one. */
export function InstalledStandard({ recipe, vmid }: { recipe: { id: string; name: string }; vmid: number }) {
  const [points, setPoints] = useState<StdPoint[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState('')
  const [naming, setNaming] = useState(false)
  const [login, setLogin] = useState<{ user: string; password: string } | null>(null)
  const [name, setName] = useState<PublishChoice | null | undefined>(null)

  const load = useCallback(async () => {
    const r = await apiJson<{ data: { points: StdPoint[] } }>(`/api/catalogue/standard/guest/${vmid}?recipe=${encodeURIComponent(recipe.id)}`)
    if (r.ok && r.body) { setPoints(r.body.data.points); setError('') } else setError(r.status === 403 ? '' : (r.error ?? 'The standard could not be read.'))
  }, [vmid, recipe.id])
  useEffect(() => { void load() }, [load])

  const fix = async (p: StdPoint, extra: Record<string, string> = {}) => {
    setBusy(p.id); setError(''); setDone('')
    const d = await apiJson<{ data: { text: string } }>(`/api/catalogue/standard/guest/${vmid}/describe`, 'POST', { recipe: recipe.id, point: p.id })
    if (!d.ok) { setBusy(null); setError(d.error ?? 'That cannot be set up.'); return }
    // The page says exactly what will happen, then asks; the confirmed request is marked so the dialog is not shown twice.
    if (!window.confirm(`${d.body!.data.text} Go ahead?`)) { setBusy(null); return }
    const r = await apiJson<{ data: { done: string; points: StdPoint[] } }>(`/api/catalogue/standard/guest/${vmid}/fix`, 'POST', { recipe: recipe.id, point: p.id, ...extra }, IN_PAGE)
    setBusy(null)
    if (!r.ok) { setError(r.error ?? 'It could not be set up.'); void load(); return }
    setDone(r.body!.data.done); setPoints(r.body!.data.points); setNaming(false)
  }

  if (!points) return error ? <Notice kind="error">{error}</Notice> : null
  return (
    <div>
      <StandardList points={points} busy={busy} onFix={p => { if (p.fix?.needs === 'name') setNaming(true); else if (p.fix?.needs === 'login') setLogin({ user: '', password: '' }); else void fix(p) }} />
      {login && (
        <form style={{ margin: '0 0 12px', display: 'grid', gap: 8 }} onSubmit={e => { e.preventDefault(); void fix(points.find(p => p.id === 'vault')!, { user: login.user, password: login.password }).then(() => setLogin(null)) }}>
          <label style={{ fontSize: 12 }}>User name<input style={{ display: 'block', width: '100%' }} value={login.user} autoComplete="off" onChange={e => setLogin({ ...login, user: e.target.value })} /></label>
          <label style={{ fontSize: 12 }}>Password<input style={{ display: 'block', width: '100%' }} type="password" value={login.password} autoComplete="new-password" onChange={e => setLogin({ ...login, password: e.target.value })} /></label>
          <GhostButton type="submit" disabled={!login.user || !login.password || busy === 'vault'}>{busy === 'vault' ? 'Saving…' : 'Keep it in the vault'}</GhostButton>
        </form>
      )}
      {naming && (
        <div style={{ margin: '0 0 12px' }}>
          <PublishBlock appName={recipe.name} onChange={setName} />
          <GhostButton type="button" disabled={!name || busy === 'address'} onClick={() => name && void fix(points.find(p => p.id === 'address')!, { zone: name.zone, name: name.name, instanceId: name.instanceId })}>
            {busy === 'address' ? 'Setting up…' : 'Make this name'}
          </GhostButton>
        </div>
      )}
      {done && <Notice kind="info">{done}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  )
}
