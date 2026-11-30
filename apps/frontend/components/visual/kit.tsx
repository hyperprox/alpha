'use client'

// =============================================================================
//  HyperProx — the visual kit
//
//  The pieces HyperProx pages are drawn from (the plug-in pages first): a HUD header, ring and semi
//  gauges, glowing bars, status dots, a flow pipeline, a network topology,
//  progress bars, a timeline, bottom sheets and cards. Each one states its
//  reading in text too (a label, an aria-label or a hidden suffix), so colour is
//  never the only signal, and each one stops moving under
//  prefers-reduced-motion.
// =============================================================================

import { useEffect, useId, useState, type ReactNode, type SVGProps } from 'react'
import Link from 'next/link'
import s from './visual.module.css'

export { s as styles }

export type Tone = 'accent' | 'warm' | 'good' | 'warn' | 'crit' | 'violet' | 'dim'
export const toneClass = (t?: Tone) => (t ? s[`tone-${t}`] : '')
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0)

/** True when the reader asked for less motion. SVG animation (SMIL) ignores CSS, so the code asks too. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    try {
      const q = window.matchMedia('(prefers-reduced-motion: reduce)')
      setReduced(q.matches)
      const on = () => setReduced(q.matches)
      q.addEventListener?.('change', on)
      return () => q.removeEventListener?.('change', on)
    } catch { return undefined }
  }, [])
  return reduced
}

// ── numbers ──────────────────────────────────────────────────────────────────

/** Bits per second, as Mbps with sensible precision. */
export function mbps(bps: number): string {
  const m = (Number(bps) || 0) / 1_000_000
  return m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m.toFixed(m ? 2 : 0)
}
/** Bytes per second, as the download client shows it. */
export function rate(Bps: number): string {
  const v = Number(Bps) || 0
  if (v < 1024) return `${Math.round(v)} B/s`
  if (v < 1_048_576) return `${(v / 1024).toFixed(0)} KB/s`
  return `${(v / 1_048_576).toFixed(1)} MB/s`
}
export function bytes(n: number): string {
  const v = Number(n) || 0
  if (!v) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(v) / Math.log(1024)), u.length - 1)
  return `${(v / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`
}
export function duration(sec: number | null): string {
  if (!sec || sec <= 0) return '—'
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${Math.round(sec / 60)}m`
  if (sec < 86_400) return `${(sec / 3600).toFixed(1)}h`
  return `${(sec / 86_400).toFixed(1)}d`
}
/** A gauge's full scale: the next round number above what it is showing, never below `floor`. */
export function niceMax(v: number, floor = 10): number {
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000]
  return steps.find(x => x >= Math.max(v * 1.1, floor)) ?? Math.ceil(v)
}

// ── icons ────────────────────────────────────────────────────────────────────

const PATHS: Record<string, string> = {
  home: 'M3 11 12 3l9 8v10H3zM9 21v-6h6v6',
  play: 'M8 4l10 8-10 8z',
  arr: 'M12 3v12M6 9l6 6 6-6M4 21h16',
  encode: 'M3 5h18v14H3zM7 9h10M7 13h6',
  router: 'M3 13h18v7H3zM7 17h.01M11 17h.01M8 9a6 6 0 0 1 8 0M5 6a10 10 0 0 1 14 0',
  mesh: 'M12 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM19 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM12 7v4M7 18l4-6M17 18l-4-6',
  light: 'M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z',
  fan: 'M12 12c0-3 1-7 4-7 2 0 3 1.5 3 3 0 3-4 4-7 4zM12 12c3 0 7 1 7 4 0 2-1.5 3-3 3-3 0-4-4-4-7zM12 12c0 3-1 7-4 7-2 0-3-1.5-3-3 0-3 4-4 7-4zM12 12c-3 0-7-1-7-4 0-2 1.5-3 3-3 3 0 4 4 4 7z',
  speaker: 'M5 2h14v20H5zM12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 5.5v1',
  tv: 'M2 4h20v13H2zM8 21h16M12 17v4',
  lock: 'M4 11h16v10H4zM8 11V7a4 4 0 0 1 8 0v4',
  garage: 'M3 21V9l9-6 9 6v12M7 21v-8h10v8M7 16h10',
  power: 'M12 2v10M6.3 6.3a8 8 0 1 0 11.4 0',
  mute: 'M11 5 6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6',
  plug: 'M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4',
  toggle: 'M2 8h20v8H2zM16 12a1 1 0 1 0 0 .01',
  cover: 'M3 4h18M5 4v16M19 4v16M5 9h14M5 14h14',
  alarm: 'M12 2a7 7 0 0 0-7 7v5l-2 3h18l-2-3V9a7 7 0 0 0-7-7zM10 20a2 2 0 0 0 4 0',
  run: 'M5 3l14 9-14 9z',
  vacuum: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  warn: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  check: 'M4 12l5 5L20 6',
  error: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v5M12 16h.01',
  plugin: 'M9 3h6v4h4v6h-4v4H9v-4H5V7h4z',
  cloud: 'M7 19h10a4.5 4.5 0 0 0 .6-8.96A6 6 0 0 0 6.2 8.6 5.2 5.2 0 0 0 7 19z',
  storage: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  proxy: 'M3 12h6M15 12h6M18 9l3 3-3 3M9 7h6v10H9zM12 3v4M12 17v4',
}

export function Icon({ name, size = 16, className, label }: { name: string; size?: number; className?: string; label?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"
      strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d={PATHS[name] ?? PATHS.plugin} />
    </svg>
  )
}

// ── rings and gauges ─────────────────────────────────────────────────────────

/**
 * A ring gauge. `value` is 0..1; `sweep` below 1 opens the ring at the bottom (a dial). `text` is what the centre
 * says and `label` names it, both read out together.
 */
export function RingGauge({ value, size = 84, stroke = 6, color = 'var(--hx-accent)', text, label, sweep = 1, spin = false, big = false, compact = false }: {
  value: number; size?: number; stroke?: number; color?: string; text: ReactNode; label: string; sweep?: number; spin?: boolean; big?: boolean
  /** Small rings: show only the value, sized to fit; the label stays in the accessible name. */
  compact?: boolean
}) {
  const r = (size - stroke) / 2 - (spin ? 6 : 0)
  const c = 2 * Math.PI * r
  const rot = sweep >= 1 ? -90 : 90 + (360 * (1 - sweep)) / 2
  const mid = size / 2
  // The number shrinks until it fits the ring's inner width (the ring pads 16% a side), however many digits it has ("41/42", "142/142").
  // Never larger than the stylesheet's size, so rings whose numbers already fit look as before.
  const chars = typeof text === 'string' || typeof text === 'number' ? String(text).length : 0
  const fit = chars > 0 ? { fontSize: Math.max(10, Math.min(big ? 36.8 : 22.4, (size * 0.68) / (chars * 0.58))) } : undefined
  return (
    <div className={`${s.ring} ${big ? s.ringBig : ''}`} style={{ width: size, height: size }} role="img" aria-label={`${label}: ${typeof text === 'string' || typeof text === 'number' ? text : Math.round(clamp01(value) * 100) + '%'}`}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden>
        {spin && (
          <>
            <circle cx={mid} cy={mid} r={mid - 2} fill="none" stroke="var(--track)" strokeWidth="1" />
            <g className={s.spin}><circle cx={mid} cy={mid} r={mid - 2} fill="none" stroke={color} strokeWidth="1.5" strokeDasharray="4 10" opacity=".6" /></g>
          </>
        )}
        <g transform={`rotate(${rot} ${mid} ${mid})`}>
          <circle className={s.arcTrack} cx={mid} cy={mid} r={r} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${c * sweep} 9999`} />
          <circle className={s.arc} cx={mid} cy={mid} r={r} stroke={color} strokeWidth={stroke} strokeDasharray={`${c * sweep * clamp01(value)} 9999`}
            style={{ filter: `drop-shadow(0 0 5px color-mix(in srgb, ${color} var(--glow), transparent))` }} />
        </g>
      </svg>
      <div className={s.ringMid} aria-hidden>{compact
        ? <b style={{ fontSize: Math.max(10, Math.round(size * 0.27)), lineHeight: 1 }}>{text}</b>
        : <><b style={fit}>{text}</b><span>{label}</span></>}</div>
    </div>
  )
}

