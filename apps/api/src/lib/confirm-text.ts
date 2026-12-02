// =============================================================================
//  HyperProx — What a confirmation says
//  One plain-English sentence for each kind of confirmed action (lib/confirm.ts), worked out on the server from the
//  request itself, so the page shows what will really happen. A route a handler confirms with its own words passes
//  them to requireConfirm instead. Anything not listed here gets a sentence built from its address.
// =============================================================================

/** The header a confirmed request carries its token in (lib/confirm.ts). Here so the demo can name it without the store. */
export const CONFIRM_HEADER = 'x-hyperprox-confirm'

type Params = Record<string, unknown>
type Rule = [method: string | RegExp, path: RegExp, say: (m: RegExpExecArray, p: Params, body: any) => string]

const str = (v: unknown, max = 60) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, max) : '')
/** The MikroTik LAN guard's confirmation (routes/mikrotik.ts). Kept here, not imported: the demo bundles this file alone. */
const guardSummary = (iface: string, nets: string[], routed: Array<{ subnet: string; via: string }> = []) =>
  `Add to the router: the address list "hyperprox-lan" with ${nets.join(', ')}${routed.length ? `, which also allows ${routed.map(r => `${r.subnet} reached via ${r.via}`).join(', ')}` : ''}, and one rule at the top of the forward chain that drops traffic coming in on ${iface} from any address not in that list. Nothing else is changed. Undo removes exactly those two things.`
const CIDR = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/
const named = (v: unknown, fallback: string) => (str(v) ? `"${str(v)}"` : fallback)
const guest = (type: string, vmid: string) => `${type === 'qemu' || type === 'vm' ? 'VM' : 'container'} ${vmid}`

const PLUGIN: Record<string, string> = {
  'home-assistant': 'Home Assistant', qnap: 'QNAP NAS', pihole: 'Pi-hole', adguard: 'AdGuard Home', asus: 'ASUS router',
  pbs: 'Proxmox Backup Server', nextcloud: 'Nextcloud', k3s: 'K3s cluster', homepage: 'Homepage', '3proxy': '3proxy',
  'apt-cacher-ng': 'package cache', plex: 'Plex', immich: 'Immich', openwebui: 'Open WebUI', ollama: 'Ollama', arrstack: 'the Arr Stack', lldap: 'LLDAP', authelia: 'Authelia', authentik: 'Authentik',
}
const pluginName = (id: string) => PLUGIN[id] ?? id

/**
 * Names only a running service knows: the release a person picked from a search, the port the VPN forwards. The route
 * that owns those ids sets the look-up when it is registered (routes/arr-better.ts, routes/arr-vpn.ts); without one, or
 * when it finds nothing, the sentence uses plain words instead. The names come from the server, never from the body.
 */
export interface ConfirmNames {
  betterGrab?: (target: string, releaseId: string, override: boolean) => { item: string; release: string; swap: string | null; app?: string; verdict?: string; group?: string; reasons?: string[] } | null
  vpnPort?: () => number | null
  routerMove?: (app: unknown, id: unknown, folder: unknown) => { title: string; folder: string } | null
  routerGraduate?: (previewId: unknown) => { count: number; folder: string } | null
  routerLibrary?: (previewId: unknown, ids: unknown) => { count: number; groups: string[] } | null
  routerLibraryUndo?: (app: unknown) => { count: number } | null
  /** The title of a Seerr request in the last reading, for the Requests tab's confirmation. */
  requestTitle?: (id: unknown) => string | null
  /** The exact changes of "Fix Seerr's settings" for these choices (server, old to new), from the same plan the action uses. */
  requestsFix?: (choices: unknown) => string | null
  /** A Tunarr channel's number and name from the last reading, for the Live TV confirmation. */
  tunarrChannel?: (id: unknown) => string | null
}
const names: ConfirmNames = {}
export function setConfirmNames(n: ConfirmNames): void { Object.assign(names, n) }

function betterGrabSentence(b: any): string {
  const n = typeof b?.target === 'string' && typeof b?.releaseId === 'string' ? names.betterGrab?.(b.target, b.releaseId, b?.override === true) ?? null : null
  const what = n && str(n.release, 120) ? `"${str(n.release, 120)}"${str(n.item, 80) ? ` for ${str(n.item, 80)}` : ''}` : 'the release you picked'
  const swap = n?.swap && str(n.swap, 120) ? ` Then the slow download, "${str(n.swap, 120)}", is removed and blocklisted.` : ''
  // "Download anyway": the arr's own reasons, said before anything is asked of it.
  if (b?.override === true && n?.verdict === 'refused') {
    const why = (n.reasons ?? []).map(r => str(r, 120)).filter(Boolean).slice(0, 6).map(r => r.charAt(0).toLowerCase() + r.slice(1)).join('; ')
    const second = n.group === 'queue' && !n.swap ? ' This starts a second download alongside the one already downloading. To replace it, use Find a faster copy.' : ''
    return `${str(n.app, 20) || 'The app'} refuses ${what} because: ${why || 'no reason given'}. Download it anyway and move it to the top of the queue?${swap}${second}`
  }
  return `Download ${what} and move it to the top of the queue?${swap}`
}

