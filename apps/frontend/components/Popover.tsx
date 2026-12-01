'use client'

// =============================================================================
//  HyperProx — the one pop-up panel (menus, dropdowns, small popovers)
//
//  Drawn on document.body with position: fixed, so no card, panel or scroller around its button (overflow hidden or
//  auto) can ever clip it. Placed by lib/popover.ts: below the button, flipped above it when there is no room below,
//  and kept inside the window (phone width too). Closes on Escape (focus goes back to the button) and on a click
//  outside; arrow keys, Home and End move between its entries; Tab closes it. It follows its button when the page or
//  a panel scrolls, and re-places itself on resize.
// =============================================================================

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { firstMenuItem, placeMenu } from '@/lib/popover'

const ENTRY = '[role="menuitem"]:not(:disabled), button:not(:disabled), a[href]'

export function PopPanel({ anchor, onClose, children, role = 'menu', label, className, style }: {
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  children: ReactNode
  role?: 'menu' | 'dialog' | 'group'
  label?: string
  className?: string
  style?: CSSProperties
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    const place = () => {
      const b = anchor.current?.getBoundingClientRect(), m = panel.current
      if (!b || !m) return
      setPos(placeMenu(b, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }))
    }
    place()
    if (role === 'menu') firstMenuItem(panel.current)?.focus()
    const outside = (e: MouseEvent) => {
      const t = e.target as Node
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) close.current()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close.current(); anchor.current?.focus(); return }
      if (e.key === 'Tab' && role === 'menu') { close.current(); return }
      if (role !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(ENTRY) ?? [])
      if (!items.length) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLElement)
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length - 1 : at - 1)
      items[next].focus()
    }
    const scroll = (e: Event) => { if (!panel.current?.contains(e.target as Node)) place() }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', key)
      window.removeEventListener('resize', place); window.removeEventListener('scroll', scroll, true)
    }
  }, [anchor, role])

  if (typeof document === 'undefined') return null
  return createPortal(
    <div ref={panel} role={role} aria-label={label} className={className}
      style={{ position: 'fixed', zIndex: 60, maxHeight: 'calc(100vh - 16px)', maxWidth: 'calc(100vw - 16px)', overflowY: 'auto', ...style, top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
      onClick={e => e.stopPropagation()}>
      {children}
    </div>, document.body)
}
