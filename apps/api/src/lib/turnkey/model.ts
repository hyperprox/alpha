// =============================================================================
//  HyperProx — TurnKey appliances: the pure parts
//
//  Which HyperProx plug-in fits which TurnKey appliance, the script that reads an
//  appliance from inside, what that script's output means, and what a fix may
//  touch. Nothing here reaches a guest: lib/turnkey/service.ts does.
// =============================================================================

/** The tag HyperProx puts on a container it makes from a TurnKey template; a person can add it to an older one. */
export const TURNKEY_TAG = 'turnkey'

export interface PluginFit {
  /** The HyperProx page that already covers this app. */
  href: string
  label: string
  /** 'now' connects when the appliance is installed; 'later' is a plug-in that is not shipped yet. */
  status: 'now' | 'later'
}

/** TurnKey package name (without "turnkey-") -> the plug-in that matches the app. An app with no entry here gets the
 *  generic TurnKey appliance panel (/plugins/turnkey). Only an exact match is listed: a look-alike is not a match. */
export const PLUGIN_FIT: Record<string, PluginFit> = {
  nextcloud: { href: '/plugins/nextcloud', label: 'Nextcloud plug-in', status: 'now' },
  wordpress: { href: '/sites', label: 'Websites', status: 'now' },
  ghost: { href: '/sites', label: 'Websites', status: 'now' },
  jellyfin: { href: '/plugins/jellyfin', label: 'Jellyfin plug-in', status: 'now' },
}

export const packageOf = (template: string): string => {
  const m = /turnkey-([a-z0-9-]+?)_\d/i.exec(template)
  return (m?.[1] ?? '').toLowerCase()
}

/** Where to go for an appliance's template file or package name: its dedicated plug-in, or the generic panel. */
export function fitFor(templateOrPackage: string): PluginFit & { generic: boolean } {
  const pkg = templateOrPackage.includes('_') ? packageOf(templateOrPackage) : templateOrPackage.replace(/^turnkey-/, '').toLowerCase()
  const fit = PLUGIN_FIT[pkg]
  return fit ? { ...fit, generic: false } : { href: '/plugins/turnkey', label: 'TurnKey appliance panel', status: 'now', generic: true }
}

/** TurnKey appliances people install most, most popular first. This is a judgement, not a measurement: TurnKey
 *  publishes no download counts. Used to say which ones deserve a full plug-in of their own. */
export const POPULAR = ['wordpress', 'nextcloud', 'gitlab', 'mediawiki', 'joomla', 'drupal', 'redmine', 'odoo', 'owncloud', 'mattermost', 'moodle', 'openvpn', 'lamp', 'nodejs', 'django', 'ghost', 'docker', 'jenkins']
export const popularWithoutPlugin = (n = 10): string[] => POPULAR.filter(p => !PLUGIN_FIT[p]).slice(0, n)

// ── reading an appliance ─────────────────────────────────────────────────────

/** Services an appliance may run that are worth showing. Anything else stays out of the panel. */
export const KNOWN_SERVICES = ['apache2', 'nginx', 'mysql', 'mariadb', 'postgresql', 'webmin', 'shellinabox', 'ssh', 'fail2ban', 'cron', 'postfix', 'dovecot', 'redis-server', 'mongod', 'docker', 'tomcat9', 'php-fpm', 'slapd', 'openvpn', 'gitlab-runsvdir', 'mattermost', 'odoo', 'jenkins', 'redmine', 'fileserver', 'smbd', 'nmbd', 'transmission-daemon']
export const SERVICE_NAME = /^[a-z0-9][a-z0-9@._-]{0,63}$/

/** Runs inside the guest. Prints tagged lines; changes nothing. */
export const READ_SCRIPT = [
  'export LANG=C',
  'echo "##VERSION $(cat /etc/turnkey_version 2>/dev/null | head -1)"',
  'echo "##IP $(hostname -I 2>/dev/null | awk \'{print $1}\')"',
  `for u in ${KNOWN_SERVICES.join(' ')}; do systemctl cat "$u.service" >/dev/null 2>&1 && echo "##SVC $u $(systemctl is-active "$u.service" 2>/dev/null | head -1)"; done`,
  'systemctl --failed --no-legend --plain 2>/dev/null | awk \'{print "##FAILED " $1}\'',
  'ss -tlnH 2>/dev/null | awk \'{n=split($4,a,":"); print "##PORT " a[n]}\' | sort -u',
  'if command -v tklbam-status >/dev/null 2>&1; then echo "##TKLBAM $(tklbam-status 2>&1 | head -1 | tr -d \'\\r\')"; else echo "##TKLBAM none"; fi',
  'echo "##SECURITY $(apt-get -s upgrade 2>/dev/null | grep -c \'^Inst.*ecurity\')"',
  'echo "##END"',
].join('\n')

