// =============================================================================
//  HyperProx — Single sign-on: sign-ins in progress
//
//  One entry per browser that was sent to the identity provider: the PKCE verifier, the nonce, the state it must come back
//  with and where to go afterwards. In memory only, single use, ten minutes. The browser also carries a cookie naming its
//  own entry, so a return address someone else started (a login-CSRF attempt) is not accepted in this browser.
// =============================================================================

import { randomBytes, timingSafeEqual } from 'node:crypto'

export interface Flow { state: string; nonce: string; verifier: string; next: string; flowId: string; expiresAt: number }

export const FLOW_TTL_MS = 10 * 60_000
const MAX_FLOWS = 500
const flows = new Map<string, Flow>()

export const newId = (): string => randomBytes(24).toString('base64url')

function sweep(now: number): void {
  for (const [k, f] of flows) if (f.expiresAt <= now) flows.delete(k)
  while (flows.size >= MAX_FLOWS) { const first = flows.keys().next().value; if (first === undefined) break; flows.delete(first) }
}

export function startFlow(f: Omit<Flow, 'expiresAt'>, now = Date.now()): Flow {
  sweep(now)
  const flow = { ...f, expiresAt: now + FLOW_TTL_MS }
  flows.set(f.state, flow)
  return flow
}

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** The flow for this state, removed (single use), only when it has not expired and the browser's cookie names it. */
export function takeFlow(state: string, cookieFlowId: string, now = Date.now()): Flow | null {
  const f = flows.get(state)
  if (!f) return null
  flows.delete(state)
  if (f.expiresAt <= now) return null
  if (!cookieFlowId || !same(f.flowId, cookieFlowId)) return null
  return f
}

export function resetFlows(): void { flows.clear() }
export function flowCount(): number { return flows.size }