/** A half-circle gauge with its value and unit underneath. */
export function SemiGauge({ value, max, label, unit, color = 'var(--hx-accent)' }: { value: number; max: number; label: string; unit: string; color?: string }) {
  const len = Math.PI * 60
  return (
    <div className={s.semi} role="img" aria-label={`${label}: ${value} ${unit} of ${max}`}>
      <svg viewBox="0 0 150 96" aria-hidden>
        <path d="M15 85a60 60 0 0 1 120 0" fill="none" stroke="var(--track)" strokeWidth="12" strokeLinecap="round" />
        <path d="M15 85a60 60 0 0 1 120 0" fill="none" stroke={color} strokeWidth="12" strokeLinecap="round" strokeDasharray={`${len * clamp01(value / max)} 999`}
          style={{ filter: `drop-shadow(0 0 6px color-mix(in srgb, ${color} var(--glow), transparent))`, transition: 'stroke-dasharray .6s' }} />
      </svg>
      <div aria-hidden className={s.semiValue}><b>{value}<small> {unit}</small></b></div>
      {/* Below the arc, never on it: a long label at phone width ran into the arc's end cap. */}
      <span aria-hidden className={s.semiLabel}>{label}</span>
    </div>
  )
}

// ── HUD ──────────────────────────────────────────────────────────────────────

export interface StatChip { label: string; value: ReactNode; tone?: Tone }

