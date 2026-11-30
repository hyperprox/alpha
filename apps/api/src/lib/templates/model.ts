// =============================================================================
//  HyperProx — Templates: the pure parts
//
//  What Proxmox calls a template comes in three kinds: a container template (a
//  tar archive a container is unpacked from), an ISO image (an installer disc),
//  and a VM template (a stopped VM turned into a base that is cloned). This file
//  turns what Proxmox answers into tiles a person can browse, checks what a
//  person types before anything is sent, and finds what still uses a volume.
//  It reaches nothing: the cluster reads and writes are in service.ts.
// =============================================================================

export type TemplateKind = 'vztmpl' | 'iso'

/** One entry of Proxmox's appliance list (GET /nodes/{node}/aplinfo), as it answers. */
export interface AplInfo {
  template?: string; package?: string; headline?: string; description?: string; os?: string; version?: string
  section?: string; type?: string; infopage?: string; source?: string; architecture?: string; sha512sum?: string
}

export interface CtTile {
  /** The file name Proxmox downloads, e.g. alpine-3.24-default_20261105_amd64.tar.xz. */
  template: string
  name: string
  /** debian, ubuntu, alpine, ... or the appliance's own name for TurnKey. */
  family: string
  version: string
  section: 'system' | 'turnkey' | 'mail'
  category: string
  headline: string
  description: string
  arch: string
  infopage?: string
  initials: string
  /** 0..359, so a family always has the same colour. */
  hue: number
}

export const CATEGORY_LABELS: Record<string, string> = {
  debian: 'Debian', ubuntu: 'Ubuntu', alpine: 'Alpine', rhel: 'Rocky, Alma and CentOS', fedora: 'Fedora', arch: 'Arch',
  other: 'Other systems', web: 'Websites and CMS', data: 'Databases', files: 'Files and sharing', dev: 'Development',
  network: 'Network and security', media: 'Media', mail: 'Mail and groupware', tools: 'Other appliances',
}
const SYSTEM_FAMILY: Array<[RegExp, string]> = [
  [/^debian/, 'debian'], [/^ubuntu/, 'ubuntu'], [/^alpine/, 'alpine'], [/^(rocky|alma|centos)/, 'rhel'],
  [/^fedora/, 'fedora'], [/^arch/, 'arch'],
]
const APPLIANCE: Array<[RegExp, string]> = [
  [/wordpress|drupal|joomla|concrete5|ghost|mediawiki|dokuwiki|moodle|odoo|prestashop|magento|lamp|lapp|django|node|rails|tomcat|php|web/, 'web'],
  [/mysql|mariadb|postgres|mongo|redis|couch|influx|sql|phpmyadmin|adminer|database/, 'data'],
  [/nextcloud|owncloud|file|samba|seafile|syncthing|torrent|nas|pydio|filer/, 'files'],
  [/git|redmine|trac|jenkins|ansible|jira|build|ci|sonar|bugzilla|phabricator|code|docker|registry/, 'dev'],
  [/vpn|firewall|openvpn|wireguard|pfsense|proxy|dns|ldap|openldap|auth|asterisk|nagios|monitor|zabbix|observium|pihole|torrent/, 'network'],
  [/plex|media|gallery|emby|jellyfin|moviedb|photo|music|video/, 'media'],
  [/mail|roundcube|postfix|zimbra|group|kolab|openxchange|collab/, 'mail'],
]

/** "turnkey-wordpress" -> "WordPress"-ish: the package name without its prefix, words capitalised. */
const nice = (s: string) => s.replace(/^turnkey-/, '').split(/[-_]/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ')

export function initialsOf(name: string): string {
  const w = name.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!w.length) return '?'
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase()
}