export interface Reading {
  version: string; ip: string
  services: Array<{ unit: string; state: string; ok: boolean }>
  failed: string[]
  links: Array<{ label: string; url: string }>
  tklbam: { state: 'none' | 'not-set-up' | 'ok'; detail: string }
  securityPending: number
  complete: boolean
}

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/

export function parseReading(out: string): Reading {
  const r: Reading = { version: '', ip: '', services: [], failed: [], links: [], tklbam: { state: 'none', detail: '' }, securityPending: 0, complete: false }
  const ports = new Set<number>()
  for (const raw of String(out ?? '').split('\n')) {
    const m = /^##([A-Z]+) ?(.*)$/.exec(raw.trim())
    if (!m) continue
    const v = m[2].trim()
    switch (m[1]) {
      case 'VERSION': r.version = v.slice(0, 80); break
      case 'IP': r.ip = IPV4.test(v) ? v : ''; break
      case 'SVC': { const [unit, state = 'unknown'] = v.split(/\s+/); if (unit && SERVICE_NAME.test(unit)) r.services.push({ unit, state: state.slice(0, 20), ok: state === 'active' }); break }
      case 'FAILED': { const u = v.replace(/\.service$/, ''); if (SERVICE_NAME.test(u) && !r.failed.includes(u)) r.failed.push(u); break }
      case 'PORT': { const n = Number(v); if (Number.isInteger(n) && n > 0 && n < 65536) ports.add(n); break }
      case 'TKLBAM': {
        if (v === 'none') r.tklbam = { state: 'none', detail: 'TKLBAM is not installed on this appliance.' }
        else r.tklbam = { state: /not (yet )?(linked|initialized|configured)|no backup|never/i.test(v) ? 'not-set-up' : 'ok', detail: v.slice(0, 200) }
        break
      }
      case 'SECURITY': r.securityPending = Math.max(0, Math.min(9999, Number(v) || 0)); break
      case 'END': r.complete = true; break
    }
  }
  if (r.ip) {
    const web = ports.has(443) ? `https://${r.ip}` : ports.has(80) ? `http://${r.ip}` : ''
    if (web) r.links.push({ label: 'The app', url: web })
    if (ports.has(12321)) r.links.push({ label: 'Webmin', url: `https://${r.ip}:12321` })
    if (ports.has(12320)) r.links.push({ label: 'Web shell', url: `https://${r.ip}:12320` })
    if (ports.has(12322)) r.links.push({ label: 'Adminer', url: `https://${r.ip}:12322` })
  }
  return r
}

export interface Problem { id: string; text: string; fix?: { kind: 'restart'; unit: string } | { kind: 'security-updates' } | { kind: 'link'; label: string; url: string } }

/** Everything wrong with an appliance, each with its fix. A stopped service is a problem only when it is listed as failed
 *  or is one the appliance normally keeps running (web, database, ssh). */
export function problemsOf(r: Reading): Problem[] {
  const out: Problem[] = []
  const must = new Set(['apache2', 'nginx', 'mysql', 'mariadb', 'postgresql', 'ssh'])
  for (const s of r.services) if (!s.ok && (must.has(s.unit) || r.failed.includes(s.unit))) out.push({ id: `svc:${s.unit}`, text: `${s.unit} is ${s.state}.`, fix: { kind: 'restart', unit: s.unit } })
  for (const u of r.failed) if (!out.some(p => p.id === `svc:${u}`) && SERVICE_NAME.test(u)) out.push({ id: `svc:${u}`, text: `${u} has failed.`, fix: { kind: 'restart', unit: u } })
  if (r.securityPending > 0) out.push({ id: 'security', text: `${r.securityPending} security update${r.securityPending === 1 ? ' is' : 's are'} waiting.`, fix: { kind: 'security-updates' } })
  if (r.tklbam.state === 'not-set-up') {
    const shell = r.links.find(l => l.label === 'Web shell')
    out.push({ id: 'tklbam', text: 'TKLBAM backup is not set up, so this appliance is only protected by Proxmox backups.', ...(shell ? { fix: { kind: 'link' as const, label: 'Open the web shell to run tklbam-init', url: shell.url } } : {}) })
  }
  return out
}

/** The script for one restart: the unit must be one the last reading listed, so a request cannot name anything else. */
export function restartScript(unit: string): string {
  if (!SERVICE_NAME.test(unit)) throw new Error('That is not a service name.')
  return `systemctl restart ${unit}.service && systemctl is-active ${unit}.service`
}

/** Applies Debian's own security-only policy, the same one TurnKey's automatic updates use. */
export const SECURITY_SCRIPT = 'export DEBIAN_FRONTEND=noninteractive LANG=C; command -v unattended-upgrade >/dev/null 2>&1 || { echo "unattended-upgrade is not installed"; exit 3; }; apt-get -qq update && unattended-upgrade -v 2>&1 | tail -20'