/** The header every plug-in page opens with: brackets, a scan line, a ring or an icon, the title and its chips. */
export function HudHeader({ eyebrow, title, icon, ring, core, chips, actions, label, level = 1, intro, children }: {
  eyebrow?: ReactNode; title: ReactNode; icon?: string; ring?: { value: number; text: ReactNode; label: string }
  /** Concentric rings instead of one: the dashboard's cluster core. */
  core?: CoreProps
  chips?: StatChip[]; actions?: ReactNode; label?: string; children?: ReactNode
  /** A short explanation of the page: shown in full on a wide screen, folded under "What is this?" on a phone. */
  intro?: ReactNode
  /** The heading level: 1 when the HUD heads the page, 2 under a page that already has its own title. */
  level?: 1 | 2
}) {
  const H = level === 1 ? 'h1' : 'h2'
  const [introOpen, setIntroOpen] = useState(false)
  const introId = useId()
  return (
    <section className={s.hud} aria-label={label ?? 'Overview'}>
      <div className={s.scan} aria-hidden />
      {core ? <HudCore {...core} />
        : ring ? <RingGauge value={ring.value} text={ring.text} label={ring.label} size={150} stroke={6} spin big />
        : <div className={s.hudIcon}><Icon name={icon ?? 'plugin'} size={44} /></div>}
      <div className={s.hudRight}>
        <H className={s.hudTitle}>{eyebrow && <small className={s.hudEyebrow}>{eyebrow}</small>}{title}</H>
        {!!chips?.length && (
          <dl className={s.chips} style={{ margin: 0 }}>
            {chips.map(c => (
              <div key={c.label} className={s.chip}>
                <dt className={s.srOnly}>{c.label}</dt>
                <dd style={{ margin: 0 }}><b className={toneClass(c.tone)}>{c.value}</b><span aria-hidden>{c.label}</span></dd>
              </div>
            ))}
          </dl>
        )}
        {intro && (
          <div className={s.hudIntro}>
            <button type="button" className={s.hudIntroToggle} aria-expanded={introOpen} aria-controls={introId} onClick={() => setIntroOpen(o => !o)}>{introOpen ? 'Hide' : 'What is this?'}</button>
            <div id={introId} className={s.hudIntroBody} data-open={introOpen ? 'true' : 'false'}>{intro}</div>
          </div>
        )}
        {children}
        {actions && <div className={s.hudActions}>{actions}</div>}
      </div>
    </section>
  )
}

export interface CoreProps {
  /** The outer, thicker ring (0..1) and what it measures. */
  outer: { value: number; label: string; color?: string }
  /** The inner ring, if there is a second measure. */
  inner?: { value: number; label: string; color?: string }
  text: ReactNode
  caption: string
  /** A one-word verdict under the caption, with its tone. */
  verdict?: { text: string; tone?: 'good' | 'warn' | 'bad' }
}

/** The HUD's core: a slowly turning dashed halo, an outer ring and an inner ring, and the reading in the middle. */
export function HudCore({ outer, inner, text, caption, verdict }: CoreProps) {
  const C1 = 2 * Math.PI * 68, C2 = 2 * Math.PI * 55
  const oc = outer.color ?? 'var(--hx-accent)', ic = inner?.color ?? 'var(--hx-violet)'
  const said = [`${outer.label} ${Math.round(clamp01(outer.value) * 100)}%`, inner && `${inner.label} ${Math.round(clamp01(inner.value) * 100)}%`, verdict?.text]
    .filter(Boolean).join(', ')
  return (
    <div className={s.core} role="img" aria-label={`${typeof text === 'string' ? text + ' ' : ''}${caption}. ${said}`}>
      <svg viewBox="0 0 170 170" aria-hidden>
        <circle cx="85" cy="85" r="80" fill="none" stroke="var(--hx-line)" strokeWidth="1" />
        <g className={s.coreSpin}><circle cx="85" cy="85" r="80" fill="none" stroke={oc} strokeWidth="1.5" strokeDasharray="4 10" opacity=".6" /></g>
        <circle cx="85" cy="85" r="68" fill="none" stroke="var(--track)" strokeWidth="7" />
        <circle cx="85" cy="85" r="68" fill="none" stroke={oc} strokeWidth="7" strokeLinecap="round" transform="rotate(-90 85 85)"
          strokeDasharray={`${C1 * clamp01(outer.value)} ${C1}`} className={s.arc}
          style={{ filter: `drop-shadow(0 0 6px color-mix(in srgb, ${oc} var(--glow), transparent))` }} />
        {inner && <>
          <circle cx="85" cy="85" r="55" fill="none" stroke="var(--track)" strokeWidth="5" />
          <circle cx="85" cy="85" r="55" fill="none" stroke={ic} strokeWidth="5" strokeLinecap="round" transform="rotate(-90 85 85)"
            strokeDasharray={`${C2 * clamp01(inner.value)} ${C2}`} className={s.arc} />
        </>}
      </svg>
      <div className={s.coreMid} aria-hidden>
        <b>{text}</b><span>{caption}</span>
        {verdict && <em data-tone={verdict.tone ?? 'good'}>{verdict.text}</em>}
      </div>
    </div>
  )
}

/** The page wrapper: the kit's spacing and working colours. `remote` turns the page accent amber. */
export function Page({ children, remote, className }: { children: ReactNode; remote?: boolean; className?: string }) {
  return <div className={`${s.page} ${remote ? s.remote : ''} ${className ?? ''}`}>{children}</div>
}