export function hueOf(key: string): number {
  let h = 0
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

/** The architecture in a template file name (…_amd64.tar.zst), or '' when it names none. */
export function archOfName(file: string): string {
  return /_(amd64|arm64|armhf|i386|riscv64|ppc64el|s390x)(?:\.|$)/.exec(file)?.[1] ?? ''
}

export function ctTileOf(a: AplInfo): CtTile | null {
  const template = String(a.template ?? '')
  if (!/^[A-Za-z0-9._+-]{1,160}$/.test(template) || !/\.tar\.(gz|xz|zst)$/.test(template)) return null
  const pkg = String(a.package ?? template.split('_')[0])
  const turnkey = a.section === 'turnkeylinux' || /turnkey/.test(template)
  const section: CtTile['section'] = turnkey ? 'turnkey' : a.section === 'mail' ? 'mail' : 'system'
  const os = String(a.os ?? '')
  let family = os.replace(/-?[\d.]+$/, '') || os
  let category = 'other'
  let name: string
  if (section === 'system') {
    category = SYSTEM_FAMILY.find(([re]) => re.test(os || pkg))?.[1] ?? 'other'
    name = `${nice(family || pkg)} ${String(a.version ?? '').split('-')[0] || (os.match(/[\d.]+$/)?.[0] ?? '')}`.trim()
  } else {
    const app = pkg.replace(/^turnkey-/, '')
    category = section === 'mail' ? 'mail' : APPLIANCE.find(([re]) => re.test(app))?.[1] ?? 'tools'
    name = String(a.headline ?? '').replace(/^TurnKey\s+/i, '') || nice(pkg)
    family = turnkey ? 'turnkey' : 'mail'
  }
  return {
    template, name, family, version: String(a.version ?? ''), section, category,
    headline: String(a.headline ?? name), description: String(a.description ?? a.headline ?? ''),
    arch: String(a.architecture ?? archOfName(template) ?? 'amd64') || 'amd64',
    ...(a.infopage ? { infopage: String(a.infopage) } : {}),
    initials: initialsOf(name), hue: hueOf(section === 'system' ? family : name),
  }
}

/** Tiles for one CPU architecture, newest version first within a family, one entry per file. */
export function ctTiles(list: AplInfo[], arch: string): CtTile[] {
  const seen = new Set<string>()
  const out: CtTile[] = []
  for (const a of Array.isArray(list) ? list : []) {
    if ((a?.type && a.type !== 'lxc')) continue
    const t = ctTileOf(a)
    if (!t || seen.has(t.template) || (t.arch && t.arch !== arch)) continue
    seen.add(t.template); out.push(t)
  }
  return out.sort((x, y) => x.category.localeCompare(y.category) || x.family.localeCompare(y.family) ||
    y.version.localeCompare(x.version, undefined, { numeric: true }) || x.name.localeCompare(y.name))
}

export function searchTiles<T extends { name: string; headline?: string; description?: string; template?: string; family?: string }>(tiles: T[], q: string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return tiles
  return tiles.filter(t => { const hay = `${t.name} ${t.headline ?? ''} ${t.description ?? ''} ${t.template ?? ''} ${t.family ?? ''}`.toLowerCase(); return words.every(w => hay.includes(w)) })
}

// ── volumes ──────────────────────────────────────────────────────────────────

/** "nas:vztmpl/alpine.tar.xz" -> { storage, content, file }. */
export function parseVolid(volid: string): { storage: string; content: string; file: string } | null {
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):(vztmpl|iso|import)\/([A-Za-z0-9][A-Za-z0-9._+ -]{0,200})$/.exec(String(volid ?? ''))
  return m ? { storage: m[1], content: m[2], file: m[3] } : null
}

export interface Volume { volid: string; storage: string; node: string; name: string; size: number; ctime: number; format?: string; shared: boolean; usedBy: string[]; usageKnown: boolean }

/** Guests whose config names this volume as an ISO or disk. Container templates are not recorded in a container's
 *  config once it is created, so for those nothing is detectable and `usageKnown` says so. */
export function guestsUsing(volid: string, kind: TemplateKind, guests: Array<{ vmid: number; name?: string; type: string; config: Record<string, unknown> | null }>): { usedBy: string[]; usageKnown: boolean } {
  if (kind === 'vztmpl') return { usedBy: [], usageKnown: false }
  const usedBy: string[] = []
  let unread = 0
  for (const g of guests) {
    if (!g.config) { unread++; continue }
    if (Object.values(g.config).some(v => typeof v === 'string' && v.split(',')[0].trim() === volid)) usedBy.push(`${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid}${g.name ? ` (${g.name})` : ''}`)
  }
  return { usedBy, usageKnown: unread === 0 }
}

/** Linked clones keep reading the template's disk: any guest disk that points at base-<id>-disk-N. */
export function linkedClonesOf(templateVmid: number, guests: Array<{ vmid: number; type: string; config: Record<string, unknown> | null }>): number[] {
  const re = new RegExp(`(^|[:/])base-${templateVmid}-disk-\\d+(/|,|$)`)
  const out: number[] = []
  for (const g of guests) {
    if (g.vmid === templateVmid || !g.config) continue
    if (Object.entries(g.config).some(([k, v]) => /^(scsi|sata|virtio|ide|efidisk|tpmstate|unused)\d+$/.test(k) && typeof v === 'string' && re.test(v))) out.push(g.vmid)
  }
  return out
}

// ── downloading from a URL ───────────────────────────────────────────────────

export const CHECKSUM_LENGTH: Record<string, number> = { sha256: 64, sha384: 96, sha512: 128 }

export interface UrlDownloadInput { url?: unknown; filename?: unknown; checksum?: unknown; algorithm?: unknown; noChecksum?: unknown }
export interface UrlDownload { url: string; filename: string; checksum?: string; algorithm?: string; verified: boolean }

