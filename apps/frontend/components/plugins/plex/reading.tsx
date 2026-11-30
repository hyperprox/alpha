'use client'

// A slow Plex read (the whole play history and library) shows how long it has been going, keeps the last reading on
// screen while it refreshes, and says how old what you are looking at is.

import { useEffect, useState } from 'react'
import { BusyNote } from '@/components/vault/ui'

/** Whole seconds since `active` became true (0 while idle). */
export function useElapsed(active: boolean): number {
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    if (!active) { setSecs(0); return }
    const start = Date.now()
    const t = setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(t)
  }, [active])
  return secs
}

/** "read just now", "read 3 min ago", "read 2 h ago". */
export function readAgo(at: number, now = Date.now()): string {
  const m = Math.floor(Math.max(0, now - at) / 60_000)
  if (m < 1) return 'read just now'
  if (m < 60) return `read ${m} min ago`
  return `read ${Math.floor(m / 60)} h ago`
}

/** A read time that keeps moving while the page stays open. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t) }, [everyMs])
  return now
}

export function ReadingNote({ what, active }: { what: string; active: boolean }) {
  const secs = useElapsed(active)
  return <BusyNote>Reading {what}. A big library takes about a minute{secs > 0 ? ` (${secs} s so far)` : ''}.</BusyNote>
}

/** The last reading, kept for this tab so the next visit shows something at once while the fresh one loads. */
export function readCache<T>(key: string): { at: number; data: T } | null {
  try {
    const raw = sessionStorage.getItem(key)
    const v = raw ? JSON.parse(raw) : null
    return v && typeof v.at === 'number' && v.data ? v : null
  } catch { return null }
}
export function writeCache(key: string, at: number, data: unknown): void {
  try { sessionStorage.setItem(key, JSON.stringify({ at, data })) } catch { /* too big or blocked: nothing is kept */ }
}
