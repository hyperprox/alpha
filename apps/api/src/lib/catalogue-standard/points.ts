// =============================================================================
//  HyperProx — the Catalogue standard: the seven points and which recipe they apply to
//
//  An app is not installed until it has: (1) a web address, proxy host and certificate, (2) its login in the
//  vault, (3) a backup, (4) monitoring with alerts, (5) a place under the update policy, (6) a plug-in panel
//  where a plug-in exists, and (7) for media apps, a connection to the media library.
//
//  This file is data and pure rules only. Whether a point holds for one installed guest is read in check.ts;
//  making it hold is fix.ts. A point that cannot apply to a recipe says why, in words, so "not applicable" is
//  never a quiet way of skipping one.
// =============================================================================

import type { CatalogueRecipe } from '../catalogue'
import { MEDIA_RECIPES as MEDIA_FOLDER_RECIPES } from '../media-folders/logic'

export const POINTS = ['address', 'vault', 'backup', 'monitoring', 'updates', 'plugin', 'media', 'accelerator'] as const
export type PointId = typeof POINTS[number]

export const POINT_LABEL: Record<PointId, string> = {
  address:    'Web address, proxy host and certificate',
  vault:      'Login kept in the vault',
  backup:     'Backup',
  monitoring: 'Monitoring with alerts',
  updates:    'Place under the update policy',
  plugin:     'Plug-in panel',
  media:      'Connected to your media library',
  accelerator: 'Accelerator (optional)',
}

export type PointState = 'ok' | 'missing' | 'na' | 'unknown'

/** What the page offers beside a missing point. */
export interface FixOffer {
  label: 'Set this up'
  /** action: POST it (confirmed on the page). link: a page where the person does the part HyperProx cannot. */
  kind: 'action' | 'link'
  href?: string
  /** address only: the page asks for the zone, the name and the proxy first (the same block the wizard uses). */
  needs?: 'name'
}

export interface PointResult {
  id: PointId
  label: string
  state: PointState
  detail: string
  fix?: FixOffer
  /** True for a point that is never counted against an app (the accelerator: the default is none). */
  optional?: boolean
}

/** Recipes that need a media library: the Media folders step's own list (lib/media-folders) plus the workers that share their server's library. */
export const MEDIA_RECIPES: ReadonlySet<string> = new Set([...MEDIA_FOLDER_RECIPES, 'unmanic-worker', 'tdarr-node'])

export type GpuUse = 'transcoding' | 'inference' | 'detection'
/** What a recipe can use a graphics card or accelerator for. Not listed: it cannot use one. */
export const GPU_USE: Record<string, GpuUse[]> = {
  jellyfin: ['transcoding'], plex: ['transcoding'], unmanic: ['transcoding'], 'unmanic-worker': ['transcoding'],
  tdarr: ['transcoding'], 'tdarr-node': ['transcoding'], immich: ['inference'], ollama: ['inference'], 'open-webui': ['inference'],
}
/** Never counted against an app. */
export const OPTIONAL_POINTS: ReadonlySet<PointId> = new Set<PointId>(['accelerator'])

const NO_PAGE_PROXY = 'A reverse proxy is the front door itself: it has no page to put behind another proxy.'
const ADMIN_INTERNAL = 'Its admin page stays on the network on purpose: a public name would expose a service that changes things for every device.'
const NO_WEB = 'It has no web page, so there is nothing to give a name or a certificate.'
const INTERNAL_TOOL = 'An internal tool for the server it serves: it is kept on the network, not given a public name.'
const NO_LOGIN = 'It has no login of its own.'

/** Points that cannot apply to a recipe, with the reason shown on the page. Everything not listed applies. */
export const NOT_APPLICABLE: Record<string, Partial<Record<PointId, string>>> = {
  'nginx-proxy-manager': { address: NO_PAGE_PROXY, media: 'Not a media app.' },
  nginx:   { address: NO_PAGE_PROXY, vault: NO_LOGIN },
  caddy:   { address: NO_PAGE_PROXY, vault: NO_LOGIN },
  envoy:   { address: NO_PAGE_PROXY, vault: NO_LOGIN },
  haproxy: { address: NO_PAGE_PROXY },
  ollama:  { address: 'It is an API with no web page of its own; Open WebUI is its front end.', vault: 'It has no login: it answers on the network only.' },
  tautulli: { address: INTERNAL_TOOL },
  'proxmox-backup-server': { address: 'The backup server\'s admin page stays on the network on purpose.' },
  nextcloud: { address: 'Its public name has to be added to Nextcloud\'s trusted domains too, which HyperProx cannot do yet; give it a name by hand on the Proxy page.' },
  homepage: { vault: NO_LOGIN },
  'static-site': { vault: NO_LOGIN },
  plex:     { address: 'Plex has its own remote access; its page is kept off the proxy.', vault: 'Plex signs in with a Plex account, not a login HyperProx makes; its token is kept by the Plex plug-in.' },
  unmanic:  { address: INTERNAL_TOOL, vault: NO_LOGIN },
  'unmanic-worker': { address: NO_WEB, vault: NO_LOGIN },
  tdarr:    { address: INTERNAL_TOOL, vault: NO_LOGIN },
  'tdarr-node': { address: NO_WEB, vault: NO_LOGIN },
  pihole:   { address: ADMIN_INTERNAL },
  'adguard-home': { address: ADMIN_INTERNAL },
  '3proxy': { address: NO_WEB },
  'apt-cacher-ng': { address: INTERNAL_TOOL, vault: NO_LOGIN },
  k3s:      { address: 'Its API is not a web page; it is reached with a kubeconfig.' },
  'k3s-agent': { address: NO_WEB, vault: 'It joins with a token HyperProx already holds in the vault with its server.' },
  'home-assistant': { updates: 'Home Assistant OS updates itself from its own page; the guest has no package manager for HyperProx to run.', media: 'Not a media app.' },
}

export interface Applicability { applies: boolean; reason?: string }

/** Which points apply to a recipe, and for the ones that do not, why. */
export function applicability(recipe: Pick<CatalogueRecipe, 'id' | 'category'>, pluginId: string | null): Record<PointId, Applicability> {
  const na = NOT_APPLICABLE[recipe.id] ?? {}
  const out = {} as Record<PointId, Applicability>
  for (const p of POINTS) {
    let reason = na[p]
    if (!reason && p === 'plugin' && !pluginId) reason = 'No plug-in exists for this app yet.'
    if (!reason && p === 'media' && !MEDIA_RECIPES.has(recipe.id)) reason = 'Not a media app.'
    if (!reason && p === 'accelerator' && !GPU_USE[recipe.id]) reason = 'It cannot use a graphics card or accelerator.'
    out[p] = reason ? { applies: false, reason } : { applies: true }
  }
  return out
}

/** The vault item an install keeps its login in (lib/catalogue-installer: apps/<recipe>-<vmid>). */
export const vaultProviderOf = (recipeId: string, vmid: number) => `${recipeId}-${vmid}`