const EXT: Record<TemplateKind, RegExp> = { iso: /\.(iso|img)$/i, vztmpl: /\.tar\.(gz|xz|zst)$/i }
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}$/

/** A host the node must not be sent to: itself, link-local (cloud metadata) and the like. LAN addresses are allowed:
 *  a NAS on the local network is a normal place to keep an image. */
export function forbiddenHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '::' || h === '::1') return true
  if (/^127\./.test(h) || /^169\.254\./.test(h) || /^fe80:/i.test(h) || /^(::ffff:)?(127|169\.254)\./.test(h)) return true
  return false
}

export function validateUrlDownload(kind: TemplateKind, i: UrlDownloadInput): { value?: UrlDownload; errors: string[] } {
  const errors: string[] = []
  let u: URL | null = null
  try { u = new URL(String(i.url ?? '').trim()) } catch { errors.push('That is not a web address.') }
  if (u) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') errors.push('Only http and https addresses can be downloaded.')
    if (u.username || u.password) errors.push('The address must not carry a user name or password.')
    if (forbiddenHost(u.hostname)) errors.push('That address points at the node itself, which is not a place to download from.')
  }
  let filename = typeof i.filename === 'string' && i.filename.trim() ? i.filename.trim() : decodeURIComponent(u?.pathname.split('/').filter(Boolean).pop() ?? '')
  if (!FILE_RE.test(filename) || !EXT[kind].test(filename)) {
    errors.push(kind === 'iso' ? 'The file name must end in .iso (or .img) and use only letters, digits, dots, dashes and underscores.' : 'The file name must end in .tar.gz, .tar.xz or .tar.zst and use only letters, digits, dots, dashes and underscores.')
  }
  const checksum = typeof i.checksum === 'string' ? i.checksum.trim().toLowerCase() : ''
  const algorithm = typeof i.algorithm === 'string' ? i.algorithm.trim().toLowerCase() : checksum.length === 128 ? 'sha512' : 'sha256'
  if (checksum) {
    if (!CHECKSUM_LENGTH[algorithm]) errors.push('The checksum type must be sha256, sha384 or sha512.')
    else if (!new RegExp(`^[0-9a-f]{${CHECKSUM_LENGTH[algorithm]}}$`).test(checksum)) errors.push(`A ${algorithm} checksum is ${CHECKSUM_LENGTH[algorithm]} hexadecimal characters.`)
  } else if (i.noChecksum !== true) {
    errors.push('Paste the checksum the publisher lists, or tick "download without checking" to go ahead unverified.')
  } else if (u?.protocol === 'http:') {
    errors.push('A plain http download with no checksum cannot be trusted. Use https or give a checksum.')
  }
  if (errors.length || !u) return { errors }
  return { value: { url: u.toString(), filename, ...(checksum ? { checksum, algorithm } : {}), verified: Boolean(checksum) }, errors }
}

/** The last percentage in a task log ("… 45% …"), or null. */
export function progressOf(lines: string[]): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const all = [...lines[i].matchAll(/(\d{1,3}(?:\.\d+)?)%/g)]
    if (all.length) { const v = Number(all[all.length - 1][1]); if (v >= 0 && v <= 100) return v }
  }
  return null
}

// ── cloud images ─────────────────────────────────────────────────────────────

export interface CloudImage {
  id: string; name: string; family: 'debian' | 'ubuntu'; version: string; url: string; sumsUrl: string; algorithm: 'sha256' | 'sha512'
  /** The name the file is saved under (Proxmox only imports .qcow2, .raw and .vmdk). */
  file: string; defaultUser: string; initials: string; hue: number
}
const img = (id: string, name: string, family: 'debian' | 'ubuntu', version: string, url: string, sumsUrl: string, algorithm: 'sha256' | 'sha512', user: string): CloudImage =>
  ({ id, name, family, version, url, sumsUrl, algorithm, file: `${id}.qcow2`, defaultUser: user, initials: initialsOf(name), hue: hueOf(family) })

/** The publishers' own "latest" images. The checksum is read from the publisher's signed-in-place SUMS file at plan time. */
export const CLOUD_IMAGES: CloudImage[] = [
  img('debian-13-cloud', 'Debian 13 (trixie)', 'debian', '13', 'https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2', 'https://cloud.debian.org/images/cloud/trixie/latest/SHA512SUMS', 'sha512', 'debian'),
  img('debian-12-cloud', 'Debian 12 (bookworm)', 'debian', '12', 'https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2', 'https://cloud.debian.org/images/cloud/bookworm/latest/SHA512SUMS', 'sha512', 'debian'),
  img('ubuntu-24.04-cloud', 'Ubuntu 24.04 LTS (noble)', 'ubuntu', '24.04', 'https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img', 'https://cloud-images.ubuntu.com/noble/current/SHA256SUMS', 'sha256', 'ubuntu'),
  img('ubuntu-22.04-cloud', 'Ubuntu 22.04 LTS (jammy)', 'ubuntu', '22.04', 'https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-amd64.img', 'https://cloud-images.ubuntu.com/jammy/current/SHA256SUMS', 'sha256', 'ubuntu'),
]

