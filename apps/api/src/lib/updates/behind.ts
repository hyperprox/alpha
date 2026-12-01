// =============================================================================
//  HyperProx — Updates: what a run leaves behind, said plainly
//
//  Pure helpers. A package that is held, required held, or a kernel package on a node that keeps its kernel where it
//  is, is "held by policy": it is never installed, so it is never "behind". Anything else a run could not install is
//  "kept back" (apt wants something new or removed first) or "still pending". A run never reports a plain "ok" for a
//  node or guest that was left in one of those states, and a node is never left out of a plan without a line saying why.
// =============================================================================

import { isGuardedKernelPackage } from './commands'

export interface LeftBehind { target: string; heldByPolicy: string[]; keptBack: string[]; pending: string[] }

/** Marker line a node or guest step writes into its output; the report reads it back. */
export const LEFT_MARK = 'HP_LEFT '

export function splitHeld(names: string[], o: { held: string[]; requireHolds: string[]; guarded: boolean }): { heldByPolicy: string[]; behind: string[] } {
  const heldByPolicy: string[] = []
  const behind: string[] = []
  for (const n of names) {
    if (o.held.includes(n) || o.requireHolds.includes(n) || (o.guarded && isGuardedKernelPackage(n))) heldByPolicy.push(n)
    else behind.push(n)
  }
  return { heldByPolicy: [...new Set(heldByPolicy)].sort(), behind: [...new Set(behind)].sort() }
}

export function leftLine(l: Omit<LeftBehind, 'target'>): string {
  return `${LEFT_MARK}held=${l.heldByPolicy.join(',')};kept=${l.keptBack.join(',')};pending=${l.pending.join(',')}`
}

export function parseLeft(target: string, output: string | null | undefined): LeftBehind | null {
  const m = /^HP_LEFT held=([^;]*);kept=([^;]*);pending=(.*)$/m.exec(output ?? '')
  if (!m) return null
  const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean)
  const l = { target, heldByPolicy: list(m[1]), keptBack: list(m[2]), pending: list(m[3]) }
  return l.heldByPolicy.length || l.keptBack.length || l.pending.length ? l : null
}

/** One sentence per machine; `behind` is true when anything besides policy holds remains. */
export function leftSentence(l: LeftBehind): string {
  const parts = [
    l.pending.length ? `still pending: ${l.pending.join(', ')}` : '',
    l.keptBack.length ? `kept back (apt needs something it will not remove or hold): ${l.keptBack.join(', ')}` : '',
    l.heldByPolicy.length ? `held by policy (not behind): ${l.heldByPolicy.join(', ')}` : '',
  ].filter(Boolean)
  return `${l.target}: ${parts.join('; ')}`
}
export const isBehind = (l: LeftBehind) => l.pending.length > 0 || l.keptBack.length > 0

/** For every online node the plan has no step for, one line saying why. A node never just disappears. */
export function leftOutNodeNotes(nodes: { node: string; online: boolean; factsUnknown?: boolean; held?: string[]; keptBack?: string[]; heldPending?: string[] }[],
                                 planned: Set<string>, why: (node: string) => string | null): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (!n.online || planned.has(n.node)) continue
    const refused = why(n.node)
    const held = n.heldPending ?? []
    const kept = n.keptBack ?? []
    out.push(`${n.node}: not in this plan — ${refused ?? (held.length || kept.length ? 'nothing it can install' : 'up to date')}` +
      (held.length ? `; held by policy, not behind: ${held.join(', ')}` : '') + (kept.length ? `; kept back: ${kept.join(', ')}` : ''))
  }
  return out
}