/**
 * A panel: an uppercase condensed heading, an optional quiet sub-line, and on the right either a "LABEL →" link
 * to the page that has more, or a few actions.
 */
export function Panel({ title, sub, children, wide, label, href, linkLabel, actions, level = 2, className, id }: {
  title?: ReactNode; sub?: ReactNode; children: ReactNode; wide?: boolean; label?: string
  href?: string; linkLabel?: string; actions?: ReactNode; level?: 2 | 3; className?: string; id?: string
}) {
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <section id={id} className={`${s.panel} ${wide ? s.panelWide : ''} ${className ?? ''}`} aria-label={label}>
      {title && (
        <H className={s.panelTitle}>
          {title}{sub && <small>{sub}</small>}
          {href && <Link href={href} className={s.panelLink}>{linkLabel ?? 'More'} <span aria-hidden>→</span></Link>}
          {actions && <span className={s.panelActs}>{actions}</span>}
        </H>
      )}
      {children}
    </section>
  )
}

/** The exact rows, folded away under a "Details" heading at the bottom of a visual page. */
export function Details({ children, summary = 'Details', sub, open }: { children: ReactNode; summary?: ReactNode; sub?: ReactNode; open?: boolean }) {
  return (
    <details className={`${s.panel} ${s.details}`} open={open}>
      <summary>{summary}{sub && <small>{sub}</small>}</summary>
      <div className={s.detailsBody}>{children}</div>
    </details>
  )
}

/** Small stat tiles: a big number and what it counts. */
export function Tiles({ items, label }: { items: Array<{ label: string; value: ReactNode; tone?: Tone; title?: string }>; label?: string }) {
  return (
    <dl className={s.tiles} aria-label={label}>
      {items.map(t => (
        <div key={t.label} className={s.tile} title={t.title}>
          <dt className={s.srOnly}>{t.label}</dt>
          <dd style={{ margin: 0 }}><b className={toneClass(t.tone)}>{t.value}</b><span aria-hidden>{t.label}</span></dd>
        </div>
      ))}
    </dl>
  )
}

export type PillTone = 'good' | 'warn' | 'bad' | 'accent' | 'violet'

/** A small rounded label. Its words carry the meaning; the tone only repeats it. */
export function Pill({ children, tone, title }: { children: ReactNode; tone?: PillTone; title?: string }) {
  return <span className={s.pill} data-tone={tone} title={title}>{children}</span>
}

// ── node tiles ───────────────────────────────────────────────────────────────

/** Two rings in one: CPU outside in the accent, memory inside in violet. Values are 0..100. */
export function DualRing({ cpu, mem, size = 92 }: { cpu: number; mem: number; size?: number }) {
  const a = 2 * Math.PI * 40, b = 2 * Math.PI * 32
  const c = Math.max(0, Math.min(100, Number(cpu) || 0)), m = Math.max(0, Math.min(100, Number(mem) || 0))
  return (
    <div className={s.duo} style={{ width: size, height: size }} role="img" aria-label={`CPU ${Math.round(c)}%, memory ${Math.round(m)}%`}>
      <svg viewBox="0 0 92 92" style={{ width: size, height: size }} aria-hidden>
        <circle cx="46" cy="46" r="40" fill="none" stroke="var(--track)" strokeWidth="6" />
        <circle cx="46" cy="46" r="40" fill="none" stroke="var(--hx-accent)" strokeWidth="6" strokeLinecap="round" className={s.arc}
          strokeDasharray={`${(a * Math.max(c, 1)) / 100} 999`} style={{ filter: 'drop-shadow(0 0 4px color-mix(in srgb, var(--hx-accent) var(--glow), transparent))' }} />
        <circle cx="46" cy="46" r="32" fill="none" stroke="var(--track)" strokeWidth="5" />
        <circle cx="46" cy="46" r="32" fill="none" stroke="var(--hx-violet)" strokeWidth="5" strokeLinecap="round" className={s.arc}
          strokeDasharray={`${(b * m) / 100} 999`} />
      </svg>
      <div aria-hidden><b>{Math.round(c)}%</b><span>CPU</span></div>
    </div>
  )
}

/**
 * A node as a tile: dual rings, the name, a sub-line and the legend in words. `state` dims an offline node and
 * reddens a failing one; the words in `sub` say which.
 */
export function NodeTile({ name, sub, cpu, mem, state = 'ok', remote, href, children }: {
  name: string; sub?: ReactNode; cpu: number; mem: number; state?: 'ok' | 'off' | 'bad'; remote?: boolean; href?: string; children?: ReactNode
}) {
  const body = (
    <>
      {state === 'off'
        ? <div className={s.duo} aria-hidden><div><b>—</b><span>offline</span></div></div>
        : <DualRing cpu={cpu} mem={mem} />}
      <h3>{name}</h3>
      {sub && <small>{sub}</small>}
      {state !== 'off' && (
        <div className={s.leg}>
          <span><i style={{ background: 'var(--hx-accent)' }} aria-hidden />cpu {Math.round(cpu)}%</span>
          <span><i style={{ background: 'var(--hx-violet)' }} aria-hidden />mem {Math.round(mem)}%</span>
        </div>
      )}
      {children && <div className={s.nodeExtra}>{children}</div>}
    </>
  )
  return (
    <li style={{ listStyle: 'none', minWidth: 0 }}>
      {href
        ? <Link href={href} className={s.nodeTile} data-state={state} data-remote={remote ? 'true' : undefined}>{body}</Link>
        : <div className={s.nodeTile} data-state={state} data-remote={remote ? 'true' : undefined}>{body}</div>}
    </li>
  )
}

