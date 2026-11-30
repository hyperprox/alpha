// =============================================================================
//  HyperProx — what the Catalogue says about an app (sent by GET /api/catalogue as `info`)
//
//  The words and links come from the API (lib/catalogue-info.ts), so the card, the drawer, the docs and the website
//  all read the same thing. These are the plain functions the screens use.
// =============================================================================

import { oneLine } from './browse'

export interface AppInfo {
  summary: string
  description: string
  links: { website: string; docs: string; source: string | null; license: { spdx: string; url: string } }
  requirements: { cores: number; memoryMb: number; diskGb: number; minimum: { cores: number; memoryMb: number; diskGb: number }; note: string | null }
  whatHyperProxSetsUp: string[]
  plugin: string | null
  updates: string
}

/** The card's one line: the app's own summary, or the first sentence of the recipe's when there is none. */
export function cardSummary(r: { summary: string; info?: AppInfo | null }): string {
  return r.info?.summary ?? oneLine(r.summary)
}

/** The small links on a card: Website and Docs. Only https addresses are ever linked. */
export function quickLinks(info: AppInfo | null | undefined): Array<{ label: string; url: string }> {
  if (!info) return []
  return [{ label: 'Website', url: info.links.website }, { label: 'Docs', url: info.links.docs }].filter(l => /^https:\/\//.test(l.url))
}

/** Every link the drawer shows: the project's website, docs, source and licence. */
export function allLinks(info: AppInfo): Array<{ label: string; url: string }> {
  const l = info.links
  return [
    { label: 'Website', url: l.website }, { label: 'Docs', url: l.docs },
    ...(l.source ? [{ label: 'Source', url: l.source }] : []),
    { label: `Licence: ${l.license.spdx}`, url: l.license.url },
  ].filter(x => /^https:\/\//.test(x.url))
}

/** The plug-in's page, or null when the app has none. */
export const pluginHref = (info: AppInfo | null | undefined): string | null => info?.plugin && /^[a-z0-9][a-z0-9-]*$/.test(info.plugin) ? `/plugins/${info.plugin}` : null