function vpnFixSentence(b: any): string {
  if (b?.action === 'reconnect') return 'Reconnect the VPN? Downloads pause for about a minute.'
  if (b?.action === 'restart-qbit') return 'Restart qBittorrent? Downloads pause while it starts again.'
  if (b?.action === 'set-port') {
    const p = names.vpnPort?.() ?? null
    return Number.isInteger(p) && p! > 0 && p! < 65536 ? `Put port ${p} into qBittorrent?` : 'Put the port the VPN forwards into qBittorrent?'
  }
  return 'Run this fix on the VPN?'
}

function vpnSwitchSentence(b: any, provider: boolean): string {
  const ok = (v: unknown) => typeof v === 'string' && /^[\p{L}\p{N} .()&-]{1,60}$/u.test(v)
  if (!provider) {
    return ok(b?.region)
      ? `Switch the VPN to ${b.region}? Downloads pause for about a minute. If it does not come up and forward a port within about two minutes, HyperProx puts the old place back.`
      : 'Switch the VPN to another server? Downloads pause for about a minute.'
  }
  const name = typeof b?.provider === 'string' ? str(b.provider, 40).replace(/\b\w/g, c => c.toUpperCase()) : ''
  const where = ok(b?.place) ? ` (${b.place})` : ''
  return `Switch the VPN to ${name || 'another provider'}${where}? Downloads pause for a few minutes. If it does not come up and forward a port within about three minutes, HyperProx puts the old provider's settings back.`
}

const IMMICH_QUEUE = /^[A-Za-z]{1,40}$/
/** What an Immich queue fix will do, in the page's words. The queue name is shown only when it is a plain name. */
function immichSentence(b: any): string {
  const q = typeof b?.queue === 'string' && IMMICH_QUEUE.test(b.queue) ? ` on the ${b.queue} queue` : ''
  if (b?.action === 'clear-failed') return `Clear Immich's failed jobs${q}? Only the failed entries are removed; no photo or video is changed.`
  if (b?.action === 'restart-queue') return `Restart the Immich job queue${q}? It is paused and resumed; no photo or video is changed.`
  return `Resume the Immich job queue${q}? Its waiting jobs start again.`
}

const OLLAMA_MODEL = /^[A-Za-z0-9][A-Za-z0-9._\/:-]{0,127}$/
/** What an Ollama action will do, in the page's words. The model is named only when it is a plain model name. */
function ollamaSentence(b: any): string {
  const m = typeof b?.model === 'string' && OLLAMA_MODEL.test(b.model) ? b.model : null
  switch (b?.action) {
    case 'pull': return `Pull ${m ?? 'this model'} into Ollama? The download takes disk space and network bandwidth; nothing already installed is changed.`
    case 'cancel-pull': return `Stop pulling ${m ?? 'this model'}? What was downloaded is kept, so pulling it again resumes.`
    case 'delete': return `Delete ${m ?? 'this model'} from Ollama? Its files are removed and the disk space is freed. Pulling it again downloads it afresh.`
    case 'unload': return `Unload ${m ?? 'this model'} from memory? It stays installed and loads again on its next use, a little slower the first time.`
    case 'benchmark': return `Run a short speed test on ${m ?? 'this model'}? It loads the model if it is not loaded, which can push another model out of memory, and writes about 100 words.`
    case 'restart-service': return 'Restart the Ollama service in its container? Anything it is answering stops and loaded models are unloaded; installed models stay.'
    default: return 'Make this change to Ollama?'
  }
}

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/
const plain = (v: unknown, fallback: string) => (typeof v === 'string' && PLAIN_NAME.test(v.trim()) ? v.trim() : fallback)
/** What an LLDAP, Authelia or Authentik action will do, in the page's words. A name is echoed only when it is a plain name. */
function ssoAppSentence(app: 'lldap' | 'authelia' | 'authentik', b: any): string {
  const who = plain(b?.userId ?? b?.username ?? b?.target, 'this person')
  const group = plain(b?.group, 'the group')
  const name = pluginName(app)
  switch (`${app}:${b?.action}`) {
    case 'lldap:add-user': return `Add ${plain(b?.userId ?? b?.username, 'this person')} to LLDAP${b?.group ? ` and put them in ${group}` : ''}? They get no password from this: LLDAP emails them a link if it can send mail.`
    case 'lldap:delete-user': return `Delete ${who} from LLDAP? Their account and group memberships are removed and they can no longer sign in anywhere that uses LLDAP. This cannot be undone.`
    case 'lldap:remove-from-group': return `Take ${who} out of ${group}? They lose whatever access that group gives them.`
    case 'lldap:set-email': return `Set the email address of ${who} in LLDAP? Only the email changes.`
    case 'lldap:reset-password': return `Email ${who} a link to choose a new password? LLDAP only sends it when it has email set up; the old password keeps working until they choose one.`
    case 'authelia:set-disabled': return b?.disabled === false
      ? `Enable ${who} in Authelia? They can sign in again. A backup of the users file is made first.`
      : `Disable ${who} in Authelia? They cannot sign in to anything Authelia protects until you enable them again. Their entry stays in the file; a backup of it is made first.`
    case 'authelia:add-to-group': return `Add ${who} to ${group} in Authelia? They gain whatever access that group has. A backup of the users file is made first.`
    case 'authelia:restart': return 'Restart Authelia? Everyone is signed out of the apps it protects for a few seconds; nothing is changed in its files.'
    case 'authentik:add-user': return `Add ${plain(b?.username, 'this person')} to Authentik${b?.group ? ` and put them in ${group}` : ''}? They get no password from this: make a recovery link so they can choose one.`
    case 'authentik:set-active': return b?.active === false
      ? 'Deactivate this person in Authentik? They cannot sign in to anything until you turn the account on again. Nothing is deleted.'
      : 'Reactivate this person in Authentik? They can sign in again.'
    case 'authentik:recovery-link': return 'Make a recovery link for this person? Anyone who has the link can set their password, so give it only to them. It is shown once and is not kept.'
    default: break
  }
  switch (b?.action) {
    case 'add-to-group': return `Add ${who} to ${group} in ${name}? They gain whatever access that group has.`
    case 'create-group': return `Make the group ${plain(b?.name, 'this group')} in ${name}? Nobody is added to it.`
    case 'create-sso-groups': return `Make the groups hyperprox-admins, hyperprox-operators and hyperprox-viewers in ${name}? Nobody is added to them.`
    default: return `Make this change to ${name}?`
  }
}

