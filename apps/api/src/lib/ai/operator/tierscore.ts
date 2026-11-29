// =============================================================================
//  Tier scoring by log-probability: which tier should this question start on?
//
//  The local model is shown the four tiers as lettered options and asked for ONE token. The server returns the
//  probabilities of its most likely first tokens (llama-server's /completion with n_probs); we keep the four option
//  letters and normalise them. No JSON is generated, so nothing can fail to parse, and it takes one short call.
//
//  This is advice, never authority:
//    - it only runs when the local model answers; offline, slow or confusing means `null` and the router uses its
//      existing class rules unchanged;
//    - a low top probability is also `null`;
//    - a scored "opus" is still only a start tier: the router asks for approval exactly as it does today;
//    - a failure here never moves a question up a tier. It simply is not used.
// =============================================================================

import { TIERS, type Tier } from './types'

export const SCORE_LETTERS: Record<string, Tier> = { A: 'local', B: 'haiku', C: 'sonnet', D: 'opus' }
export const DEFAULT_SCORE_MIN_CONFIDENCE = 0.6
/** The four letters together must hold at least this much of the first-token probability. */
export const MIN_OPTION_MASS = 0.3

export interface TierScore { tier: Tier; confidence: number; probs: Record<Tier, number> }
export type TierScorer = (text: string) => Promise<TierScore | null>

const RUBRIC =
  'Pick the cheapest assistant that can answer the question well.\n' +
  'A) local: a short lookup, a status check, a yes/no, or a common fault with a well-known fix.\n' +
  'B) haiku: a clear question that needs some reasoning over a few facts or a log excerpt.\n' +
  'C) sonnet: a hard fault with several moving parts, or writing a script, config or plan.\n' +
  'D) opus: a high-stakes or large design or migration question that needs the very best reasoning.\n' +
  'Reply with one letter: A, B, C or D.'

export function scorePrompt(question: string): { system: string; user: string } {
  return { system: RUBRIC, user: `Question:\n${question.slice(0, 1500)}\n\nWhich option?` }
}

/** The four option probabilities, normalised, from a llama-server /completion reply. Null if no option letter appears. */
export function parseScore(body: unknown): TierScore | null {
  const first = (body as any)?.completion_probabilities?.[0]
  const rows: Array<{ tok: unknown; p: number }> = []
  if (Array.isArray(first?.top_logprobs)) {
    for (const r of first.top_logprobs) if (Number.isFinite(r?.logprob)) rows.push({ tok: r.token, p: Math.exp(r.logprob) })
  } else if (Array.isArray(first?.probs)) {
    for (const r of first.probs) if (Number.isFinite(r?.prob)) rows.push({ tok: r.tok_str, p: r.prob })
  }
  const raw: Record<Tier, number> = { local: 0, haiku: 0, sonnet: 0, opus: 0 }
  let sum = 0
  for (const r of rows) {
    const tier = typeof r.tok === 'string' ? SCORE_LETTERS[r.tok.trim()] : undefined
    if (!tier) continue
    raw[tier] += r.p
    sum += r.p
  }
  // Ordinary words ("The") take most of the mass when the model is not answering with a letter: do not trust a sliver.
  if (!(sum >= MIN_OPTION_MASS)) return null
  const probs = {} as Record<Tier, number>
  for (const t of TIERS) probs[t] = raw[t] / sum
  const tier = TIERS.reduce<Tier>((m, t) => (probs[t] > probs[m] ? t : m), 'local')
  return { tier, confidence: probs[tier], probs }
}

export interface ScorerOptions {
  /** The local server's OpenAI-style address, for example http://10.0.0.5:8080/v1. The /v1 is dropped for /completion. */
  baseUrl: string
  apiKey?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/** One scoring call against a llama-server. Never throws: any problem is `null`. */
export async function scoreTierOptions(question: string, o: ScorerOptions): Promise<TierScore | null> {
  const f = o.fetchImpl ?? fetch
  const root = o.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
  if (!root) return null
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {}) }
  const budget = o.timeoutMs ?? 4000
  const ctl = new AbortController()
  let timer = setTimeout(() => ctl.abort(), budget)
  try {
    const { system, user } = scorePrompt(question)
    // Let the server apply the model's own chat template; fall back to a plain prompt if it cannot.
    let prompt = `${system}\n\n${user}\nAnswer:`
    try {
      const t = await f(`${root}/apply-template`, { method: 'POST', headers, signal: ctl.signal, body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) })
      if (!t.ok) void t.body?.cancel().catch(() => {})
      if (t.ok) { const p = (await t.json() as any)?.prompt; if (typeof p === 'string' && p) prompt = p }
    } catch { if (ctl.signal.aborted) return null }
    // Each call gets its own budget, so a slow template step cannot starve the completion.
    clearTimeout(timer); timer = setTimeout(() => ctl.abort(), budget)
    const res = await f(`${root}/completion`, {
      method: 'POST', headers, signal: ctl.signal,
      body: JSON.stringify({ prompt, n_predict: 1, n_probs: 20, temperature: 1, cache_prompt: true }),
    })
    if (!res.ok) { void res.body?.cancel().catch(() => {}); return null }
    return parseScore(await res.json())
  } catch { return null } finally { clearTimeout(timer) }
}

/** Wrap a scorer so a failure pauses it for a minute: an offline model costs one quick miss, not one per question. */
export function withCooldown(scorer: TierScorer, now: () => number = Date.now, pauseMs = 60_000): TierScorer {
  let until = 0
  return async text => {
    if (now() < until) return null
    const r = await scorer(text).catch(() => null)
    if (!r) until = now() + pauseMs
    return r
  }
}
