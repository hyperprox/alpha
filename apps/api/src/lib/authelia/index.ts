// =============================================================================
//  HyperProx — Authelia: the live wiring
//
//  Authelia runs in a guest (a Docker container or a system service). HyperProx finds the guest from the plug-in's
//  address (or its "machine" setting), then runs short, fixed commands there through Remote access (lib/remote): every
//  name in a command is checked against a strict pattern first and file contents travel as base64 on stdin, never in a
//  command line. Secrets never appear in a command: a new client secret is made by `authelia crypto hash generate
//  --random` and read from its output.
// =============================================================================

import { randomBytes } from 'node:crypto'
import { auditOrThrow } from '../audit'
import { machineId } from '../guest-id'
import { homePve } from '../pve-env'
import { productionRemoteExecutor } from '../remote/executor'
import type { Machine } from '../remote/types'
import type { ProxmoxClient } from '../proxmox-client'
import { registerSsoConnector, SsoConnectorRefusal, loadSso } from '../sso'
import { SsoPluginRefusal, baseUrl, findGuestByUrl, jsonClient, settingsOf, text } from '../sso-plugins/common'
import { AutheliaService, type AutheliaDeps, type AutheliaIo, type Snapshot, type WriteResult } from './service'
import { CLIENT_ID } from './files'

export * from './service'
export { CLIENT_ID } from './files'
export const PLUGIN_ID = 'authelia'

const PATH = /^[A-Za-z0-9._\/-]{1,120}$/
const NAME = /^[A-Za-z0-9._-]{1,60}$/
const FILE = /^[A-Za-z0-9._-]{1,60}$/

export interface Layout { dir: string; inDir: string; runtime: 'docker' | 'systemd'; name: string; users: string; config: string }

/** The settings as a checked layout, or a refusal in words. Nothing unchecked reaches a command. */
export function layoutOf(s: Record<string, string>): Layout {
  const dir = (s.config_path || '/opt/authelia/config').trim().replace(/\/+$/, '')
  const inDir = (s.container_config_dir || '/config').trim().replace(/\/+$/, '')
  const runtime = (s.runtime || 'docker').trim().toLowerCase()
  const name = (s.service || 'authelia').trim()
  const users = (s.users_file || 'users_database.yml').trim()
  const config = (s.config_file || 'configuration.yml').trim()
  if (!PATH.test(dir) || !dir.startsWith('/') || dir.includes('..')) throw new SsoPluginRefusal('bad_settings', 'The configuration folder must be a plain absolute path such as /opt/authelia/config.', 409)
  if (!PATH.test(inDir) || !inDir.startsWith('/') || inDir.includes('..')) throw new SsoPluginRefusal('bad_settings', 'The folder inside the container must be a plain absolute path such as /config.', 409)
  if (runtime !== 'docker' && runtime !== 'systemd') throw new SsoPluginRefusal('bad_settings', 'How Authelia runs must be docker or systemd.', 409)
  if (!NAME.test(name)) throw new SsoPluginRefusal('bad_settings', 'The container or service name may only have letters, digits, dots, dashes and underscores.', 409)
  if (!FILE.test(users) || !FILE.test(config) || users.includes('..') || config.includes('..')) throw new SsoPluginRefusal('bad_settings', 'The file names may only have letters, digits, dots, dashes and underscores.', 409)
  return { dir, inDir, runtime, name, users, config }
}

const validateCmd = (l: Layout) => l.runtime === 'docker'
  ? `docker exec ${l.name} authelia validate-config --config ${l.inDir}/${l.config} </dev/null`
  : `authelia validate-config --config ${l.dir}/${l.config} </dev/null`
const logsCmd = (l: Layout) => l.runtime === 'docker'
  ? `docker logs --since 24h ${l.name} 2>&1 </dev/null`
  : `journalctl -u ${l.name} --since '24 hours ago' --no-pager -o cat 2>&1 </dev/null`
const restartCmd = (l: Layout) => l.runtime === 'docker' ? `docker restart ${l.name} </dev/null >/dev/null` : `systemctl restart ${l.name} </dev/null`
const hashCmd = (l: Layout) => `${l.runtime === 'docker' ? `docker exec ${l.name} authelia` : 'authelia'} crypto hash generate pbkdf2 --random --random.length 48 --random.charset alphanumeric </dev/null 2>&1`

/** The read script. `m` is a random marker, so no file can fake a section boundary. */
export function snapshotScript(l: Layout, m: string): string {
  return [
    'cd ' + `'${l.dir}'` + ' || exit 2',
    `echo "${m} USERS"; cat '${l.users}'; echo`,
    `echo "${m} USERSSHA"; sha256sum '${l.users}' | cut -d' ' -f1`,
    `echo "${m} CONFIG"; cat '${l.config}'; echo`,
    `echo "${m} CONFIGSHA"; sha256sum '${l.config}' | cut -d' ' -f1`,
    `echo "${m} VALIDATE"; ${validateCmd(l)} 2>&1 | tail -n 12; echo "${m} VALCODE \${PIPESTATUS[0]}"`,
    `echo "${m} LOGS"; ${logsCmd(l)} | grep -E 'authentication' | tail -n 3000`,
    `echo "${m} END"`,
  ].join('\n')
}