export function NodeTiles({ children, label }: { children: ReactNode; label: string }) {
  return <ul className={s.nodes} aria-label={label}>{children}</ul>
}

// ── guests, feed, plug-in tiles ──────────────────────────────────────────────

/** A row of thin bars: where a number has been. Decorative; the row it sits in says the number. */
export function Spark({ data, max }: { data: number[]; max?: number }) {
  const top = Math.max(max ?? 0, ...data, 1)
  return (
    <span className={s.spark} aria-hidden>
      {data.slice(-12).map((v, i) => <i key={i} style={{ height: `${Math.max(2, Math.round((v / top) * 18))}px` }} />)}
    </span>
  )
}

export function GuestRows({ items, label }: { items: Array<{ key: string; kind: string; name: string; meta: ReactNode; spark?: number[]; sparkMax?: number; href?: string }>; label: string }) {
  return (
    <ul className={s.guests} aria-label={label}>
      {items.map(g => (
        <li key={g.key} className={s.guest}>
          <i>{g.kind}</i>
          <div style={{ minWidth: 0 }}>{g.href ? <Link href={g.href} style={{ color: 'inherit', textDecoration: 'none' }}><b>{g.name}</b></Link> : <b>{g.name}</b>}<small>{g.meta}</small></div>
          {g.spark ? <Spark data={g.spark} max={g.sparkMax} /> : <span />}
        </li>
      ))}
    </ul>
  )
}

export type FeedTone = 'ok' | 'warn' | 'bad' | 'off'
const FEED_WORD: Record<FeedTone, string> = { ok: 'fine', warn: 'worth a look', bad: 'problem', off: 'inactive' }

/** "What happened": a dot, a line in bold, the rest, and when and where in small type. */
export interface FeedItem { key: string; title: ReactNode; detail?: ReactNode; meta?: ReactNode; tone?: FeedTone
  /** Where to deal with it (a link) and, beside it, buttons that act on it now. */
  href?: string; hrefLabel?: string; action?: ReactNode }

export function Feed({ items, label }: { items: FeedItem[]; label: string }) {
  return (
    <ul className={s.feed} aria-label={label}>
      {items.map(it => (
        <li key={it.key} data-tone={it.tone ?? 'ok'}>
          <span><span className={s.srOnly}>{FEED_WORD[it.tone ?? 'ok']}: </span><b>{it.title}</b>{it.detail && <> {it.detail}</>}{it.meta && <small>{it.meta}</small>}{(it.href || it.action) && <span className={s.feedActions}>{it.href && <Link href={it.href} className={s.feedLink}>{it.hrefLabel ?? 'Open'} →</Link>}{it.action}</span>}</span>
        </li>
      ))}
    </ul>
  )
}

const HEALTH_WORD = { good: 'healthy', warn: 'needs a look', bad: 'not working', unknown: 'not checked yet' } as const
export type Health = keyof typeof HEALTH_WORD

/** A plug-in (or any service) as a small tile with a health dot; the health is in words as well. */
export function PluginTile({ name, icon, health, sub, href }: { name: string; icon: string; health: Health; sub?: ReactNode; href?: string }) {
  const body = (
    <>
      <div><Icon name={icon} /><span>{name}</span><i className={s.hdot} data-tone={health} aria-hidden title={HEALTH_WORD[health]} /></div>
      <span className={s.srOnly}>{HEALTH_WORD[health]}</span>
      {sub && <small>{sub}</small>}
    </>
  )
  return <li style={{ listStyle: 'none', minWidth: 0 }}>{href ? <Link href={href} className={s.ptile}>{body}</Link> : <div className={s.ptile}>{body}</div>}</li>
}

export function PluginStrip({ children, label }: { children: ReactNode; label: string }) {
  return <ul className={s.pstrip} aria-label={label}>{children}</ul>
}

export function Cols({ children }: { children: ReactNode }) {
  return <div className={s.cols}>{children}</div>
}

// ── bars ─────────────────────────────────────────────────────────────────────

