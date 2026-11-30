// Demo fixtures: the Templates page, on invented storage and guests.
import type { FixtureRoute } from './types'

const ok = (data: unknown) => ({ success: true, data })
const GB = 1024 ** 3
const targets = [{ node: 'pve1', storage: 'shared-nas', content: ['vztmpl', 'iso', 'import'], shared: true, freeGb: 4200, totalGb: 7200, active: true }]
const tile = (template: string, name: string, family: string, category: string, section: string, headline: string, hue: number, on: number) => ({
  template, name, family, version: '', section, category, headline, description: headline, arch: 'amd64', initials: name.slice(0, 2).toUpperCase(), hue,
  downloadedOn: on ? [{ storage: 'shared-nas', node: 'pve1', size: on }] : [],
})
const tiles = [
  tile('debian-13-standard_13.1-2_amd64.tar.zst', 'Debian 13', 'debian', 'debian', 'system', 'Debian 13 standard system image', 340, 124_000_000),
  tile('ubuntu-24.04-standard_24.04-2_amd64.tar.zst', 'Ubuntu 24.04', 'ubuntu', 'ubuntu', 'system', 'Ubuntu 24.04 LTS standard system image', 20, 130_000_000),
  tile('alpine-3.24-default_20261105_amd64.tar.xz', 'Alpine 3.24', 'alpine', 'alpine', 'system', 'Tiny, fast Alpine system image', 200, 0),
  tile('debian-12-turnkey-wordpress_18.0-1_amd64.tar.gz', 'WordPress', 'turnkey', 'web', 'turnkey', 'TurnKey WordPress', 160, 0),
  tile('debian-12-turnkey-nextcloud_18.0-1_amd64.tar.gz', 'Nextcloud', 'turnkey', 'files', 'turnkey', 'TurnKey Nextcloud', 210, 0),
]
const volumes = tiles.filter(t => t.downloadedOn.length).map(t => ({ volid: `shared-nas:vztmpl/${t.template}`, storage: 'shared-nas', node: 'pve1', name: t.template, size: t.downloadedOn[0].size, ctime: 0, shared: true, usedBy: [], usageKnown: false }))

export const TEMPLATE_ROUTES: FixtureRoute[] = [
  { path: '/api/templates/ct', get: () => ok({ node: 'pve1', tiles, categories: [{ id: 'debian', label: 'Debian', count: 1 }, { id: 'ubuntu', label: 'Ubuntu', count: 1 }, { id: 'alpine', label: 'Alpine', count: 1 }, { id: 'web', label: 'Websites and CMS', count: 1 }, { id: 'files', label: 'Files and sharing', count: 1 }], targets, downloaded: volumes }) },
  { path: '/api/templates/iso', get: () => ok({ volumes: [{ volid: 'shared-nas:iso/installer-13.iso', storage: 'shared-nas', node: 'pve1', name: 'installer-13.iso', size: 3 * GB, ctime: 0, shared: true, usedBy: [], usageKnown: true }], targets }) },
  { path: '/api/templates/vm', get: () => ok({ templates: [{ vmid: 9000, name: 'debian-13-cloud', node: 'pve1', cloudInit: true, cores: 2, memoryMb: 2048, disks: ['ceph:base-9000-disk-0,size=10G'], storage: ['ceph'], clones: [] }], candidates: [] }) },
  { path: '/api/templates/cloud', get: () => ok({ images: [{ id: 'debian-13-cloud', name: 'Debian 13 (trixie)', family: 'debian', version: '13', defaultUser: 'debian', initials: 'DE', hue: 340, host: 'cloud.debian.org' }], importTargets: targets, diskTargets: [{ ...targets[0], storage: 'ceph', content: ['images'] }], nextVmid: 120, templates: 1, bridges: ['vmbr0'] }) },
  { path: '/api/templates/sources', get: () => ok({ sources: { proxmox: true, turnkey: true, own: true, community: false } }) },
  { path: '/api/templates/vztmpl', get: () => ok({ volumes, targets }) },
  { path: '/api/templates/news', get: () => ok({ notes: [{ at: '2026-12-01T04:00:00Z', kind: 'new', section: 'turnkey', text: 'New: Odoo (TurnKey) 18.0-1.' }], lastRun: '2026-12-01T04:00:00Z', lastError: null, shortlist: ['gitlab', 'mediawiki', 'odoo'], removed: [] }) },
  { path: '/api/templates/turnkey', get: () => ok({ appliances: [] }) },
  { path: '/api/catalogue/plugin-requests', get: () => ok({ repo: 'example/repo', requests: [], fetchedAt: null, ok: false }) },
]
