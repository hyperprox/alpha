// A page that loads once and then fails (the server restarting, the network gone) must say when it will try again,
// and then really try. `useRetryWhile` calls `load` again every `everyMs` while `failing` is true, and when the tab
// is shown again; it stops the moment the page has data. Pages that already poll do not need it.
import { useEffect } from 'react'

export const RETRY_EVERY_MS = 10_000
export const RETRY_NOTE = 'Trying again every 10 seconds.'

/** True for an answer that says "the server is not there right now" (no connection, or a gateway error), not "no". */
export const isServerGone = (status: number) => status === 0 || status === 502 || status === 503 || status === 504

export function useRetryWhile(failing: boolean, load: () => void | Promise<unknown>, everyMs = RETRY_EVERY_MS) {
  useEffect(() => {
    if (!failing) return
    const t = setInterval(() => { void load() }, everyMs)
    const onShow = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [failing, load, everyMs])
}