/** Horizontal glowing bars. Each row says its value in text; the bar is the picture of it. */
export function GlowBars({ items, warm, label, max: fixedMax, hiAt }: {
  items: Array<{ key?: string; label: string; value: number; text: string; title?: string }>; warm?: boolean; label: string
  /** A fixed full scale (100 for percentages); without it the longest bar is full. */
  max?: number
  /** At or above this value a bar turns amber-to-red (its text says the number either way). */
  hiAt?: number
}) {
  const max = fixedMax ?? Math.max(...items.map(i => i.value), 1)
  return (
    <ul className={`${s.bars} ${warm ? s.barWarm : ''}`} aria-label={label}>
      {items.map((it, i) => (
        <li key={it.key ?? `${it.label}-${i}`} className={s.bar}>
          <span title={it.title ?? it.label}>{it.label}</span>
          <span className={s.barTrack} aria-hidden><i className={s.barFill} data-hi={hiAt !== undefined && it.value >= hiAt ? 'true' : undefined}
            style={{ width: `${Math.max(0, Math.min(100, (it.value / max) * 100))}%`, animationDelay: `${i * 60}ms` }} /></span>
          <em>{it.text}</em>
        </li>
      ))}
    </ul>
  )
}

export type ProgressVariant = 'normal' | 'seed' | 'stall'

/** A progress bar. `value` null draws a moving stripe: running, amount unknown. */
export function ProgressBar({ value, variant = 'normal', label }: { value: number | null; variant?: ProgressVariant; label: string }) {
  const known = value !== null && Number.isFinite(value)
  return (
    <div className={s.prog} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={known ? Math.round(value!) : undefined} aria-valuetext={known ? `${Math.round(value!)}%` : 'in progress'}>
      <i className={`${s.progFill} ${variant === 'seed' ? s.progSeed : variant === 'stall' ? s.progStall : ''} ${known ? '' : s.progUnknown}`}
        style={{ width: known ? `${Math.max(0, Math.min(100, value!))}%` : undefined }} />
    </div>
  )
}

export type DotState = 'ok' | 'warn' | 'bad' | 'off'
const DOT_WORD: Record<DotState, string> = { ok: 'working', warn: 'warning', bad: 'failing', off: 'off' }

/** Status dots: a dot and a name each, with the state in words for a screen reader and on hover. */
export function StatusDots({ items, label }: { items: Array<{ label: string; state: DotState }>; label: string }) {
  return (
    <ul className={s.dots} aria-label={label}>
      {items.map((it, i) => (
        <li key={`${it.label}-${i}`} className={s.dot} data-state={it.state} title={`${it.label}: ${DOT_WORD[it.state]}`}>
          <i aria-hidden />{it.label}{it.state === 'bad' ? ' !' : ''}<span className={s.srOnly}>, {DOT_WORD[it.state]}</span>
        </li>
      ))}
    </ul>
  )
}

export function Timeline({ items, label }: { items: Array<{ key: string; title: ReactNode; meta: string }>; label: string }) {
  return (
    <ol className={s.tl} aria-label={label}>
      {items.map(it => <li key={it.key}>{it.title}<small>{it.meta}</small></li>)}
    </ol>
  )
}

// ── flow pipeline ────────────────────────────────────────────────────────────

export interface FlowStage { key: string; label: string; value: ReactNode; sub?: ReactNode; state?: 'ok' | 'warn' | 'bad' | 'done'; status?: string }

/** Stages joined by a moving wire. A stage in trouble pulses; its `status` says why in words. */
export function FlowPipeline({ stages, label }: { stages: FlowStage[]; label: string }) {
  return (
    <ol className={s.pipe} style={{ ['--stages' as any]: stages.length }} aria-label={label}>
      <div className={s.wire} aria-hidden />
      {stages.map(st => (
        <li key={st.key} className={s.stage}>
          <div className={s.node} data-state={st.state ?? 'ok'} aria-hidden>{st.value}</div>
          <div>
            <b>{st.label}</b>
            <span className={s.srOnly}>: {typeof st.value === 'string' || typeof st.value === 'number' ? st.value : ''}{st.status ? `, ${st.status}` : ''}</span>
            {st.sub && <small>{st.sub}</small>}
          </div>
        </li>
      ))}
    </ol>
  )
}

// ── topology ─────────────────────────────────────────────────────────────────

export interface TopoNode { key: string; name: string; sub?: string; active?: boolean; tone?: 'accent' | 'violet' }

function linkColor(i: number) { return i % 2 ? 'var(--hx-violet)' : 'var(--hx-accent)' }

/**
 * The network as a picture: the internet, each uplink, the router, each subnet. Wide screens draw it left to
 * right, a phone top to bottom, from the same nodes. Packets move along links that carry traffic, unless the
 * reader asked for less motion.
 */
export function Topology({ internet, wans, core, subnets, label }: {
  internet: { name: string; sub?: string }; wans: TopoNode[]; core: { name: string; lines: string[] }; subnets: TopoNode[]; label: string
}) {
  const reduced = useReducedMotion()
  const id = useId().replace(/:/g, '')
  const summary = `${label}. Internet, ${wans.length} uplink${wans.length === 1 ? '' : 's'} (${wans.map(w => `${w.name}${w.sub ? ' ' + w.sub : ''}`).join('; ')}), ` +
    `router ${core.name}, ${subnets.length} network${subnets.length === 1 ? '' : 's'} (${subnets.map(n => `${n.name}${n.sub ? ' ' + n.sub : ''}`).join('; ')}).`
  return (
    <div role="img" aria-label={summary}>
      <TopoWide id={`w${id}`} reduced={reduced} internet={internet} wans={wans} core={core} subnets={subnets} />
      <TopoTall id={`t${id}`} reduced={reduced} internet={internet} wans={wans} core={core} subnets={subnets} />
    </div>
  )
}

