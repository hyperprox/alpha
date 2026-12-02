// Reads from the Updates API that look at machines. The server never makes a request wait for a slow read: after a
// moment it answers 202 { reading: true } and carries on in the background. These calls ask again, quietly, until the
// answer is ready, so a page shows "reading" instead of a timeout. See routes/updates.ts (inventoryWithin).

import { apiJson, type ApiResult } from '@/lib/api'

/** The same address asking to join the read already under way: `refresh` dropped (the read is the refresh), `join=1` added. */
export function joinUrl(path: string): string {
  const [base, qs = ''] = path.split('?')
  const q = new URLSearchParams(qs)
  q.delete('refresh'); q.set('join', '1')
  return `${base}?${q.toString()}`
}

export const isReading = (r: ApiResult<any>): boolean => r.ok && (r.body as any)?.reading === true

/** A dropped connection or a restarting server: worth asking again quietly before anyone is told. A 202 is neither. */
export const isTransient = (r: ApiResult<any>): boolean => !r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504 || r.code === 'api_timeout')

export async function apiRead<T = any>(path: string, method = 'GET', payload?: unknown, opts: { everyMs?: number; maxTries?: number; retries?: number; sleep?: (ms: number) => Promise<void>; onReading?: (body: any) => void } = {}): Promise<ApiResult<T>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  // One blip of the connection (a phone changing networks, the server restarting) is asked again, not shown.
  const ask = async (p: string): Promise<ApiResult<T>> => {
    let r = await apiJson<T>(p, method, payload)
    for (let i = 0; i < (opts.retries ?? 2) && isTransient(r); i++) { await sleep(1500); r = await apiJson<T>(p, method, payload) }
    return r
  }
  let r = await ask(path)
  for (let i = 0; i < (opts.maxTries ?? 300) && isReading(r); i++) {
    opts.onReading?.(r.body)
    await sleep(opts.everyMs ?? 2000)
    r = await ask(joinUrl(path))
  }
  return r
}
