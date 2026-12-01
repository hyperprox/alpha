// =============================================================================
//  HyperProx — a read that never keeps a page waiting
//
//  Some reads ask a device or a whole cluster and take seconds to minutes. `StaleCache.get` answers from the last
//  result at once, and when that is older than `freshMs` it also starts one refresh in the background (never two at
//  a time). With nothing kept yet it waits `waitMs` for the first read and then says `pending`: the caller answers
//  "still reading" and the page asks again. A failed read is thrown to the caller only when there is nothing kept
//  to show; otherwise the kept result stays and the next request tries again.
// =============================================================================

export type Cached<T> = { value: T; stale: boolean; at: number } | { pending: true }

export class StaleCache<T> {
  private kept = new Map<string, { at: number; value: T }>()
  private flights = new Map<string, Promise<T>>()

  constructor(private o: { freshMs: number; waitMs: number; now?: () => number; max?: number }) {}

  private now(): number { return this.o.now ? this.o.now() : Date.now() }

  private start(key: string, load: () => Promise<T>): Promise<T> {
    let p = this.flights.get(key)
    if (!p) {
      p = load().then(v => {
        if (this.kept.size >= (this.o.max ?? 200) && !this.kept.has(key)) this.kept.delete(this.kept.keys().next().value as string)
        this.kept.set(key, { at: this.now(), value: v })
        return v
      }).finally(() => { this.flights.delete(key) })
      p.catch(() => undefined)
      this.flights.set(key, p)
    }
    return p
  }

  async get(key: string, load: () => Promise<T>): Promise<Cached<T>> {
    const hit = this.kept.get(key)
    if (hit) {
      const stale = this.now() - hit.at >= this.o.freshMs
      if (stale) this.start(key, load)
      return { value: hit.value, stale, at: hit.at }
    }
    const p = this.start(key, load)
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = await Promise.race([p.then(v => ({ v })), new Promise<null>(res => { timer = setTimeout(() => res(null), this.o.waitMs) })])
    if (timer) clearTimeout(timer)
    return waited ? { value: waited.v, stale: false, at: this.now() } : { pending: true }
  }

  /** Forget what is kept (HyperProx locked, or a change made it wrong). Reads under way finish and are kept. */
  clear(): void { this.kept.clear() }
}