interface TopoProps { id: string; reduced: boolean; internet: { name: string; sub?: string }; wans: TopoNode[]; core: { name: string; lines: string[] }; subnets: TopoNode[] }

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t)

/** Roughly how wide a line is in the SVG's own units: mono glyphs are about 0.62 em, the condensed display face about 0.56. */
export const textWidth = (t: string, size: number, em = 0.62) => t.length * size * em

/**
 * SVG text that stays inside its box. A line that would run wider than `maxW` is squeezed to fit (textLength)
 * instead of spilling over the border; a line that fits is drawn as it is. Works at every width because it is
 * measured in the SVG's own units, which scale with the drawing.
 */
function FitText({ maxW, size, em, children, ...rest }: { maxW: number; size: number; em?: number; children: string } & SVGProps<SVGTextElement>) {
  const squeeze = textWidth(children, size, em) > maxW
  return <text {...rest} {...(squeeze ? { textLength: maxW, lengthAdjust: 'spacingAndGlyphs' as const } : {})}>{children}</text>
}

function Packet({ path, color, dur, begin, reverse, reduced }: { path: string; color: string; dur: number; begin?: number; reverse?: boolean; reduced: boolean }) {
  if (reduced) return null
  return (
    <circle r="3.2" fill={color}>
      <animateMotion dur={`${dur}s`} begin={begin ? `${begin}s` : undefined} repeatCount="indefinite" path={path}
        {...(reverse ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {})} />
    </circle>
  )
}

function TopoWide({ id, reduced, internet, wans, core, subnets }: TopoProps) {
  const rows = Math.max(wans.length, subnets.length, 1)
  const H = Math.max(230, rows * 70 + 40)
  const cy = H / 2
  const ys = (n: number) => Array.from({ length: n }, (_, i) => (n === 1 ? cy : 40 + (i * (H - 80)) / (n - 1)))
  const wy = ys(wans.length), sy = ys(subnets.length)
  return (
    <svg className={`${s.topo} ${s.topoWide}`} viewBox={`0 0 640 ${H}`} aria-hidden>
      <circle cx="60" cy={cy} r="34" className={s.topoNode} />
      <text x="60" y={cy - 3} textAnchor="middle" className={s.topoName}>{cut(internet.name.toUpperCase(), 10)}</text>
      {internet.sub && <text x="60" y={cy + 12} textAnchor="middle" className={s.topoText}>{cut(internet.sub, 12)}</text>}
      {wans.map((w, i) => {
        const y = wy[i]; const color = linkColor(i)
        const y0 = cy + (y - cy) * 0.25, y1 = cy + (y - cy) * 0.3
        const d = `M94 ${y0} C150 ${y} 200 ${y} 254 ${y1}`
        // The curve's own height at its middle (t = .5). The labels sit clear of it: above an upper uplink, below a lower one.
        const ym = (y0 + 6 * y + y1) / 8
        const above = y <= cy
        const ny = above ? ym - 24 : ym + 22, sy2 = above ? ym - 11 : ym + 35
        const plate = { paintOrder: 'stroke' as const, stroke: 'var(--hx-panel)', strokeWidth: 4 }
        return (
          <g key={w.key}>
            <path id={`${id}w${i}`} d={d} className={`${s.topoLink} ${w.active ? '' : s.topoLinkIdle}`} stroke={color} />
            <text x="178" y={ny} textAnchor="middle" className={s.topoText} style={{ fill: color, ...plate }}>{cut(w.name, 18)}</text>
            {w.sub && <FitText maxW={150} size={10} x="178" y={sy2} textAnchor="middle" className={s.topoText} style={plate}>{cut(w.sub, 30)}</FitText>}
            {w.active && <><Packet path={d} color={color} dur={1.6 + i * 0.6} reduced={reduced} /><Packet path={d} color={color} dur={1.6 + i * 0.6} begin={0.8} reverse reduced={reduced} /></>}
          </g>
        )
      })}
      <rect x="254" y={cy - 37} width="132" height="74" rx="12" className={s.topoCore} />
      <rect x="254" y={cy - 37} width="132" height="74" rx="12" className={s.topoGlow} />
      <FitText maxW={116} size={16} em={0.56} x="320" y={cy - 11} textAnchor="middle" className={s.topoName} style={{ fontSize: 16 }}>{cut(core.name.toUpperCase(), 18)}</FitText>
      {core.lines.slice(0, 2).map((l, i) => <FitText key={i} maxW={116} size={10} x="320" y={cy + 7 + i * 16} textAnchor="middle" className={s.topoText}>{cut(l, 30)}</FitText>)}
      {subnets.map((n, i) => {
        const y = sy[i]; const color = linkColor(i)
        const d = `M386 ${cy + (y - cy) * 0.3} C434 ${cy + (y - cy) * 0.3} 452 ${y} 500 ${y}`
        return (
          <g key={n.key}>
            <path d={d} className={`${s.topoLink} ${n.active ? '' : s.topoLinkIdle}`} stroke={color} />
            {n.active && <Packet path={d} color={color} dur={1.3 + i * 0.7} reduced={reduced} />}
            <rect x="500" y={y - 26} width="132" height="52" rx="10" className={s.topoNode} style={{ stroke: color }} />
            <FitText maxW={118} size={14} em={0.56} x="566" y={y - 6} textAnchor="middle" className={s.topoName}>{cut(n.name, 22)}</FitText>
            {n.sub && <FitText maxW={118} size={10} x="566" y={y + 10} textAnchor="middle" className={s.topoText}>{cut(n.sub, 30)}</FitText>}
          </g>
        )
      })}
    </svg>
  )
}