export function parseSnapshot(out: string, m: string): Omit<Snapshot, 'healthy'> {
  const parts = out.split(new RegExp(`^${m} (USERS|USERSSHA|CONFIG|CONFIGSHA|VALIDATE|VALCODE \\d+|LOGS|END)\\s*$`, 'm'))
  const get = (name: string) => { const i = parts.indexOf(name); return i >= 0 ? parts[i + 1] ?? '' : null }
  const code = parts.find(p => /^VALCODE \d+$/.test(p))
  const users = get('USERS'), config = get('CONFIG'), usersSha = get('USERSSHA'), configSha = get('CONFIGSHA')
  if (users === null || config === null || usersSha === null || configSha === null || get('END') === null) throw new SsoPluginRefusal('unreadable', 'HyperProx could not read Authelia\'s files in the machine. Check the configuration folder in the plug-in\'s settings.', 502)
  const msg = (get('VALIDATE') ?? '').trim()
  return {
    users: users.replace(/\n$/, ''), config: config.replace(/\n$/, ''), usersSha: usersSha.trim(), configSha: configSha.trim(),
    validate: { ok: code === 'VALCODE 0', message: text(msg.split('\n').slice(-3).join(' ')) }, logs: get('LOGS') ?? '',
  }
}

export function writeScript(l: Layout, file: 'users' | 'config', expectedSha: string, content: string): string {
  const f = file === 'users' ? l.users : l.config
  const b64 = Buffer.from(content, 'utf8').toString('base64').replace(/(.{76})/g, '$1\n')
  return [
    'set -e', `cd '${l.dir}'`, `f='${f}'`,
    `cur=$(sha256sum "$f" | cut -d' ' -f1)`,
    `if [ "$cur" != '${expectedSha}' ]; then echo "HPX:changed"; exit 0; fi`,
    'ts=$(date +%Y%m%d-%H%M%S)', 'cp -p "$f" "$f.bak-$ts"',
    'base64 -d > "$f.hpx-new" <<\'HPXEOF\'', b64, 'HPXEOF',
    'chmod --reference="$f" "$f.hpx-new"; chown --reference="$f" "$f.hpx-new" 2>/dev/null || true',
    'mv "$f.hpx-new" "$f"',
    ...(file === 'config' ? [`if ! OUT=$(${validateCmd(l)} 2>&1); then cp -p "$f.bak-$ts" "$f"; echo "HPX:invalid"; echo "$OUT" | tail -n 6; exit 0; fi`] : []),
    'echo "HPX:ok $ts"',
  ].join('\n')
}

export function parseWrite(out: string): WriteResult {
  const ok = /^HPX:ok (\d{8}-\d{6})$/m.exec(out)
  if (ok) return { ok: true, backup: ok[1] }
  if (/^HPX:changed$/m.test(out)) return { ok: false, reason: 'changed', message: '' }
  if (/^HPX:invalid$/m.test(out)) return { ok: false, reason: 'invalid', message: text(out.split('\n').slice(out.split('\n').findIndex(x => x === 'HPX:invalid') + 1).join(' ')) }
  throw new SsoPluginRefusal('failed', 'The file could not be written in the machine. Nothing was changed.', 502)
}

export function restoreScript(l: Layout, file: 'users' | 'config', backup: string): string {
  if (!/^\d{8}-\d{6}$/.test(backup)) throw new Error('bad backup name')
  const f = file === 'users' ? l.users : l.config
  return `set -e\ncd '${l.dir}'\ncp -p '${f}.bak-${backup}' '${f}'\necho "HPX:restored"`
}

export function parseHash(out: string): { password: string; digest: string } {
  const p = /Random Password:\s*(\S+)/.exec(out)?.[1], d = /Digest:\s*(\S+)/.exec(out)?.[1]
  if (!p || !d) throw new SsoPluginRefusal('hash_failed', 'Authelia did not make a secret. Its version may be too old for this (it needs 4.38 or newer).', 502)
  return { password: p, digest: d }
}

const homeFetch: Pick<ProxmoxClient, 'fetchStrict'> = {
  fetchStrict: <T>(path: string, method?: string, body?: string, timeoutMs?: number) => homePve().fetchStrict<T>(path, method, body, timeoutMs),
}

export interface Runner { run(script: string, timeoutMs?: number): Promise<{ code: number; output: string }> }

