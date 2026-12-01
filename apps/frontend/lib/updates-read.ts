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

export async function apiRead<T = any>(path: string, method = 'GET', payload?: unknown, opts: { everyMs?: number; maxTries?: number; sleep?: (ms: number) => Promise<void>; onReading?: (body: any) => void } = {}): Promise<ApiResult<T>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  let r = await apiJson<T>(path, method, payload)
  for (let i = 0; i < (opts.maxTries ?? 300) && isReading(r); i++) {
    opts.onReading?.(r.body)
    await sleep(opts.everyMs ?? 2000)
    r = await apiJson<T>(joinUrl(path), method, payload)
  }
  return r
}
