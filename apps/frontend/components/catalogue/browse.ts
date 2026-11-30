// =============================================================================
//  HyperProx — the Catalogue's list, as plain functions
//
//  The Catalogue is a long list, so it is read in rows: one line each, grouped under its category, with the full
//  description in a drawer. These are the pieces that do not need a screen: the one mono line of requirements, the
//  groups, and the "Installed" filter.
// =============================================================================

export interface Browsable {
  id: string; name: string; category: string; categoryLabel?: string; port: number; needsDocker?: boolean; vm?: boolean
  defaults: { cores: number; memoryMb: number; diskGb: number }
  installedAt?: string | null
}

/** "1 core · 512 MB · 4 GB · :80": what a fresh install is given, in one line. */
export function requirementsLine(r: Pick<Browsable, 'defaults' | 'port'>): string {
  const { cores, memoryMb, diskGb } = r.defaults
  const mem = memoryMb >= 1024 && memoryMb % 1024 === 0 ? `${memoryMb / 1024} GB RAM` : `${memoryMb} MB`
  return [`${cores} ${cores === 1 ? 'core' : 'cores'}`, mem, `${diskGb} GB`, r.port ? `:${r.port}` : null].filter(Boolean).join(' · ')
}

/** The first sentence of a summary, so a row stays one line even when the summary is long. */
export function oneLine(s: string): string {
  const m = s.match(/^.*?[.!?](?=\s|$)/)
  return (m ? m[0] : s).trim()
}

export interface Group<T> { category: string; label: string; items: T[] }

/** Recipes grouped by category, in the order the categories first appear. */
export function groupByCategory<T extends Browsable>(rs: T[], labelOf: (r: T) => string): Group<T>[] {
  const out: Group<T>[] = []
  for (const r of rs) {
    let g = out.find(x => x.category === r.category)
    if (!g) { g = { category: r.category, label: labelOf(r), items: [] }; out.push(g) }
    g.items.push(r)
  }
  return out
}

/** The category chips' filter: 'all', 'installed' (running here or configured), or one category. */
export function matchesFilter(r: Browsable, filter: string, isHere: boolean): boolean {
  if (filter === 'all') return true
  if (filter === 'installed') return isHere
  return r.category === filter
}