/** The checksum a SUMS file lists for one file ("<hex>  name" or "<hex> *name"), or null. */
export function checksumFromSums(text: string, file: string, algorithm: 'sha256' | 'sha512'): string | null {
  for (const line of String(text ?? '').split('\n')) {
    const m = /^([0-9a-f]{64,128})\s+\*?(.+?)\s*$/i.exec(line.trim())
    if (m && m[2].replace(/^\.\//, '') === file && m[1].length === CHECKSUM_LENGTH[algorithm]) return m[1].toLowerCase()
  }
  return null
}

// ── cloud-init and network strings ───────────────────────────────────────────

/** Replace bridge, VLAN tag and firewall flag in a VM net line ("virtio=AA:BB:..,bridge=vmbr0"), keeping model and MAC. */
export function rewriteVmNet(old: string | undefined, o: { bridge: string; vlan?: number; firewall?: boolean }): string {
  const parts = String(old ?? '').split(',').filter(Boolean)
  const model = parts.find(p => /^(virtio|e1000|e1000e|rtl8139|vmxnet3)(=|$)/.test(p)) ?? 'virtio'
  const rest = parts.filter(p => p !== model && !/^(bridge|tag|firewall)=/.test(p))
  return [model, ...rest, `bridge=${o.bridge}`, ...(o.vlan ? [`tag=${o.vlan}`] : []), ...(o.firewall ? ['firewall=1'] : [])].join(',')
}

export function ctNet0(o: { bridge: string; ip: string; gateway?: string; vlan?: number }): string {
  return ['name=eth0', `bridge=${o.bridge}`, o.ip === 'dhcp' ? 'ip=dhcp' : `ip=${o.ip}`, ...(o.ip !== 'dhcp' && o.gateway ? [`gw=${o.gateway}`] : []), ...(o.vlan ? [`tag=${o.vlan}`] : []), 'firewall=1'].join(',')
}

export function ipConfig0(o: { ip: string; gateway?: string }): string {
  return o.ip === 'dhcp' ? 'ip=dhcp' : `ip=${o.ip}${o.gateway ? `,gw=${o.gateway}` : ''}`
}

/** A cloud-init user name Proxmox and the image will take. */
export const CI_USER = /^[a-z_][a-z0-9_-]{0,31}$/

/** True for a public key line of a type Proxmox cloud-init accepts. */
export function isPublicKey(k: string): boolean {
  return /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]{20,}( [^\n\r]{0,120})?$/.test(k.trim())
}

// ── catalogue sources ────────────────────────────────────────────────────────

/** Where the Catalogue's base systems come from. Proxmox's own list, TurnKey and the person's own templates are on by
 *  default. `community` (collections someone else publishes) is designed, not built: it can never be switched on, and
 *  the value stored for it is ignored. See docs/design/community-collections.md. */
export interface CatalogueSources { proxmox: boolean; turnkey: boolean; own: boolean; community: false }
export const DEFAULT_SOURCES: CatalogueSources = { proxmox: true, turnkey: true, own: true, community: false }
export const SOURCE_KEYS = ['proxmox', 'turnkey', 'own'] as const

/** What is saved (anything) -> a full set of sources. Unknown keys and non-boolean values fall back to the default. */
export function normalizeSources(raw: unknown): CatalogueSources {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const pick = (k: typeof SOURCE_KEYS[number]) => typeof o[k] === 'boolean' ? o[k] as boolean : DEFAULT_SOURCES[k]
  return { proxmox: pick('proxmox'), turnkey: pick('turnkey'), own: pick('own'), community: false }
}

/** A change asked for: only the three keys, each a boolean; `community` is refused, not ignored. */
export function validateSourcesChange(body: unknown): { value?: Partial<Omit<CatalogueSources, 'community'>>; errors: string[] } {
  const errors: string[] = []
  const o = body && typeof body === 'object' ? body as Record<string, unknown> : {}
  for (const k of Object.keys(o)) {
    if (k === 'community') { if (o[k] !== false) errors.push('Community collections are not available yet.') }
    else if (!(SOURCE_KEYS as readonly string[]).includes(k)) errors.push(`Unknown source: ${k.slice(0, 40)}.`)
    else if (typeof o[k] !== 'boolean') errors.push(`${k} must be on or off.`)
  }
  if (!SOURCE_KEYS.some(k => k in o)) errors.push('Nothing to change.')
  return errors.length ? { errors } : { value: Object.fromEntries(SOURCE_KEYS.filter(k => k in o).map(k => [k, o[k] as boolean])), errors }
}