function routerSettingsSentence(b: any): string {
  const what = b?.app === 'sonarr' ? 'shows' : b?.app === 'radarr' ? 'films' : 'requests'
  if (b?.settings?.enabled === true) return `Sort new ${what} into folders? From now on, each new request is moved into the folder its rules pick about a minute after it is added. Nothing already in your library moves.`
  return `Save the folder rules for ${what}? Sorting stays off; nothing moves.`
}

function routerMoveSentence(b: any): string {
  const n = names.routerMove?.(b?.app, b?.id, b?.folder) ?? null
  return n ? `Move ${str(n.title, 100)} to ${str(n.folder, 80)}? Its files move with it.` : 'Move this item to the folder you picked? Its files move with it.'
}

function routerGraduateSentence(b: any): string {
  const n = names.routerGraduate?.(b?.previewId) ?? null
  const what = n ? `${n.count} finished ${n.count === 1 ? 'show' : 'shows'} to ${str(n.folder, 80)}` : 'the finished shows in the preview'
  return `Move ${what}? Their files move with them, and shows that finish from now on move on their own.`
}

function routerLibrarySentence(b: any): string {
  const n = names.routerLibrary?.(b?.previewId, b?.ids) ?? null
  if (!n || !n.count) return 'Move the items you ticked into the folders your rules pick? Their files move with them.'
  const list = n.groups.slice(0, 6).map(g => str(g, 120)).join('; ')
  const more = n.groups.length > 6 ? `; and ${n.groups.length - 6} more groups` : ''
  return `Move ${n.count} ${n.count === 1 ? 'item' : 'items'} in your library into the folders your rules pick? ${list}${more}. Their files move with them, 20 a minute.`
}

function indexerActionSentence(b: any): string {
  const nm = typeof b?.name === 'string' && /^[\p{L}\p{N} .()&_+-]{1,60}$/u.test(b.name) ? b.name : 'this indexer'
  switch (b?.action) {
    case 'test': return `Test ${nm} now? Prowlarr searches it once; it can take up to a minute.`
    case 'flaresolverr': return `Send ${nm} through FlareSolverr? It adds the FlareSolverr tag to this one indexer and tests it. No other indexer changes.`
    case 'pause': return `Switch ${nm} off for ${Number.isInteger(b?.days) ? b.days : 'a few'} days? It switches itself back on afterwards.`
    case 'disable': return `Switch ${nm} off and leave it off? It stays in Prowlarr and you can switch it on again.`
    case 'enable': return `Switch ${nm} on again?`
    case 'remove': return `Remove ${nm} from Prowlarr? Its settings are deleted. You can add it again from the list of indexers.`
    case 'add': return `Add ${nm} to Prowlarr? Prowlarr tests it first and does not add it if the test fails.`
    default: return 'Change an indexer in Prowlarr?'
  }
}

