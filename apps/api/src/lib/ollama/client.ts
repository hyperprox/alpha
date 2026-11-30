// =============================================================================
//  HyperProx — Ollama: the HTTP client
//
//  Ollama has no login, so the address is all there is. It is the one saved on the AI page. A redirect is never
//  followed, an answer is read up to a limit, and an error carries Ollama's own words with every address taken out.
// =============================================================================

import { stripAddresses } from '../redact-addresses'
import { webAddressProblem } from '../plugin-host'

export interface OllamaIo {
  get(path: string, timeoutMs?: number): Promise<any>
  post(path: string, body: Record<string, unknown>, timeoutMs?: number): Promise<any>
  del(path: string, body: Record<string, unknown>, timeoutMs?: number): Promise<any>
  /** A streaming call: one JSON object per line, handed over as it arrives. Resolves when the stream ends. */
  stream(path: string, body: Record<string, unknown>, onLine: (o: any) => void, opts?: { signal?: AbortSignal }): Promise<void>
}

export class OllamaHttpError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'OllamaHttpError' }
}

const MAX_BYTES = 8 * 1024 * 1024
const clean = (s: string) => stripAddresses(s.replace(/[\u0000-\u001f]/g, ' ')).slice(0, 200)

/** The address as a base, or the reason it cannot be used. */
export function baseOf(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').trim().replace(/\/+$/, '')
  return t && !webAddressProblem('The Ollama address', t) ? t : null
}

async function failure(res: Response): Promise<OllamaHttpError> {
  const text = await res.text().catch(() => '')
  let msg = ''
  try { msg = String(JSON.parse(text)?.error ?? '') } catch { /* not JSON */ }
  return new OllamaHttpError(res.status, clean(msg || `Ollama answered ${res.status}`))
}

export function ollamaIo(rawBase: string, fetchImpl: typeof fetch = fetch): OllamaIo {
  const base = baseOf(rawBase)
  if (!base) throw new Error('The Ollama address is not a web address.')
  const url = (p: string) => `${base}${p.startsWith('/') ? p : `/${p}`}`

  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, body: Record<string, unknown> | undefined, timeoutMs = 15_000): Promise<any> {
    const res = await fetchImpl(url(path), {
      method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (res.status >= 300 && res.status < 400) throw new OllamaHttpError(res.status, 'Ollama answered with a redirect, which is not followed.')
    if (!res.ok) throw await failure(res)
    const text = (await res.text()).slice(0, MAX_BYTES)
    if (!text.trim()) return null
    try { return JSON.parse(text) } catch { /* a stream of one line per object: take the last */ }
    const last = text.trim().split('\n').filter(Boolean).pop()
    try { return JSON.parse(last ?? '') } catch { throw new OllamaHttpError(502, 'Ollama did not answer in JSON.') }
  }

  return {
    get: (p, t) => call('GET', p, undefined, t),
    post: (p, b, t) => call('POST', p, b, t),
    del: (p, b, t) => call('DELETE', p, b, t),
    async stream(path, body, onLine, opts = {}) {
      const res = await fetchImpl(url(path), {
        method: 'POST', redirect: 'manual', signal: opts.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(body),
      })
      if (res.status >= 300 && res.status < 400) throw new OllamaHttpError(res.status, 'Ollama answered with a redirect, which is not followed.')
      if (!res.ok) throw await failure(res)
      if (!res.body) return
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      const feed = (line: string) => { const t = line.trim(); if (!t) return; try { onLine(JSON.parse(t)) } catch { /* a partial line is dropped */ } }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        if (buf.length > MAX_BYTES) throw new OllamaHttpError(502, 'Ollama sent a line that is too long.')
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) { feed(buf.slice(0, i)); buf = buf.slice(i + 1) }
      }
      feed(buf)
    },
  }
}
