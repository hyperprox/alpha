// =============================================================================
//  HyperProx — Plex.tv identity: production wiring
//
//  Plex and plex.tv: the Plex plug-in's own saved connection (address and token from the vault). Home Assistant: house
//  number one's saved connection and the same checked client the controls use (lib/ha-control/client.ts), whose
//  Plex-entry calls refuse anything but a domain "plex" entry. The restart: the Plex service in the guest that runs it,
//  reached the way the other plug-ins' fixes are (the node's own login, then the guest's shell, the script on stdin),
//  and never in a guest HyperProx must leave alone (lib/guest-guard.ts), which is read again for every restart.
// =============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { findPlugin } from '../../plugins'
import { getSettings, pluginEndpointClient } from '../plugin-host'
import { auditOrThrow } from '../audit'
import { publish } from '../notify'
import { isUnlocked } from '../vault/state'
import { getCredential, setCredential, deleteProviderCredentials } from '../credentials'
import { plexClientId } from '../plex-signin-shared'
import { HttpHAClient } from '../ha-control/client'
import { DEFAULT_ID, InstanceStore } from '../ha-control/instances'
import { homePve } from '../pve-env'
import { productionRemoteExecutor } from '../remote/executor'
import { GuestExcludedRefusal, excludedMachineIds, guestExcluded } from '../guest-guard'
import { machineId } from '../guest-id'
import { listGuests } from '../pve/guests'
import { resolveGuest } from '../guest-resolve'
import type { Machine } from '../remote/types'
import type { ProxmoxClient } from '../proxmox-client'
import { emptyAlertState, type AlertState } from './logic'
import { IdentityService, type HaLink, type IdentityDeps, type PlexLink } from './service'

const homeFetch: Pick<ProxmoxClient, 'fetchStrict'> = {
  fetchStrict: <T>(p: string, method?: string, body?: string, timeoutMs?: number) => homePve().fetchStrict<T>(p, method, body, timeoutMs),
}

/** The script: restart the plexmediaserver service when the guest has it, and say so. Nothing else is touched. */
export const RESTART_SCRIPT = `if systemctl cat plexmediaserver.service >/dev/null 2>&1; then
  systemctl restart plexmediaserver.service && echo HP_RESTARTED=1 || echo HP_FAILED=1
else
  echo HP_NO_SERVICE=1
fi
`

export async function restartPlex(): Promise<{ ok: boolean; message: string }> {
  const s = await getSettings('plex').catch(() => ({} as Record<string, string>))
  let host = ''
  try { host = new URL(s.plex_url ?? '').host } catch { /* below */ }
  if (!host) return { ok: false, message: 'HyperProx does not have the Plex server\'s address.' }
  const r = await resolveGuest(`http://${host}`, 'plex').catch(() => null)
  if (!r?.guest || r.cluster) return { ok: false, message: `${r?.why ?? 'HyperProx could not find which container runs Plex.'} Restart Plex yourself, then press Check again.` }
  const g = r.guest
  const rows = await listGuests(homePve())
  const row = rows.find(x => x.type === g.type && x.vmid === g.vmid)
  if (!row || !row.running) return { ok: false, message: 'The container that runs Plex is not running.' }
  const why = guestExcluded({ kind: row.type, vmid: row.vmid, tags: row.tags }, { excludedMachines: await excludedMachineIds() })
  if (why) throw new GuestExcludedRefusal(row.name, why)
  const m: Machine = { id: machineId({ type: g.type, vmid: g.vmid }), kind: g.type, name: row.name, node: row.node, vmid: g.vmid, running: true }
  const out = await productionRemoteExecutor(homeFetch).run(m, RESTART_SCRIPT, { timeoutMs: 120_000, maxOutputBytes: 20_000 })
  if (out && /^HP_RESTARTED=1$/m.test(out.output)) return { ok: true, message: 'Plex was restarted.' }
  if (out && /^HP_NO_SERVICE=1$/m.test(out.output)) return { ok: false, message: 'Plex does not run as the plexmediaserver service in that container, so HyperProx did not restart it. Restart Plex yourself, then press Check again.' }
  return { ok: false, message: 'The restart did not work. Check the container that runs Plex.' }
}

const haStore = () => new InstanceStore({ get: getCredential, set: setCredential, remove: deleteProviderCredentials })

/** House number one, through the checked client. null: not set up (or the vault cannot be read). */
export async function haLink(): Promise<HaLink | null> {
  let conn
  try { conn = await haStore().connection(DEFAULT_ID) } catch { return null }
  if (!conn) return null
  const client = new HttpHAClient(conn)
  return {
    async entries() {
      try { return { entries: (await client.plexEntries()).map(e => ({ entryId: e.entryId, title: e.title, source: e.source, state: e.state })) } }
      catch (e: any) { return { error: String(e?.message ?? 'Home Assistant did not answer.').slice(0, 200) } }
    },
    remove: id => client.deletePlexEntry(id),
  }
}

export class FileAlertState {
  constructor(private file = process.env.PLEX_IDENTITY_STATE_PATH || '/opt/hyperprox/data/plex-identity.json') {}
  load(): AlertState {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return { bad: Number.isInteger(j?.bad) && j.bad >= 0 ? Math.min(j.bad, 1000) : 0, firing: j?.firing === true }
    } catch { return emptyAlertState() }
  }
  save(s: AlertState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
}

export function productionDeps(log?: (m: string) => void): IdentityDeps {
  return {
    plex: async (): Promise<PlexLink | null> => { const p = findPlugin('plex'); return p ? pluginEndpointClient(p, 'default') : null },
    clientId: plexClientId,
    ha: haLink,
    restart: restartPlex,
    audit: (action, details) => auditOrThrow(action, 'plugin:plex', details),
    publish: e => publish(e),
    state: new FileAlertState(),
    now: () => Date.now(),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    unlocked: isUnlocked,
    log,
  }
}

let shared: IdentityService | null = null
export function identityService(log?: (m: string) => void): IdentityService { return (shared ??= new IdentityService(productionDeps(log))) }
