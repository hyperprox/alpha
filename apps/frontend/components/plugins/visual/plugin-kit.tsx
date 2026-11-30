'use client'

// =============================================================================
//  HyperProx — plug-in page parts: the switcher bar, plug-in icons and the
//  folded-away Details section. Built on the general visual kit.
// =============================================================================

import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { Icon, styles as s } from '@/components/visual/kit'
import { isNotConfigured } from '@/lib/plugin-status'

/** Which icon a plug-in id gets in the switcher and the HUD. */
export const PLUGIN_ICON: Record<string, string> = {
  'home-assistant': 'home', plex: 'play', arrstack: 'arr', unmanic: 'encode', mikrotik: 'router', meshcentral: 'mesh',
  qnap: 'storage', pbs: 'lock', asus: 'router', nextcloud: 'cloud', homepage: 'home', haproxy: 'proxy', nginx: 'proxy', caddy: 'lock', envoy: 'mesh', pihole: 'lock', adguard: 'lock', '3proxy': 'proxy', k3s: 'mesh', 'apt-cacher-ng': 'arr', immich: 'cloud', openwebui: 'cloud',  ollama: "cloud", lldap: 'lock', authelia: 'lock', authentik: 'lock',
}

// ── plug-in switcher ─────────────────────────────────────────────────────────

interface SwitchItem { id: string; name: string; tone: 'good' | 'warn' | 'bad' | 'unknown' }
let switchCache: { at: number; items: SwitchItem[] } | null = null
/** Dots are kept this long (and across a full page reload, for this tab), so moving between plug-in pages reads no device again. */
const SWITCH_TTL = 5 * 60_000
const SWITCH_KEY = 'hpx-plugin-switcher'

/** A red dot means the plug-in answered and something is wrong; a slow or missing answer is "not checked". */
export function toneOfReading(data: { ok?: boolean; tone?: string; error?: string; code?: string } | null | undefined): SwitchItem['tone'] {
  if (!data) return 'unknown'
  if (data.ok) return (data.tone === 'warn' || data.tone === 'bad' ? data.tone : 'good')
  if (isNotConfigured(data.error, data.code)) return 'unknown'
  if (/time(d)? ?out|abort|too long|did not answer in time|busy|try again/i.test(data.error ?? '')) return 'unknown'
  return 'bad'
}
function readSwitchCache(): { at: number; items: SwitchItem[] } | null {
  if (switchCache) return switchCache
  try {
    const v = JSON.parse(sessionStorage.getItem(SWITCH_KEY) ?? 'null')
    if (v && typeof v.at === 'number' && Array.isArray(v.items)) return (switchCache = v)
  } catch { /* no storage: read afresh */ }
  return null
}
const TONE_WORD = { good: 'healthy', warn: 'needs a look', bad: 'not working', unknown: 'not checked yet' }

/**
 * The bar of plug-ins across the top of each plug-in page, with a health dot each. Read once every five minutes at most, never in a hidden tab:
 * each dot is one plug-in's tile reading, and a router's costs a connection-table read.
 */
export function PluginSwitcher({ current }: { current: string }) {
  const [items, setItems] = useState<SwitchItem[]>([])
  useEffect(() => {
    let cancelled = false
    const cached = readSwitchCache()
    if (cached && Date.now() - cached.at < SWITCH_TTL) { setItems(cached.items); return }
    if (document.hidden) { if (cached) setItems(cached.items); return }
    ;(async () => {
      try {
        const list = await fetch('/api/plugins').then(r => r.json())
        if (!list?.success) return
        const shown = (list.data as any[]).filter(p => p.configured && p.hasDetail)
        const base: SwitchItem[] = shown.map(p => ({ id: p.id, name: p.name, tone: 'unknown' }))
        if (!cancelled) setItems(base)
        const toned = await Promise.all(shown.map(async (p): Promise<SwitchItem> => {
          try {
            const d = await fetch(`/api/plugins/${p.id}/data`).then(r => r.json())
            const data = d?.data ?? {}
            return { id: p.id, name: p.name, tone: toneOfReading(data) }
          } catch { return { id: p.id, name: p.name, tone: 'unknown' } }
        }))
        switchCache = { at: Date.now(), items: toned }
        try { sessionStorage.setItem(SWITCH_KEY, JSON.stringify(switchCache)) } catch { /* nothing kept */ }
        if (!cancelled) setItems(toned)
      } catch { /* the switcher is a convenience; the page works without it */ }
    })()
    return () => { cancelled = true }
  }, [])
  if (!items.length) return null
  return (
    <nav className={s.switcher} aria-label="Plug-ins">
      {items.map(p => (
        <Link key={p.id} href={`/plugins/${p.id}`} aria-current={p.id === current ? 'page' : undefined} title={`${p.name}: ${TONE_WORD[p.tone]}`}>
          <Icon name={PLUGIN_ICON[p.id] ?? 'plugin'} />{p.name}
          <i className={s.hdot} data-tone={p.tone} aria-hidden /><span className={s.srOnly}>, {TONE_WORD[p.tone]}</span>
        </Link>
      ))}
    </nav>
  )
}