function requestActionSentence(b: any): string {
  const title = names.requestTitle?.(b?.id) ?? null
  const what = title && str(title, 100) ? `"${str(title, 100)}"` : 'this request'
  switch (b?.action) {
    case 'approve': return `Approve ${what}? Seerr sends it to Radarr or Sonarr to download.`
    case 'decline': return `Decline ${what}? It will not be downloaded.`
    case 'retry': return `Send ${what} to Radarr or Sonarr again?`
    case 'fix-settings': return names.requestsFix?.(b?.choices) ?? 'Look at the Requests tab again first: HyperProx cannot say what this would change, so it will not do it.'
    case 'reconnect': return b?.target === 'media'
      ? 'Reconnect Seerr to your media server with the sign-in HyperProx has saved? Only Seerr\'s own settings change.'
      : `Put the ${b?.target === 'sonarr' ? 'Sonarr' : 'Radarr'} key HyperProx has saved back into Seerr? Only Seerr\'s own settings change.`
    default: return 'Make this change to Seerr\'s requests?'
  }
}

function tunarrActionSentence(b: any): string {
  if (b?.action === 'refresh-guide') return 'Rebuild Tunarr\'s TV guide now? Tunarr re-reads every channel\'s schedule in the background and rewrites its guide file. Nothing is deleted.'
  if (b?.action === 'stop-session') {
    const n = names.tunarrChannel?.(b?.channelId) ?? null
    return `Stop the stream on ${n && str(n, 100) ? `channel ${str(n, 100)}` : 'this channel'}? Tunarr ends its ffmpeg, so anyone watching it is cut off until their player reconnects. Nothing is deleted.`
  }
  return 'Make this change to Tunarr?'
}

