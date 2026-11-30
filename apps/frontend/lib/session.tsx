'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { apiJson, installAuthInterceptor, isPublicPath, type AuthStatus, type Role } from '@/lib/api'

export { isPublicPath }

/** Sent on window when HyperProx answers again after it did not: a page that loads once listens and loads again. */
export const RECONNECTED_EVENT = 'hyperprox:reconnected'
/** How often the session asks HyperProx whether it is there (a hidden tab waits until it is shown again). */
export const POLL_MS = 15_000

interface SessionValue {
  status:  AuthStatus | null
  /** False once HyperProx has not answered; true again when it does. Null before the first answer. */
  apiUp: boolean | null
  role:    Role | undefined
  email:   string | undefined
  refresh: () => Promise<void>
}

/** One poll's outcome: whether HyperProx is now counted as down, and whether this answer is the one after a gap. */
export function nextReachability(wasDown: boolean, answered: boolean): { down: boolean; reconnected: boolean } {
  return { down: !answered, reconnected: wasDown && answered }
}

/** Where a page with this auth status has to go, or null to stay put. Public pages (/login, /join) never move. */
export function signInRedirect(status: AuthStatus | null, pathname: string | null): string | null {
  if (!status || isPublicPath(pathname)) return null
  if (!status.locked && status.user) return null
  const q = new URLSearchParams()
  if (status.locked) q.set('locked', '1')
  if (pathname && pathname !== '/') q.set('next', pathname)
  const qs = q.toString()
  return '/login' + (qs ? `?${qs}` : '')
}

const Ctx = createContext<SessionValue>({ status: null, apiUp: null, role: undefined, email: undefined, refresh: async () => {} })

export const useSession = () => useContext(Ctx)

/** Run `fn` when HyperProx answers again after it did not. For a page that reads its data once. */
export function useReconnected(fn: () => void): void {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const on = () => ref.current()
    window.addEventListener(RECONNECTED_EVENT, on)
    return () => window.removeEventListener(RECONNECTED_EVENT, on)
  }, [])
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [apiUp, setApiUp] = useState<boolean | null>(null)
  const wasDown = useRef(false)
  const pathname = usePathname()

  useEffect(() => { installAuthInterceptor() }, [])

  const refresh = useCallback(async () => {
    const r = await apiJson<AuthStatus>('/api/auth/status')
    if (r.body && typeof r.body === 'object' && 'locked' in r.body) {
      setStatus(r.body)
      const step = nextReachability(wasDown.current, true)
      wasDown.current = step.down
      setApiUp(true)
      // HyperProx is back after not answering: pages that read their data once read it again.
      if (step.reconnected) window.dispatchEvent(new Event(RECONNECTED_EVENT))
    } else {
      wasDown.current = nextReachability(wasDown.current, false).down
      setApiUp(false)
    }
  }, [])

  // Re-read on every navigation: a lock or a role change elsewhere shows up on the next click.
  useEffect(() => { if (!isPublicPath(pathname)) refresh() }, [pathname, refresh])

  // Ask again every few seconds: the live dot is whether HyperProx answers, not whether the browser is online.
  useEffect(() => {
    if (isPublicPath(pathname)) return undefined
    const tick = () => { if (document.visibilityState !== 'hidden') void refresh() }
    const id = setInterval(tick, POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [pathname, refresh])

  // Locked, or unlocked with no session of ours: the sign-in page is the only place to go (public pages excepted).
  useEffect(() => {
    const to = signInRedirect(status, pathname)
    if (to) window.location.assign(to)
  }, [status, pathname])

  return (
    <Ctx.Provider value={{ status, apiUp, role: status?.user?.role, email: status?.user?.email, refresh }}>
      {children}
    </Ctx.Provider>
  )
}