export function autheliaIo(s: Record<string, string>, runner: Runner, fetchImpl: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))): AutheliaIo | null {
  if (!s.url) return null
  const base = baseUrl(s.url, 'Authelia')
  const l = layoutOf(s)
  const probe = jsonClient(base, [], {}, fetchImpl)
  const healthy = async () => { try { const r = await probe('/api/health', { timeoutMs: 5000 }); return String(r?.status ?? '').toUpperCase() === 'OK' } catch { return false } }
  const must = async (script: string, ms = 60_000) => {
    const r = await runner.run(script, ms)
    return r.output
  }
  return {
    async snapshot() {
      const m = `@@hpx-${randomBytes(8).toString('hex')}@@`
      const snap = parseSnapshot(await must(snapshotScript(l, m), 90_000), m)
      return { ...snap, healthy: await healthy() }
    },
    async write(file, sha, content) { return parseWrite(await must(writeScript(l, file, sha, content))) },
    async restore(file, backup) { if (!/HPX:restored/.test(await must(restoreScript(l, file, backup)))) throw new SsoPluginRefusal('failed', 'The backup could not be put back. It is beside the file, named with .bak and the time.', 502) },
    async restart() {
      await must(restartCmd(l), 90_000)
      for (let i = 0; i < 15; i++) { await sleep(2000); if (await healthy()) return true }
      return false
    },
    async hash() { return parseHash(await must(hashCmd(l))) },
  }
}

async function productionRunner(s: Record<string, string>): Promise<Runner> {
  const found = await findGuestByUrl(s.host ? `http://${s.host.trim()}` : baseUrl(s.url, 'Authelia'))
  if (!found) throw new SsoPluginRefusal('no_guest', 'HyperProx does not know which machine Authelia runs in. Pick it on the Authelia page; HyperProx remembers it.', 409)
  const g = found.guest
  const m: Machine = { id: machineId({ type: g.type, vmid: g.vmid }), kind: g.type, name: g.name, node: g.node, vmid: g.vmid, running: true }
  const executor = productionRemoteExecutor(homeFetch)
  return {
    async run(script, timeoutMs = 60_000) {
      const r = await executor.run(m, script, { timeoutMs, maxOutputBytes: 3_000_000 }).catch((e: any) => { throw new SsoPluginRefusal('refused', `HyperProx could not enter the machine (${text(e).slice(0, 120)}).`, 409) })
      return { code: r.code, output: r.output }
    },
  }
}

export function productionAuthelia(): AutheliaService {
  const deps: AutheliaDeps = {
    io: async () => { const s = await settingsOf(PLUGIN_ID); return s.url ? autheliaIo(s, await productionRunner(s)) : null },
    publicUrl: async () => (await settingsOf(PLUGIN_ID)).url ?? '',
    signInConnected: async () => {
      const [{ config }, s] = await Promise.all([loadSso(), settingsOf(PLUGIN_ID)])
      return !!(config.oidc.enabled && config.oidc.clientId === CLIENT_ID && s.url && config.oidc.issuer.replace(/\/+$/, '') === s.url.replace(/\/+$/, ''))
    },
    audit: (a, d) => auditOrThrow(a, 'plugin:authelia', d),
  }
  return new AutheliaService(deps)
}

let svc: AutheliaService | null = null
export function autheliaService(): AutheliaService { return svc ?? (svc = productionAuthelia()) }
export function setAutheliaService(s: AutheliaService | null): void { svc = s }

/** "Connect as sign-in": an OIDC client for HyperProx in Authelia's configuration; the plain secret goes to the owner's route. */
export function installAutheliaConnector(service: () => AutheliaService = autheliaService, settings: () => Promise<Record<string, string>> = () => settingsOf(PLUGIN_ID)): void {
  registerSsoConnector({
    app: PLUGIN_ID,
    async connect({ redirectUri, body, actor }) {
      const s = await settings()
      if (!s.url) throw new SsoConnectorRefusal('not_connected', 'Authelia is not connected yet. Add its address in the plug-in\'s settings first.')
      const issuer = baseUrl(s.url, 'Authelia')
      if (issuer.startsWith('http://') && body.insecure !== true) throw new SsoConnectorRefusal('tls_required', 'Authelia is reached only over http://, which sends sign-ins unencrypted. Put it behind https, or on a trusted lab network only, allow an unencrypted provider.')
      let r: { secret: string | null; created: boolean }
      try { r = await service().connectOidc(redirectUri, body.rotateSecret === true, actor) }
      catch (e) { if (e instanceof SsoPluginRefusal) throw new SsoConnectorRefusal(e.code, e.message, e.status); throw e }
      return {
        oidc: { issuer, clientId: CLIENT_ID, label: 'Authelia', scopes: 'openid profile email groups', groupsClaim: 'groups', authMethod: 'basic', insecureHttp: issuer.startsWith('http://') },
        ...(r.secret ? { oidcClientSecret: r.secret } : {}),
        mapping: { admin: ['hyperprox-admins'], operator: ['hyperprox-operators'], viewer: ['hyperprox-viewers'] },
        summary: r.created ? 'Authelia now has an OpenID client for HyperProx (checked by Authelia, restarted, backed up beside the file). Add people to the groups hyperprox-admins, hyperprox-operators or hyperprox-viewers in its users file to give them a role.'
          : r.secret ? 'The HyperProx client in Authelia has a new secret and the return address is in place.' : 'The HyperProx client was already in Authelia\'s configuration with this return address; its secret is unchanged.',
      }
    },
  })
}
installAutheliaConnector()