const RULES: Rule[] = [
  // ── Updates and node reboots ──
  ['POST', /^\/api\/updates\/nodes\/([^/]+)\/reboot$/, m =>
    `Reboot ${m[1]}? Its HA guests move to other nodes first, then it restarts. This usually takes about 5 minutes.`],
  ['POST', /^\/api\/updates\/jobs$/, (_m, _p, b) =>
    (Array.isArray(b?.select) && b.select.length >= 1 && b.select.every((x: unknown) => typeof x === 'string' && /^guest:\d+:(app|fix):/.test(x))
      ? 'Update this app? A snapshot of its guest is taken first where one is possible, the service stops while it is replaced, then the version and its health are checked.'
      : Array.isArray(b?.select) ? `Install the updates on the ${b.select.length} chosen target${b.select.length === 1 ? '' : 's'}? Guests may restart.`
      : 'Run the updates now? Nodes and guests may restart while they install.')
      + (b?.autoReboot === true ? ' Then, in the next reboot window, whatever this run leaves needing a reboot restarts on its own, where your policy allows it (reboot: auto).' : '')],
  ['POST', /^\/api\/updates\/jobs\/[^/]+\/confirm$/, () => 'Carry on with this update run? The next step starts as soon as you confirm.'],
  ['POST', /^\/api\/updates\/jobs\/[^/]+\/resume$/, () => 'Resume this update run from where it stopped?'],
  ['POST', /^\/api\/updates\/jobs\/[^/]+\/rollback$/, (_m, _p, b) =>
    `Roll back guest ${str(b?.target, 12) || 'this guest'} to the snapshot taken before its update? Changes made since then are lost.`],
  ['PUT', /^\/api\/updates\/reboots\/settings$/, (_m, _p, b) =>
    b?.nodes || b?.guests ? 'Save the automatic reboot settings? Machines that need a reboot will restart on their own in the window, one at a time.' : 'Save the automatic reboot settings?'],
  ['POST', /^\/api\/updates\/reboots\/now$/, (_m, _p, b) =>
    b?.all === true ? 'Reboot every node now, one at a time? HA guests move first; guests that cannot move restart with their node.'
      : 'Reboot everything that is waiting for a reboot now, one at a time? HA guests move first; guests that cannot move restart with their node.'],
  ['PUT', /^\/api\/updates\/policy\/editor$/, (_m, _p, b) => {
    const op = b?.op
    if (op?.kind === 'guest') return `Save this Updates policy change for guest ${str(op.vmid, 8)}? It is written to the policy file (a backup is kept) and applies to the next run.${op.updateWhileStopped === true ? ' A run will start it, update it, then shut it down again.' : ''}`
    if (op?.kind === 'node') return `Save this Updates policy change for node ${str(op.node, 40)}? It is written to the policy file (a backup is kept) and applies to the next run.`
    return 'Save this change to the Updates policy? It is written to the policy file (a backup is kept) and applies to the next run.'
  }],
  ['POST', /^\/api\/updates\/reboots\/make-safe$/, () => 'Clear what the stopped reboot left on? HA maintenance comes off; Ceph noout comes off only if every OSD is up.'],
  ['POST', /^\/api\/self-update\/install$/, () => 'Update HyperProx now? It restarts and you will need to sign in again.'],
  ['POST', /^\/api\/self-update\/rollback$/, () => 'Roll HyperProx back to the previous version? It restarts and you will need to sign in again. The database is not changed.'],
  ['PUT', /^\/api\/self-update\/settings$/, () => 'Save how HyperProx updates itself?'],
  // ── Guests ──
  ['DELETE', /^\/api\/proxmox\/nodes\/([^/]+)\/(lxc|qemu)\/(\d+)$/, m =>
    `Delete ${guest(m[2], m[3])} on ${m[1]}? Its disks are destroyed. This cannot be undone.`],
  ['POST', /^\/api\/clusters\/[^/]+\/guests\/([^/]+)\/(lxc|qemu)\/(\d+)\/delete$/, m =>
    `Delete ${guest(m[2], m[3])} on ${m[1]}? Its disks are destroyed. This cannot be undone.`],
  ['POST', /^\/api\/proxmox\/(lxc|vm)$/, (m, _p, b) =>
    `Create ${m[1] === 'lxc' ? 'a container' : 'a virtual machine'}${named(b?.params?.hostname ?? b?.params?.name, '') ? ` ${named(b?.params?.hostname ?? b?.params?.name, '')}` : ''}${str(b?.node, 40) ? ` on ${str(b?.node, 40)}` : ''}${b?.params?.vmid !== undefined ? ` with ID ${Number(b.params.vmid) || '?'}` : ''}? It is made with the settings on the form.`],
  ['DELETE', /^\/api\/infra\/vms\/([^/]+)\/(\d+)\/(lxc|qemu)\/snapshots\/([^/]+)$/, m =>
    `Delete the snapshot "${str(decodeURIComponent(m[4]), 40)}" of ${guest(m[3], m[2])} on ${m[1]}? You can no longer roll back to it.`],
  ['POST', /^\/api\/infra\/vms\/([^/]+)\/(\d+)\/(lxc|qemu)\/snapshots\/([^/]+)\/rollback$/, m =>
    `Roll ${guest(m[3], m[2])} on ${m[1]} back to "${str(decodeURIComponent(m[4]), 40)}"? Everything since that snapshot is lost, and a running guest is stopped.`],
  ['POST', /^\/api\/infra\/guest-config\/apply$/, () => 'Apply these changes to the guest\'s configuration? Some take effect only after it restarts.'],
  ['POST', /^\/api\/placement\/guests\/(lxc|qemu)\/(\d+)\/move$/, (m, _p, b) =>
    `Move ${guest(m[1], m[2])}${str(b?.target) ? ` to ${str(b.target)}` : ''}${b?.when === 'next-quiet' ? ' in the next quiet hours' : ' now'}? It may be briefly unreachable.`],
  ['POST', /^\/api\/placement\/plans$/, () => 'Run this balancing plan? Each guest in it moves in turn and may be briefly unreachable.'],
  ['PUT', /^\/api\/placement\/settings$/, () => 'Save the load balancing settings? They decide when approved moves run.'],
  ['PUT', /^\/api\/placement\/auto$/, (_m, _p, b) => b?.apply === true
    ? 'Save automatic balancing and let it move guests by itself?' : 'Save the automatic balancing settings?'],
  ['POST', /^\/api\/ha\/plans\/[^/]+\/apply$/, () => 'Apply these HA changes? They are written to the whole cluster\'s HA configuration.'],
  ['POST', /^\/api\/removed-guests\/(\d+)\/clean-up$/, m =>
    `Clean up after removed guest ${m[1]}? Its saved logins are deleted and it is taken out of backup jobs and HA.`],
  ['PUT', /^\/api\/accepted-warnings\/([A-Z][A-Z0-9_]{2,63})$/, m =>
    `Accept the warning ${m[1]}? It stays listed but no longer counts as something that needs attention.`],
  ['DELETE', /^\/api\/accepted-warnings\/([A-Z][A-Z0-9_]{2,63})$/, m =>
    `Stop accepting the warning ${m[1]}? It counts as something that needs attention again.`],
  // ── Catalogue, sites ──
  ['POST', /^\/api\/catalogue\/wizard\/apply$/, () => 'Install this app? HyperProx creates the container and sets it up.'],
  ['POST', /^\/api\/catalogue\/wizard\/jobs\/[^/]+\/cleanup$/, () => 'Clean up this failed install? The container it created is destroyed.'],
  ['POST', /^\/api\/catalogue\/wizard\/jobs\/[^/]+\/finish-seerr$/, () => 'Finish setting up Seerr with these choices?'],
  ['POST', /^\/api\/catalogue\/standard\/guest\/(\d+)\/fix$/, (m, _p, body) => {
    const what: Record<string, string> = {
      backup: 'add it to a backup job (or make one)', monitoring: 'check it every minute and alert when it stops answering',
      vault: 'keep the login you made in the vault', updates: 'put it under the update policy', plugin: 'connect its plug-in', address: 'make a DNS record, a proxy host and a certificate for it',
    }
    return `Set up guest ${m[1]}: ${what[str(body?.point, 20)] ?? 'bring it up to the Catalogue standard'}?`
  }],
  ['PUT', /^\/api\/catalogue\/wizard\/naming$/, () => 'Save the naming and address settings? Every new guest follows them.'],
  ['POST', /^\/api\/sites\/[^/]+\/delete$/, () => 'Delete this website? Its DNS, proxy hosts and anything else you chose go with it.'],
  // ── Plug-ins ──
  ['POST', /^\/api\/plugins\/home-assistant\/instances\/[^/]+\/secure-actions$/, (_m, _p, b) =>
    `${str(b?.action, 30) ? `Send "${str(b.action, 30)}" to` : 'Control'} this security device in Home Assistant? It acts on the real device straight away.`],
  ['POST', /^\/api\/plugins\/qnap\/instances\/[^/]+\/secure-actions$/, (_m, _p, b) =>
    b?.action === 'shutdown' ? 'Shut down this NAS? Everything stored on it is unreachable until someone presses its power button.'
      : b?.action === 'restart' ? 'Restart this NAS? Everything stored on it is unreachable for 3 to 10 minutes.' : 'Run this action on the NAS?'],
  ['POST', /^\/api\/plugins\/mikrotik\/lan-guard\/apply$/, (_m, _p, b) => {
    const nets = (Array.isArray(b?.subnets) ? b.subnets : []).map((x: unknown) => String(x)).filter((x: string) => CIDR.test(x))
    const routed = (Array.isArray(b?.routed) ? b.routed : []).map((x: any) => ({ subnet: String(x?.subnet ?? ''), via: String(x?.via ?? '').replace(/[^\w .:%-]/g, '').slice(0, 40) }))
      .filter((x: { subnet: string; via: string }) => CIDR.test(x.subnet) && x.via)
    const iface = String(b?.interface ?? '').replace(/[^\w .:-]/g, '').slice(0, 40)
    return nets.length && iface ? guardSummary(iface, nets, routed) : 'Add the LAN guard to the router?'
  }],
  ['POST', /^\/api\/plugins\/mikrotik\/lan-guard\/undo$/, () => 'Remove the LAN guard from the router? Exactly the address list "hyperprox-lan" and the one rule HyperProx added are deleted; nothing else is touched.'],
  ['POST', /^\/api\/plugins\/asus\/instances\/[^/]+\/mesh\/[^/]+\/adopt$/, () => 'Add this AiMesh unit to HyperProx? Its address is the one the main unit lists, and the main unit\'s saved login is tried on it once. Nothing is changed on the unit.'],
  ['POST', /^\/api\/plugins\/asus\/instances\/[^/]+\/actions$/, () => 'Run this action on the router? Your network may drop for a few minutes.'],
  ['POST', /^\/api\/plugins\/(pihole|adguard)\/instances\/[^/]+\/secure-actions$/, m => `Make this change to ${pluginName(m[1])}? It affects DNS for everything that uses it.`],
  ['POST', /^\/api\/plugins\/pbs\/instances\/[^/]+\/actions\/verify$/, () => 'Start a verify on this backup server now? It reads every backup and can take hours.'],
  ['POST', /^\/api\/plugins\/pbs\/instances\/[^/]+\/manage\/apply$/, () => 'Apply these backup changes on the backup server?'],
  ['POST', /^\/api\/plugins\/pbs\/instances\/[^/]+\/manage\/gc$/, () => 'Start garbage collection on this datastore now?'],
  ['POST', /^\/api\/plugins\/nextcloud\/instances\/[^/]+\/secure-actions\/([^/]+)$/, m => `Run "${m[1].replace(/[-_]/g, ' ')}" on this Nextcloud? It may be unavailable while it runs.`],
  ['POST', /^\/api\/plugins\/nextcloud\/instances\/[^/]+\/jobs\/[^/]+\/stop-watching$/, () => 'Stop watching this job? HyperProx forgets it, even if it is still running.'],
  ['POST', /^\/api\/plugins\/k3s\/clusters\/[^/]+\/actions\/([^/]+)$/, m => `Run "${m[1].replace(/[-_]/g, ' ')}" on this K3s cluster?`],
  ['POST', /^\/api\/plugins\/plex\/(clearout|library)\/remove$/, (_m, _p, b) => {
    const n = Array.isArray(b?.items) ? b.items.length : Array.isArray(b?.ids) ? b.ids.length : 0
    return `Remove ${n ? `${n} item${n === 1 ? '' : 's'}` : 'these items'} from your library? Their files are deleted.`
  }],
  ['POST', /^\/api\/storage\/space\/bins\/empty$/, () => 'Empty this recycle bin? Everything in it is deleted for good and the space is given back. The apps\' library files are not touched.'],
  ['POST', /^\/api\/plugins\/arrstack\/better\/grab$/, (_m, _p, b) => betterGrabSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/vpn\/actions$/, (_m, _p, b) => vpnFixSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/vpn\/switch$/, (_m, _p, b) => vpnSwitchSentence(b, false)],
  ['POST', /^\/api\/plugins\/arrstack\/vpn\/provider\/switch$/, (_m, _p, b) => vpnSwitchSentence(b, true)],
  ['POST', /^\/api\/plugins\/arrstack\/requests\/actions$/, (_m, _p, b) => requestActionSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/indexers\/actions$/, (_m, _p, b) => indexerActionSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/tunarr\/actions$/, (_m, _p, b) => tunarrActionSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/router\/settings$/, (_m, _p, b) => routerSettingsSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/router\/move$/, (_m, _p, b) => routerMoveSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/router\/graduate$/, (_m, _p, b) => routerGraduateSentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/router\/library\/apply$/, (_m, _p, b) => routerLibrarySentence(b)],
  ['POST', /^\/api\/plugins\/arrstack\/router\/library\/undo$/, (_m, _p, b) => {
    const n = names.routerLibraryUndo?.(b?.app)?.count ?? 0
    const what = b?.app === 'sonarr' ? 'shows' : 'films'
    return n ? `Undo the last library sort of your ${what}? The ${n} ${n === 1 ? 'item' : 'items'} it moved go back where they were, 20 a minute, each only if it is still where the sort put it.`
      : `Undo the last library sort of your ${what}? What it moved goes back where it was, if it is still where the sort put it.`
  }],
  ['POST', /^\/api\/plugins\/arrstack\/router\/library\/stop$/, (_m, _p, b) => `Stop sorting the ${b?.app === 'sonarr' ? 'shows' : 'films'} in your library? It stops before the next move; what has moved stays moved.`],
  ['POST', /^\/api\/local\/([^/]+)\//, m => `Run this ${m[1]} action?`],
  ['POST', /^\/api\/templates\/ct\/download$/, (_m, _p, b) => `Download the container template ${String(b?.template ?? '').slice(0, 80)} to ${String(b?.storage ?? 'a storage').slice(0, 40)} on ${String(b?.node ?? 'the node').slice(0, 40)}? It is fetched from Proxmox's own list and its checksum is checked.`],
  ['POST', /^\/api\/templates\/download$/, (_m, _p, b) => `Download ${String(b?.filename || b?.url || 'this file').slice(0, 100)} to ${String(b?.storage ?? 'a storage').slice(0, 40)}? ${b?.checksum ? 'Proxmox checks it against the checksum you gave.' : 'It is NOT checked against a checksum.'}`],
  ['POST', /^\/api\/templates\/volumes\/delete$/, (_m, _p, b) => `Delete ${String(b?.volid ?? 'this file').slice(0, 120)} from the storage? It is refused if a guest still uses it. This cannot be undone.`],
  ['POST', /^\/api\/templates\/vm\/convert$/, (_m, _p, b) => `Turn VM ${Number(b?.vmid) || ''} into a template? This is one way: a template can be cloned but never started again, and the VM stops being a normal machine.`],
  ['POST', /^\/api\/templates\/(create|cloud)\/apply$/, (m) => m[1] === 'cloud' ? 'Download the cloud image, build the VM and turn it into a template? The last step is one way.' : 'Create this guest exactly as the plan shows? Its login is saved in the vault first.'],
  ['POST', /^\/api\/templates\/sources$/, (_m, _p, b) => `Change which sources the Catalogue's base systems come from (${Object.entries(b ?? {}).filter(([k]) => ['proxmox', 'turnkey', 'own'].includes(k)).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ') || 'no change'})? Nothing is installed or removed.`],
  ['POST', /^\/api\/templates\/turnkey\/(\d+)\/restart$/, (m, _p, b) => `Restart the service ${String(b?.unit ?? '').slice(0, 60)} in CT ${m[1]}? Whatever it serves is down for a few seconds.`],
  ['POST', /^\/api\/templates\/turnkey\/(\d+)\/security-updates$/, (m) => `Apply the waiting security updates in CT ${m[1]}? Debian's own security policy decides which; a service may restart.`],
  ['POST', /^\/api\/plugins\/apt-cacher-ng\/guests\/repair$/, () =>
    'Write the package cache setting on every guest Updates looks after, and check each can reach it?'],
  ['POST', /^\/api\/plugins\/apt-cacher-ng\/guests\/remove$/, () =>
    'Remove the package cache setting from every guest? They download packages directly again.'],
  ['PUT', /^\/api\/plugins\/apt-cacher-ng\/use$/, (_m, _p, b) => b?.mode === 'off'
    ? 'Stop Updates using the package cache?' : 'Save how Updates uses the package cache for the guests it looks after?'],
  ['POST', /^\/api\/plugins\/immich\/actions$/, (_m, _p, b) => immichSentence(b)],
  ['PUT', /^\/api\/plugins\/(ollama|authelia|arrstack)\/guest$/, (m, _p, b) => b?.vmid === null
    ? `Forget the container you picked for ${pluginName(m[1])} and find it by its address again?`
    : `Use this container as the one ${pluginName(m[1])} runs in? HyperProx enters it to update or restart ${pluginName(m[1])}, so pick the one it really runs in.`],
  ['POST', /^\/api\/plugins\/ollama\/actions$/, (_m, _p, b) => ollamaSentence(b)],
  ['POST', /^\/api\/plugins\/(lldap|authelia|authentik)\/actions$/, (m, _p, b) => ssoAppSentence(m[1] as 'lldap' | 'authelia' | 'authentik', b)],
  ['POST', /^\/api\/plugins\/openwebui\/actions$/, (_m, _p, b) => b?.action === 'close-signup'
    ? 'Turn off open sign-up in Open WebUI? People can then only be added by an administrator.'
    : 'Point Open WebUI at the Ollama HyperProx knows, checked first? Open WebUI\'s connection settings change; no chat or account does.'],
  ['PUT', /^\/api\/plugins\/apt-cacher-ng\/caches\/[^/]+\/settings$/, () => 'Save the package cache settings? They decide who may use it.'],
  [/^(PUT|DELETE)$/, /^\/api\/plugins\/([^/]+)\/settings$/, (m, _p, _b) => `Save the connection settings for ${pluginName(m[1])}?`],
  // ── Setup checklist ──
  ['POST', /^\/api\/setup-checklist\/([^/]+)\/run$/, m => `Run "${m[1].replace(/[-_]/g, ' ')}" on your nodes? It runs as root.`],
  // ── Clusters, remote access, settings ──
  ['POST', /^\/api\/clusters\/[^/]+\/monitoring\/apply$/, () => 'Install or change monitoring on this cluster\'s nodes?'],
  ['POST', /^\/api\/remote\/jobs$/, () => 'Start this remote access job? It installs or changes software on the machines you chose.'],
  ['PUT', /^\/api\/remote\/exclusions$/, () => 'Save which guests HyperProx must never look inside?'],
  ['PUT', /^\/api\/settings\/([^/]+)\/([^/]+)$/, m => `Save the ${m[1]} ${m[2]} settings?`],
  ['POST', /^\/api\/settings\/test\/([^/]+)\/([^/]+)$/, m => `Test the ${m[1]} ${m[2]} connection? HyperProx sends the saved login to the saved address.`],
  ['POST', /^\/api\/monitoring\/grafana-admin\/reset$/, () => 'Set a new Grafana admin password? It is saved in the vault; the old one stops working.'],
]

const VERB: Record<string, string> = { POST: 'Run', PUT: 'Save', PATCH: 'Save', DELETE: 'Remove' }

/** The sentence a confirmation shows for this request. */
export function describeAction(method: string, route: string, url: string, params: Params, body: unknown): string {
  const m = method.toUpperCase()
  const path = (url.split('?')[0] || route)
  for (const [rm, re, say] of RULES) {
    if (typeof rm === 'string' ? rm !== m : !rm.test(m)) continue
    const hit = re.exec(path)
    if (hit) {
      try { return say(hit, params, body ?? {}) } catch { break }
    }
  }
  // /api/plugins/<id>/instances/... → "Save this change to Home Assistant?"
  const plugin = /^\/api\/plugins\/([^/]+)\//.exec(path)
  const what = plugin ? pluginName(plugin[1])
    : path.replace(/^\/api\//, '').split('/').filter(s => s && !/^(c[0-9a-f]{10}|\d+|[0-9a-f-]{20,})$/i.test(s)).slice(0, 3).join(' ').replace(/[-_]/g, ' ')
  if (m === 'DELETE') return `Remove this from ${what || 'HyperProx'}? This cannot be undone.`
  return `${VERB[m] ?? 'Make'} this change to ${what || 'HyperProx'}?`
}