function TopoTall({ id, reduced, internet, wans, core, subnets }: TopoProps) {
  const W = 360
  const xs = (n: number) => Array.from({ length: n }, (_, i) => (n === 1 ? W / 2 : 50 + (i * (W - 100)) / (n - 1)))
  const wx = xs(wans.length)
  const colW = Math.min(150, (W - 20) / Math.max(subnets.length, 1) - 8)
  // Keep every subnet box inside the drawing: centres run from half a box in from each edge.
  const sm = colW / 2 + 8
  const sx = Array.from({ length: subnets.length }, (_, i) => (subnets.length === 1 ? W / 2 : sm + (i * (W - 2 * sm)) / (subnets.length - 1)))
  return (
    <svg className={`${s.topo} ${s.topoTall}`} viewBox={`0 0 ${W} 420`} aria-hidden>
      <circle cx={W / 2} cy="40" r="30" className={s.topoNode} />
      <text x={W / 2} y="38" textAnchor="middle" className={s.topoName} style={{ fontSize: 12 }}>{cut(internet.name.toUpperCase(), 9)}</text>
      {internet.sub && <text x={W / 2} y="52" textAnchor="middle" className={s.topoText}>{cut(internet.sub, 11)}</text>}
      {wans.map((w, i) => {
        const x = wx[i]; const color = linkColor(i)
        const anchor = x > W / 2 ? 'end' as const : 'start' as const
        const lx = anchor === 'end' ? x - 28 : x + 28
        const d = `M${W / 2} 70 C${W / 2} 100 ${x} 110 ${x} 130 C${x} 150 ${W / 2} 160 ${W / 2} 180`
        return (
          <g key={w.key}>
            <path id={`${id}w${i}`} d={d} className={`${s.topoLink} ${w.active ? '' : s.topoLinkIdle}`} stroke={color} />
            {/* Beside the curve, in the open space between the uplinks, never on it and never past the edge. */}
            <text x={lx} y="126" textAnchor={anchor} className={s.topoText} style={{ fill: color, paintOrder: 'stroke', stroke: 'var(--hx-panel)', strokeWidth: 4 }}>{cut(w.name, 14)}</text>
            {w.sub && <FitText maxW={100} size={10} x={lx} y="140" textAnchor={anchor} className={s.topoText} style={{ paintOrder: 'stroke', stroke: 'var(--hx-panel)', strokeWidth: 4 }}>{cut(w.sub, 24)}</FitText>}
            {w.active && <Packet path={d} color={color} dur={1.8 + i * 0.6} reduced={reduced} />}
          </g>
        )
      })}
      <rect x={W / 2 - 75} y="180" width="150" height="64" rx="12" className={s.topoCore} />
      <rect x={W / 2 - 75} y="180" width="150" height="64" rx="12" className={s.topoGlow} />
      <FitText maxW={136} size={15} em={0.56} x={W / 2} y="204" textAnchor="middle" className={s.topoName} style={{ fontSize: 15 }}>{cut(core.name.toUpperCase(), 20)}</FitText>
      {core.lines.slice(0, 2).map((l, i) => <FitText key={i} maxW={136} size={10} x={W / 2} y={220 + i * 14} textAnchor="middle" className={s.topoText}>{cut(l, 30)}</FitText>)}
      {subnets.map((n, i) => {
        const x = sx[i]; const color = linkColor(i)
        const d = `M${W / 2} 244 C${W / 2} 280 ${x} 290 ${x} 330`
        return (
          <g key={n.key}>
            <path d={d} className={`${s.topoLink} ${n.active ? '' : s.topoLinkIdle}`} stroke={color} />
            {n.active && <Packet path={d} color={color} dur={1.4 + i * 0.6} reduced={reduced} />}
            <rect x={x - colW / 2} y="330" width={colW} height="56" rx="10" className={s.topoNode} style={{ stroke: color }} />
            <FitText maxW={colW - 12} size={12} em={0.56} x={x} y="352" textAnchor="middle" className={s.topoName} style={{ fontSize: 12 }}>{cut(n.name, Math.floor(colW / 6))}</FitText>
            {n.sub && <FitText maxW={colW - 12} size={10} x={x} y="370" textAnchor="middle" className={s.topoText}>{cut(n.sub, Math.floor(colW / 4.5))}</FitText>}
          </g>
        )
      })}
    </svg>
  )
}
