// =============================================================================
//  HyperProx — Ollama: a short list of well-known open models, and what each needs
//
//  Static on purpose. The sizes are the usual download at the common 4-bit quantisation, rounded; a model with a
//  longer prompt needs more than the figure shown. `fitOf` weighs one of them against the machine Ollama runs on.
// =============================================================================

export interface CatalogModel {
  /** The name `ollama pull` takes. */
  id: string
  name: string
  /** What it is good for, in a few plain words. */
  note: string
  /** The family it belongs to (the part of the name before the colon). */
  family: string
  /** Download size at about 4-bit, in GB. */
  sizeGb: number
  kind: 'chat' | 'code' | 'reasoning' | 'embedding'
}

export const CATALOG: CatalogModel[] = [
  { id: 'llama3.2:1b',      name: 'Llama 3.2 1B',      family: 'llama3.2',  sizeGb: 1.3,  kind: 'chat',      note: 'Tiny and quick. Fine for short answers on almost any machine.' },
  { id: 'llama3.2:3b',      name: 'Llama 3.2 3B',      family: 'llama3.2',  sizeGb: 2.0,  kind: 'chat',      note: 'A good first model for a machine with no GPU.' },
  { id: 'gemma3:4b',        name: 'Gemma 3 4B',        family: 'gemma3',    sizeGb: 3.3,  kind: 'chat',      note: 'Small and capable, understands pictures too.' },
  { id: 'qwen3:4b',         name: 'Qwen 3 4B',         family: 'qwen3',     sizeGb: 2.5,  kind: 'reasoning', note: 'Thinks before it answers; strong for its size.' },
  { id: 'phi4-mini',        name: 'Phi-4 mini',        family: 'phi4-mini', sizeGb: 2.5,  kind: 'reasoning', note: 'Compact and good at reasoning and instructions.' },
  { id: 'llama3.1:8b',      name: 'Llama 3.1 8B',      family: 'llama3.1',  sizeGb: 4.9,  kind: 'chat',      note: 'The well-tested all-rounder.' },
  { id: 'qwen3:8b',         name: 'Qwen 3 8B',         family: 'qwen3',     sizeGb: 5.2,  kind: 'reasoning', note: 'A step up in answers; wants a GPU or patience.' },
  { id: 'qwen2.5-coder:7b', name: 'Qwen 2.5 Coder 7B', family: 'qwen2.5-coder', sizeGb: 4.7, kind: 'code',   note: 'Writes and explains code.' },
  { id: 'gemma3:12b',       name: 'Gemma 3 12B',       family: 'gemma3',    sizeGb: 8.1,  kind: 'chat',      note: 'Noticeably better answers; needs a mid-size GPU.' },
  { id: 'qwen3:14b',        name: 'Qwen 3 14B',        family: 'qwen3',     sizeGb: 9.3,  kind: 'reasoning', note: 'Strong reasoning for a 16 GB GPU.' },
  { id: 'gpt-oss:20b',      name: 'gpt-oss 20B',       family: 'gpt-oss',   sizeGb: 14,   kind: 'reasoning', note: 'Large open model that runs on a 16 GB card.' },
  { id: 'qwen3:32b',        name: 'Qwen 3 32B',        family: 'qwen3',     sizeGb: 20,   kind: 'reasoning', note: 'Near the top for home use; needs a 24 GB card or lots of RAM.' },
  { id: 'nomic-embed-text', name: 'Nomic Embed Text',  family: 'nomic-embed-text', sizeGb: 0.3, kind: 'embedding', note: 'For search and document tools; it does not chat.' },
]

export interface HostFacts {
  /** The guest Ollama runs in (a name, never an address). */
  name: string | null
  ramBytes: number | null
  gpu: { vendor: string; via: string } | null
  /** Video memory when something reports it (a Prometheus GPU exporter), else null. */
  vramBytes: number | null
}

export type Fit = 'gpu' | 'cpu' | 'tight' | 'no' | 'unknown'
const GB = 1024 ** 3

/** What a model needs to run comfortably: its weights, a little for the prompt, and some headroom. */
export const needGb = (sizeGb: number) => sizeGb * 1.15 + 0.8

/** Where a model of this size would run: on the GPU, in RAM, barely, or not at all. */
export function fitOf(sizeGb: number, host: HostFacts | null): Fit {
  if (!host) return 'unknown'
  const need = needGb(sizeGb)
  if (host.vramBytes && host.vramBytes / GB >= need) return 'gpu'
  if (!host.ramBytes) return 'unknown'
  const ram = host.ramBytes / GB
  if (ram >= need + 1.5) return 'cpu'
  if (ram >= sizeGb) return 'tight'
  return 'no'
}

export const FIT_WORDS: Record<Fit, string> = {
  gpu: 'fits the GPU', cpu: 'fits in memory (CPU)', tight: 'a tight fit', no: 'too big', unknown: 'size only',
}

/** The model's family: the name before the colon. */
export const familyOf = (name: string) => name.split(':')[0].toLowerCase()

/** The same family's smaller catalogue models that fit, largest first. Empty when none does. */
export function smallerFitting(name: string, sizeBytes: number | null, host: HostFacts | null): CatalogModel[] {
  const fam = familyOf(name)
  const cap = sizeBytes ? sizeBytes / GB : Infinity
  return CATALOG.filter(m => m.family === fam && m.sizeGb < cap && m.id !== name && (fitOf(m.sizeGb, host) === 'gpu' || fitOf(m.sizeGb, host) === 'cpu'))
    .sort((a, b) => b.sizeGb - a.sizeGb)
}

/** A plain hint about a smaller quantisation of the same model, from the tag it carries. */
export function quantHint(name: string, quant: string | null): string {
  const q = (quant ?? name.split(':')[1] ?? '').toLowerCase()
  if (/fp16|f16|bf16|f32/.test(q)) return 'It is stored at full precision. A 4-bit version (q4_K_M) is about a quarter of the size.'
  if (/q8|q6|q5/.test(q)) return 'A 4-bit version (q4_K_M) is roughly half the size with little loss in answers.'
  if (/q4/.test(q)) return 'It is already 4-bit. Try q3_K_M, or the same model with fewer parameters.'
  return 'Look for a q4_K_M tag of the same model (about half the size of q8), or a version with fewer parameters.'
}