/** The old stat tiles and tables, folded away at the bottom of a page. */
export function DetailsSection({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <details className={s.panel}>
      <summary className={s.panelTitle} style={{ cursor: 'pointer', margin: 0, minHeight: 32, alignItems: 'center' }}>
        Details{count !== undefined && <small> {count} table{count === 1 ? '' : 's'} · every row</small>}
      </summary>
      <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>{children}</div>
    </details>
  )
}

// ── read time and "not set up" for the plug-in pages that read one app ──────

/** "read just now", "read 3 min ago", "read 2 h ago" (always from the clock passed in, so tests can fix it). */
export function readAgoWord(at: number, now: number): string {
  const m = Math.floor(Math.max(0, now - at) / 60_000)
  if (m < 1) return 'read just now'
  if (m < 60) return `read ${m} min ago`
  return `read ${Math.floor(m / 60)} h ago`
}

/** "Read 2 min ago" with a Refresh button; the words move on their own every 30 s. For a page's header actions. */
export function ReadBar({ readAt, loading, onRefresh }: { readAt: number | null; loading: boolean; onRefresh: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      {readAt !== null && <small style={{ color: 'var(--text-dimmer)' }} role="status">{readAgoWord(readAt, now)}</small>}
      <button type="button" className={s.btn} onClick={onRefresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
    </span>
  )
}

/** Whether a plug-in is set up, from the plug-in list (null until read). One small read when the page opens. */
export function useSetupState(id: string): { configured: boolean | null; needs: string | null; hasSettings: boolean } {
  const [st, setSt] = useState<{ configured: boolean | null; needs: string | null; hasSettings: boolean }>({ configured: null, needs: null, hasSettings: false })
  useEffect(() => {
    let off = false
    fetch('/api/plugins').then(r => r.json()).then(j => {
      const p = (j?.data as any[] | undefined)?.find(x => x.id === id)
      if (!off && p) setSt({ configured: !!p.configured, needs: p.needs ?? null, hasSettings: Array.isArray(p.settings) && p.settings.length > 0 })
    }).catch(() => { /* unknown: the page shows its own read error */ })
    return () => { off = true }
  }, [id])
  return st
}

/**
 * What a plug-in page shows when the plug-in is not set up: what it needs, and the way to set it up (its settings when
 * it has any, else the Catalogue recipe or the page named), never a red error.
 */
export function NotSetUp({ name, needs, installHref, installLabel, id, hasSettings }: {
  name: string; needs: string | null; installHref?: string; installLabel?: string; id: string; hasSettings: boolean
}) {
  return (
    <div className="rounded-lg border px-5 py-4" role="status" style={{ borderColor: 'var(--border-strong)', background: 'var(--surface)' }}>
      <p className="font-mono text-[11px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>not set up</p>
      <p className="mt-1.5 text-sm" style={{ color: 'var(--text-soft)' }}>{name} is not connected yet{needs ? `: it needs ${needs}` : ''}.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {hasSettings && <Link href={`/plugins?settings=${encodeURIComponent(id)}`} className={`${s.btn} ${s.btnPri}`} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Set it up</Link>}
        {installHref && <Link href={installHref} className={`${s.btn}${hasSettings ? '' : ` ${s.btnPri}`}`} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>{installLabel ?? 'Install it'}</Link>}
        <Link href="/plugins" className={s.btn} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>All plug-ins</Link>
      </div>
    </div>
  )
}
