'use client'

// =============================================================================
//  HyperProx — the Catalogue's list: compact rows under category headings, details in a drawer
//
//  A row is the name, the category, one line about it, its state, what a fresh install is given in one mono line,
//  and the Install / Open button. Everything else (the full description, notes, first login, where it runs) is in the
//  drawer that opens on the row. Installing still goes through the same wizard; this only changes how the list reads.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { PopPanel } from '@/components/Popover'
import { alpha } from '@/lib/theme'
import { Pill, styles } from '@/components/visual/kit'
import { groupByCategory, matchesFilter, requirementsLine } from './browse'
import type { WizardRecipe } from './InstallWizard'
import { AppUpdates } from './AppUpdates'
import { InstalledStandard } from './StandardChecklist'
import Link from 'next/link'
import { allLinks, cardSummary, pluginHref, quickLinks, type AppInfo } from './app-info'

/** "12 Nov 2026" from the stored time, or the stored text when it is not a date. */
function fmtInstalled(s: string): string {
  const d = new Date(s)
  return isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export interface BrowseRecipe extends WizardRecipe { installedAt: string | null }
export interface BrowseRunning {
  guest: { vmid: number; name: string; node: string; type: 'lxc' | 'qemu' } | null
  target: string; publicUrl: string | null; domains: string[]; version: string | null; service?: string; url?: string
}

const DOT = ' · '
const sizeText = (x: { cores: number; memoryMb: number; diskGb: number }) => `${x.cores} ${x.cores === 1 ? 'core' : 'cores'}${DOT}${x.memoryMb >= 1024 && x.memoryMb % 1024 === 0 ? `${x.memoryMb / 1024} GB` : `${x.memoryMb} MB`} RAM${DOT}${x.diskGb} GB disk`

const openUrl = (x: BrowseRunning) => x.publicUrl ?? x.url ?? (x.target ? `http://${x.target}` : null)

export function RecipeBrowser(p: {
  recipes: BrowseRecipe[]; running: Record<string, BrowseRunning[]> | null
  detectState: 'loading' | 'ready' | 'unavailable'
  filter: string; onFilter: (f: string) => void
  /** Already filtered by the search box. */
  shown: BrowseRecipe[]
  categoryLabel: (r: BrowseRecipe) => string
  where: (x: BrowseRunning) => string
  canInstall: boolean; installing: boolean
  onInstall: (r: BrowseRecipe) => void
  /** Rendered beside the Install button (the Catalogue's Request a plug-in). */
  extra?: (r: BrowseRecipe) => React.ReactNode
}) {
  const [open, setOpen] = useState<string | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const lastFocus = useRef<HTMLElement | null>(null)
  const hereOf = (r: BrowseRecipe) => p.running?.[r.id] ?? []
  const isHere = (r: BrowseRecipe) => hereOf(r).length > 0 || !!r.installedAt || !!r.builtIn
  const state = (r: BrowseRecipe) => r.builtIn ? 'Built in' : hereOf(r).length ? 'Running' : r.installedAt ? 'Installed, not seen running now' : p.detectState === 'loading' ? 'Looking…' : 'Not installed'

  const cats = [...new Set(p.recipes.map(r => r.category))]
  const chips: Array<{ id: string; label: string; n: number }> = [
    { id: 'all', label: 'All', n: p.recipes.length },
    { id: 'installed', label: 'Installed', n: p.recipes.filter(isHere).length },
    ...cats.map(c => { const first = p.recipes.find(r => r.category === c)!; return { id: c, label: p.categoryLabel(first), n: p.recipes.filter(r => r.category === c).length } }),
  ]
  const rows = p.shown.filter(r => matchesFilter(r, p.filter, isHere(r)))
  const groups = groupByCategory(rows, p.categoryLabel)
  const current = open ? p.recipes.find(r => r.id === open) ?? null : null

  useEffect(() => {
    if (!current) return
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null) }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); lastFocus.current?.focus() }
  }, [current])

  /** Something HyperProx already includes: an Open button to its own page, and a separate copy tucked under the menu. */
  const builtInAct = (r: BrowseRecipe) => (
    <>
      <Link href={r.builtIn!.href} onClick={e => e.stopPropagation()} className={`${styles.btn} ${styles.btnPri}`}
        style={{ minHeight: 44, minWidth: 96, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }} aria-label={`Open ${r.name} in HyperProx`}>Open</Link>
      <BuiltInMore r={r} canInstall={p.canInstall} installing={p.installing} onInstall={p.onInstall} />
    </>
  )

  const act = (r: BrowseRecipe) => r.builtIn ? builtInAct(r) : (
    <button type="button" onClick={e => { e.stopPropagation(); p.onInstall(r) }} disabled={!p.canInstall || p.installing}
      className={`${styles.btn} ${isHere(r) ? '' : styles.btnPri}`}
      title={!p.canInstall ? 'Installing needs a node login. Add one under Node logins above.' : p.installing ? 'Another install is running. Wait for it to finish.' : undefined}
      style={{ minHeight: 44, minWidth: 96, ...(isHere(r) ? { color: 'var(--accent)', borderColor: 'var(--accent)' } : {}) }}
      aria-label={`${isHere(r) ? 'Install another' : 'Install'} ${r.name}`}>
      {isHere(r) ? 'Install another…' : 'Install…'}
    </button>
  )

  return (
    <div>
      <style>{`
        .cat-row{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding:8px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface);min-height:60px}
        .cat-row:hover{border-color:var(--accent)}
        .cat-row .cat-req{grid-column:2;display:flex;flex-wrap:wrap;gap:2px 0;font-size:11px;color:var(--text-dim)}
        .cat-req>span{white-space:nowrap}
        .cat-req>span+span::before{content:'·';margin:0 8px}
        .cat-row .cat-act{grid-row:1 / span 2;grid-column:3;display:flex;align-items:center;gap:8px}
        .cat-list{display:grid;gap:6px;grid-template-columns:1fr}
        @media (min-width:1100px){.cat-list{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media (max-width:640px){.cat-req{gap:2px 12px}.cat-req>span+span::before{content:none;margin:0}.cat-row{grid-template-columns:44px minmax(0,1fr)}.cat-row .cat-act{grid-row:auto;grid-column:1 / -1;justify-content:flex-end}.cat-row .cat-act button{flex:1}}
        .cat-main{all:unset;cursor:pointer;display:block;grid-column:2;min-width:0;box-sizing:border-box}
        .cat-link{color:var(--accent);text-decoration:underline;display:inline-block;padding:4px 2px}
        .cat-main:focus-visible .cat-name{outline:2px solid var(--accent);outline-offset:2px}
      `}</style>

      {!p.canInstall && (
        <p role="status" className={styles.callout} style={{ marginBottom: 14 }}>
          Install buttons are off until a node login is saved. Add one under Node logins above.
        </p>
      )}

      <div role="group" aria-label="Filter by category" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        {chips.map(c => (
          <button key={c.id} type="button" onClick={() => p.onFilter(c.id)} aria-pressed={p.filter === c.id}
            className={`${styles.btn} ${p.filter === c.id ? styles.btnPri : ''}`} style={{ minHeight: 44, padding: '4px 14px' }}>
            {c.label} <span className="font-mono" style={{ fontSize: 11, opacity: 0.75 }}>{c.n}</span>
          </button>
        ))}
      </div>

      {rows.length === 0 && <p style={{ fontSize: 13, color: 'var(--text-dim)' }}>
        {p.filter === 'installed' ? 'Nothing found running yet. Press Look again, or install something below.' : 'Nothing here. Try another category, or clear the search.'}
      </p>}

      {groups.map(g => (
        <section key={g.category} aria-label={g.label} style={{ marginBottom: 18 }}>
          {p.filter === 'all' && (
            <h2 className="font-display" style={{ margin: '0 0 8px', fontSize: 15, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>
              {g.label} <span className="font-mono" style={{ fontSize: 11 }}>{g.items.length}</span>
            </h2>
          )}
          <ul className="cat-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {g.items.map(r => {
              const here = isHere(r)
              return (
                <li key={r.id} className="cat-row" style={here ? { borderColor: alpha('var(--good)', 40) } : undefined}>
                  <span aria-hidden className="font-display" style={{ gridRow: '1 / span 2', width: 40, height: 40, borderRadius: 10, display: 'grid', placeItems: 'center', fontSize: 20, fontWeight: 600, background: alpha('var(--accent)', 14), color: 'var(--accent)' }}>
                    {r.name.charAt(0).toUpperCase()}
                  </span>
                  <button type="button" className="cat-main" onClick={e => { lastFocus.current = e.currentTarget; setOpen(r.id) }}
                    aria-haspopup="dialog" aria-label={`Details for ${r.name}`} style={{ minHeight: 44 }}>
                    <span style={{ display: 'block', minWidth: 0 }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="cat-name font-display" style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-bright)' }}>{r.name}</span>
                        <Pill tone={here ? 'good' : undefined}>{state(r)}</Pill>
                      </span>
                      <span style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cardSummary(r)}</span>
                    </span>
                  </button>
                  <span className="cat-req font-mono">
                    {[...(p.filter !== 'all' ? [p.categoryLabel(r)] : []), ...requirementsLine(r).split(' · '), ...(r.needsDocker ? ['docker'] : []), ...(r.vm ? ['VM'] : [])].map(t => <span key={t}>{t}</span>)}
                    {quickLinks(r.info).map(l => <span key={l.label}><a className="cat-link" href={l.url} target="_blank" rel="noreferrer noopener" onClick={e => e.stopPropagation()}>{l.label}</a></span>)}
                  </span>
                  <span className="cat-act">
                    {act(r)}{r.builtIn ? null : p.extra?.(r)}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      ))}

      {current && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60 }}>
          <div onClick={() => setOpen(null)} aria-hidden style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.5)' }} />
          <aside role="dialog" aria-modal="true" aria-label={`${current.name} details`}
            style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 'min(520px,100%)', overflowY: 'auto', background: 'var(--ground-deep, var(--surface))', borderLeft: '1px solid var(--border-strong)', padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 className="font-display" style={{ margin: 0, fontSize: 26, color: 'var(--text-bright)' }}>{current.name}</h2>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                  <span className={styles.tag}>{p.categoryLabel(current)}</span>
                  <Pill tone={isHere(current) ? 'good' : undefined}>{state(current)}</Pill>
                  {current.needsDocker && <Pill tone="violet">docker</Pill>}
                  {current.vm && <Pill tone="violet">virtual machine</Pill>}
                </div>
              </div>
              <button ref={closeRef} type="button" onClick={() => setOpen(null)} className={styles.btn} style={{ minHeight: 44, minWidth: 44 }} aria-label="Close details">Close</button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 15, lineHeight: 1.6, color: 'var(--text-soft)' }}>{current.info?.description ?? current.summary}</p>
            {current.builtIn && (
              <p className={styles.callout} style={{ margin: '0 0 14px', borderStyle: 'solid' }}>
                HyperProx already includes {current.builtIn.what}. <Link href={current.builtIn.href} style={{ color: 'var(--accent)' }}>Open it</Link>. A separate copy is under the ⋯ menu for people who want one of their own.
              </p>
            )}
            {current.info && <Details info={current.info} name={current.name} />}
            {!current.info && (
              <p className="font-mono" style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--text-dim)' }}>
                A fresh install gets {requirementsLine(current)}. The wizard warns below {current.minimum.cores} {current.minimum.cores === 1 ? 'core' : 'cores'} · {current.minimum.memoryMb} MB · {current.minimum.diskGb} GB.
              </p>
            )}
            {current.notes.length > 0 && (
              <ul style={{ margin: '0 0 14px', padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
                {current.notes.map((n, i) => <li key={i} style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-dim)' }}>· {n}</li>)}
              </ul>
            )}
            {current.firstLogin && (
              <p className={styles.callout} style={{ margin: '0 0 14px', borderStyle: 'solid', background: alpha('var(--warn)', 10), color: 'var(--warn-2)', borderColor: alpha('var(--warn)', 35) }}>
                First login — {current.firstLogin}
              </p>
            )}
            {hereOf(current).length > 0 && (
              <ul style={{ margin: '0 0 14px', padding: 0, listStyle: 'none', display: 'grid', gap: 6 }} aria-label={`Where ${current.name} runs`}>
                {hereOf(current).map(x => (
                  <li key={`${x.target}|${x.publicUrl}`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: 'var(--text-soft)', overflowWrap: 'anywhere', flex: 1, minWidth: 0 }}>
                      Running on {p.where(x)}{x.service && x.service !== current.name ? ` · ${x.service}` : ''}{x.version ? ` · ${x.version}` : ''}
                    </span>
                    {openUrl(x) && <a className={styles.btn} href={openUrl(x)!} target="_blank" rel="noreferrer" style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Open</a>}
                  </li>
                ))}
              </ul>
            )}
            {hereOf(current).some(x => x.guest) && <AppUpdates recipe={current} vmids={[...new Set(hereOf(current).flatMap(x => (x.guest ? [x.guest.vmid] : [])))]} />}
            {/* The seven-point standard for each guest this app runs in, with "Set this up" for every missing point. */}
            {[...new Set(hereOf(current).flatMap(x => (x.guest ? [x.guest.vmid] : [])))].map(v => (
              <div key={v} aria-label={`Standard for guest ${v}`}>
                {hereOf(current).filter(x => x.guest).length > 1 && <p className="font-mono" style={{ margin: '0 0 4px', fontSize: 11, color: 'var(--text-dim)' }}>Guest {v}</p>}
                <InstalledStandard recipe={current} vmid={v} />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {act(current)}{p.extra?.(current)}
              {current.installedAt && <span className="font-mono" style={{ fontSize: 11, color: 'var(--text-dim)' }}>installed {fmtInstalled(current.installedAt)}</span>}
              {!p.canInstall && <span style={{ fontSize: 13, color: 'var(--warn)' }}>needs a node login</span>}
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}

/** The drawer's facts about an app: links, licence, what HyperProx sets up, its plug-in and how it is updated. */
function Details({ info, name }: { info: AppInfo; name: string }) {
  const h = { margin: '0 0 6px', fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 } as const
  const plug = pluginHref(info)
  return (
    <div style={{ display: 'grid', gap: 14, marginBottom: 14 }}>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }} aria-label={`${name} links`}>
        {allLinks(info).map(l => <a key={l.label} href={l.url} target="_blank" rel="noreferrer noopener" style={{ color: 'var(--accent)', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>{l.label} ↗</a>)}
        {plug && <Link href={plug} style={{ color: 'var(--accent)', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>{name} plug-in →</Link>}
      </div>
      <section aria-label="What HyperProx sets up">
        <h3 className="font-display" style={h}>What HyperProx sets up</h3>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
          {info.whatHyperProxSetsUp.map((l, i) => <li key={i} style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-soft)' }}>· {l}</li>)}
        </ul>
      </section>
      <section aria-label="Requirements">
        <h3 className="font-display" style={h}>Requirements</h3>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--text-soft)' }}>
          {sizeText(info.requirements)}. Smallest without a warning: {sizeText(info.requirements.minimum)}.{info.requirements.note ? ` ${info.requirements.note}` : ''}
        </p>
      </section>
      <section aria-label="Updates">
        <h3 className="font-display" style={h}>Updates</h3>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--text-soft)' }}>{info.updates}</p>
      </section>
    </div>
  )
}

/** The "⋯" beside Open on a built-in app: a separate copy tucked away. A pop-up on the page (never clipped by the list). */
function BuiltInMore({ r, canInstall, installing, onInstall }: { r: BrowseRecipe; canInstall: boolean; installing: boolean; onInstall: (r: BrowseRecipe) => void }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  return (
    <span className="cat-more" onClick={e => e.stopPropagation()}>
      <button ref={btn} type="button" aria-label={`More for ${r.name}`} aria-haspopup="true" aria-expanded={open} className={styles.btn} onClick={() => setOpen(o => !o)}
        style={{ minHeight: 44, minWidth: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>⋯</button>
      {open && (
        <PopPanel anchor={btn} onClose={() => setOpen(false)} role="group" label={`More for ${r.name}`}
          style={{ width: 'min(280px, 80vw)', padding: 10, border: '1px solid var(--border-strong)', borderRadius: 10, background: 'var(--surface)' }}>
          <p style={{ margin: '0 0 8px', fontSize: 12, lineHeight: 1.5, color: 'var(--text-soft)' }}>HyperProx already includes {r.builtIn!.what}. Install a separate copy only if you want one of your own, kept apart from HyperProx's.</p>
          <button type="button" className={styles.btn} style={{ minHeight: 44 }} disabled={!canInstall || installing}
            onClick={e => { e.stopPropagation(); setOpen(false); onInstall(r) }} aria-label={`Install a separate copy of ${r.name}`}>Install a separate copy…</button>
        </PopPanel>
      )}
    </span>
  )
}
