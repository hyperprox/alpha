// =============================================================================
//  HyperProx — Credential Store
//  Source of truth is the vault. Each category/provider is one Secure Note in
//  the HyperProx collection, named `hyperprox:<category>/<provider>`, with one
//  hidden field per key. While unlocked, reads come from the in-memory unlock
//  cache and writes go through to the vault as the requesting user. While
//  locked there is nothing to read: every call throws VaultLockedError.
//
//  The exported functions and signatures are unchanged from the Postgres store
//  they replace, so callers do not change.
//
//  seedFromEnv() is the one-time migration from the old store (encrypted
//  Postgres rows + .env values) into the vault, run on the first Owner unlock.
// =============================================================================

import { PrismaClient } from '@prisma/client'
import { existsSync, readFileSync } from 'fs'
import { updateEnvFile } from './env-file'
import { decrypt, mask } from './crypto'
import { getBroker, type SecretItem } from './vault/broker'
import { isUnlocked, cachedSecret, putCachedSecret, removeCachedSecret, onLock, onUnlock } from './vault/state'
import { actingSid, currentContext, grantedPluginSettingsSid, isSsoContext, isTokenContext } from './auth'
import { appLog } from './log-once'

export interface CredentialDef {
  category: string
  provider: string
  key:      string
  label:    string
  masked:   boolean
  envKey?:  string   // corresponding .env key to seed from
}

export class VaultLockedError extends Error {
  constructor(what = 'credentials') {
    super(`HyperProx is locked — sign in to unlock the vault before reading ${what}`)
    this.name = 'VaultLockedError'
  }
}

// ---------------------------------------------------------------------------
//  Credential definitions — the full schema of what HyperProx manages
// ---------------------------------------------------------------------------

export const CREDENTIAL_DEFS: CredentialDef[] = [
  // Proxmox
  { category: 'proxmox', provider: 'proxmox', key: 'host',         label: 'Host IP',       masked: false, envKey: 'PROXMOX_HOST' },
  { category: 'proxmox', provider: 'proxmox', key: 'port',         label: 'Port',           masked: false, envKey: 'PROXMOX_PORT' },
  { category: 'proxmox', provider: 'proxmox', key: 'user',         label: 'User',           masked: false, envKey: 'PROXMOX_USER' },
  { category: 'proxmox', provider: 'proxmox', key: 'token_id',     label: 'Token ID',       masked: false, envKey: 'PROXMOX_TOKEN_ID' },
  { category: 'proxmox', provider: 'proxmox', key: 'token_secret', label: 'Token Secret',   masked: true,  envKey: 'PROXMOX_TOKEN_SECRET' },

  // NPM
  { category: 'proxy', provider: 'npm', key: 'url',      label: 'NPM URL',      masked: false, envKey: 'NPM_URL' },
  { category: 'proxy', provider: 'npm', key: 'email',    label: 'Email',        masked: false, envKey: 'NPM_EMAIL' },
  { category: 'proxy', provider: 'npm', key: 'password', label: 'Password',     masked: true,  envKey: 'NPM_PASSWORD' },

  // GoDaddy
  { category: 'dns', provider: 'godaddy', key: 'api_key',    label: 'API Key',    masked: false, envKey: 'GODADDY_API_KEY' },
  { category: 'dns', provider: 'godaddy', key: 'api_secret', label: 'API Secret', masked: true,  envKey: 'GODADDY_API_SECRET' },

  // Cloudflare
  // An API token (Zone: Read + DNS: Edit) is the normal login. The email is only for a legacy Global API Key
  // pasted in the token field; beside an ordinary token it is ignored (lib/dns-providers.ts cloudflareFrom).
  { category: 'dns', provider: 'cloudflare', key: 'api_token', label: 'API Token', masked: true, envKey: 'CLOUDFLARE_API_TOKEN' },
  { category: 'dns', provider: 'cloudflare', key: 'email',     label: 'Email (only with a Global API Key)', masked: false, envKey: 'CLOUDFLARE_EMAIL' },

  // Namecheap
  { category: 'dns', provider: 'namecheap', key: 'api_key',  label: 'API Key',  masked: true,  envKey: 'NAMECHEAP_API_KEY' },
  { category: 'dns', provider: 'namecheap', key: 'username', label: 'Username', masked: false, envKey: 'NAMECHEAP_USERNAME' },

  // Single sign-on (lib/sso). The settings that are not secret travel as one JSON field; the two secrets are their own.
  { category: 'auth', provider: 'sso', key: 'config',             label: 'Single sign-on settings (no secrets)', masked: false },
  { category: 'auth', provider: 'sso', key: 'oidc_client_secret', label: 'Single sign-on client secret',        masked: true  },
  { category: 'auth', provider: 'sso', key: 'ldap_bind_password', label: 'Directory (LDAP) bind password',      masked: true  },

  // Ollama / AI
  { category: 'ai', provider: 'ollama', key: 'url',   label: 'Ollama URL',     masked: false, envKey: 'OLLAMA_URL' },
  { category: 'ai', provider: 'ollama', key: 'model', label: 'Active Model',    masked: false, envKey: 'OLLAMA_MODEL' },

  // Cloud AI providers — optional. Present so a fresh install is useful before
  // anyone has downloaded a local model.
  { category: 'ai', provider: 'anthropic', key: 'api_key',  label: 'Anthropic API Key', masked: true,  envKey: 'ANTHROPIC_API_KEY' },
  { category: 'ai', provider: 'anthropic', key: 'model',    label: 'Anthropic Model',   masked: false, envKey: 'ANTHROPIC_MODEL' },
  { category: 'ai', provider: 'openai',    key: 'api_key',  label: 'OpenAI API Key',    masked: true,  envKey: 'OPENAI_API_KEY' },
  { category: 'ai', provider: 'openai',    key: 'model',    label: 'OpenAI Model',      masked: false, envKey: 'OPENAI_MODEL' },
  { category: 'ai', provider: 'openai',    key: 'base_url', label: 'OpenAI Base URL',   masked: false, envKey: 'OPENAI_BASE_URL' },
  // The AI operator's local tier (lib/ai/operator): an OpenAI-compatible server on the network. Only its key is
  // secret, so only the key is here; its address and model are ordinary settings in the database. No envKey.
  { category: 'ai', provider: 'operator-local', key: 'api_key', label: 'AI operator local-tier key', masked: true },

  // Remote access (lib/remote). No envKey: these were never in .env.
  { category: 'remote', provider: 'tailscale', key: 'api_token',           label: 'API access token',                 masked: true  },
  { category: 'remote', provider: 'tailscale', key: 'oauth_client_id',     label: 'OAuth client ID (instead of a token)', masked: false },
  { category: 'remote', provider: 'tailscale', key: 'oauth_client_secret', label: 'OAuth client secret',              masked: true  },
  { category: 'remote', provider: 'tailscale', key: 'tailnet',             label: 'Tailnet (blank: your own)',        masked: false },
  { category: 'remote', provider: 'tailscale', key: 'default_tags',        label: 'Default tags, e.g. tag:server',    masked: false },
  { category: 'remote', provider: 'tailscale', key: 'default_accept_dns_ct', label: 'One-click: MagicDNS on containers (yes/no)', masked: false },
  { category: 'remote', provider: 'tailscale', key: 'default_accept_dns_vm', label: 'One-click: MagicDNS on VMs (yes/no)', masked: false },
  { category: 'remote', provider: 'netbird',   key: 'management_url',      label: 'Management URL (blank: NetBird Cloud)', masked: false },
  { category: 'remote', provider: 'netbird',   key: 'api_token',           label: 'Personal access token',            masked: true  },
  { category: 'remote', provider: 'netbird',   key: 'default_groups',      label: 'Default groups (comma separated)', masked: false },
  { category: 'remote', provider: 'netbird',   key: 'default_accept_dns_ct', label: 'One-click: NetBird DNS on containers (yes/no)', masked: false },
  { category: 'remote', provider: 'netbird',   key: 'default_accept_dns_vm', label: 'One-click: NetBird DNS on VMs (yes/no)', masked: false },
  // MikroTik WireGuard: a separate, limited RouterOS login (group: read, write, api, rest-api) for peers only.
  { category: 'remote', provider: 'routeros-write', key: 'username', label: 'MikroTik WireGuard login (limited group)', masked: false },
  { category: 'remote', provider: 'routeros-write', key: 'password', label: 'Its password', masked: true },

  // HyperProx system
  { category: 'system', provider: 'hyperprox', key: 'app_url',   label: 'App URL',   masked: false, envKey: 'NEXT_PUBLIC_API_URL' },
  // Grafana's admin password: read by Grafana only when it first sets up its database, and needed after
  // that only for `grafana cli` work (its login form and basic auth are off). The installer puts it in
  // .env for that first start; the first Owner sign-in moves it here and blanks it in .env.
  { category: 'system', provider: 'grafana',   key: 'admin_password', label: 'Grafana admin password', masked: true, envKey: 'GRAFANA_ADMIN_PASSWORD' },
]

/** .env keys that grant access and are blanked once their value is in the vault. */
export const SECRET_ENV_KEYS: string[] = CREDENTIAL_DEFS
  .filter(d => d.envKey && (d.masked || d.key === 'api_key'))
  .map(d => d.envKey!)

/** Keys that stop existing as stored values once the vault gate is in place. */
export const RETIRED_ENV_KEYS = ['ENCRYPTION_KEY', 'JWT_SECRET']

/** Rows of the old store that are dropped, not migrated (the retired HyperProx password). */
const RETIRED_ROWS = new Set([
  'system/hyperprox/admin_password_hash',
  'system/hyperprox/admin_setup_hash',
  'system/hyperprox/jwt_secret',
])

// ---------------------------------------------------------------------------
//  Vault item layout
// ---------------------------------------------------------------------------

export const ITEM_PREFIX = 'hyperprox:'

export function itemName(category: string, provider: string): string {
  return `${ITEM_PREFIX}${category}/${provider}`
}

const META_MARK = 'hyperprox-meta:'
const NOTE_HEAD = 'Managed by HyperProx. Each hidden field is one setting; edit values here or in HyperProx.'

interface ItemMeta { updatedAt: Record<string, string> }

function readMeta(item: SecretItem | undefined): ItemMeta {
  const line = item?.notes?.split('\n').find(l => l.startsWith(META_MARK))
  if (line) {
    try {
      const m = JSON.parse(line.slice(META_MARK.length))
      if (m && typeof m.updatedAt === 'object') return { updatedAt: { ...m.updatedAt } }
    } catch { /* hand-edited — start again */ }
  }
  return { updatedAt: {} }
}

function writeMeta(meta: ItemMeta): string {
  return `${NOTE_HEAD}\n${META_MARK}${JSON.stringify(meta)}`
}

function requireUnlocked(what?: string): void {
  if (!isUnlocked()) throw new VaultLockedError(what)
}

/** A vault write attempted for an API token's request. Tokens never write to the vault (lib/auth.ts actingSid). */
const GRANTER_SIGNED_OUT = 'This token may save plug-in settings, but the owner who allowed it is not signed in, so there is no vault session to save with. Sign in as that owner and try again.'

export class TokenVaultWriteError extends Error {
  constructor(message = 'API tokens cannot change what HyperProx keeps in its vault. Sign in and make this change as a person.') {
    super(message)
    this.name = 'TokenVaultWriteError'
  }
}

/** A vault write attempted for a single-sign-on session. Only a vault sign-in can write to the vault (lib/auth.ts actingSid). */
export class SsoVaultWriteError extends Error {
  constructor(message = 'You signed in with single sign-on, and that cannot change what HyperProx keeps in its vault. Sign in with the vault account to make this change.') {
    super(message)
    this.name = 'SsoVaultWriteError'
  }
}

/**
 * The session to write with. `target` is the item a write goes to: an API token's write is refused unless it is
 * an owner-granted plug-in settings save to that plug-in's own item (lib/auth.ts grantedPluginSettingsSid).
 */
function requireSid(target?: { category: string; provider: string }): string {
  requireUnlocked()
  if (isSsoContext()) throw new SsoVaultWriteError()
  if (isTokenContext()) {
    const granted = target ? grantedPluginSettingsSid(target.category, target.provider) : null
    if (granted) return granted
    if (target && currentContext()?.pluginSettings) throw new TokenVaultWriteError(GRANTER_SIGNED_OUT)
    throw new TokenVaultWriteError()
  }
  const sid = actingSid()
  if (!sid) throw new VaultLockedError('credentials (no signed-in session to write with)')
  return sid
}

/**
 * Whether a vault write can happen now, by requireSid's own rule: unlocked, and a signed-in session to
 * write with. An unlocked vault with nobody signed in can be read but not written, so a caller about to
 * create something that ends in a vault write asks this, not whether a read works.
 */
export function vaultWritable(): boolean {
  try { requireSid(); return true } catch { return false }
}

// One vault write per item at a time, always sending the latest cached fields.
// A vault write takes seconds, so writes that arrive while one is running are
// coalesced into a single follow-up write (a settings form saving three keys of
// one provider costs at most two writes, and none of the keys is lost).
interface WriteQueue { running: Promise<void> | null; queued: Promise<void> | null }
const writeQueues = new Map<string, WriteQueue>()

async function doWrite(name: string, sid: string): Promise<void> {
  const item = cachedSecret(name)
  if (!item) return
  const broker = getBroker()
  if (Object.keys(item.fields).length === 0) {
    if (item.id) await broker.deleteSecret(sid, name)
    removeCachedSecret(name)
    return
  }
  const saved = await broker.upsertSecret(sid, name, { ...item.fields }, item.notes)
  const latest = cachedSecret(name)
  if (latest) putCachedSecret({ ...latest, id: saved.id, revisionDate: saved.revisionDate })
}

function writeThrough(name: string, sid: string): Promise<void> {
  let q = writeQueues.get(name)
  if (!q) { q = { running: null, queued: null }; writeQueues.set(name, q) }
  const queue = q
  if (queue.queued) return queue.queued

  const start = async (): Promise<void> => {
    queue.queued = null
    queue.running = doWrite(name, sid)
    try { await queue.running }
    finally {
      queue.running = null
      if (!queue.queued && writeQueues.get(name) === queue) writeQueues.delete(name)
    }
  }

  if (!queue.running) return start()
  queue.queued = queue.running.catch(() => undefined).then(start)
  return queue.queued
}

// ---------------------------------------------------------------------------
//  Process environment bridge
//  Many routes still build their hypervisor/NPM clients from process.env. Once
//  the values live only in the vault, they are put into process.env at unlock
//  and taken out again at lock, so those callers keep working and nothing is
//  left in the environment while locked.
// ---------------------------------------------------------------------------

const envOriginals = new Map<string, string | undefined>()

function setEnvFromVault(def: CredentialDef, value: string | undefined): void {
  if (!def.envKey) return
  if (!envOriginals.has(def.envKey)) envOriginals.set(def.envKey, process.env[def.envKey])
  if (value === undefined || value === '') {
    const orig = envOriginals.get(def.envKey)
    if (orig === undefined || SECRET_ENV_KEYS.includes(def.envKey)) delete process.env[def.envKey]
    else process.env[def.envKey] = orig
  } else {
    process.env[def.envKey] = value
  }
}

/** Copy vault values for env-backed settings into process.env (call after unlock). */
export function hydrateEnvFromVault(): void {
  if (!isUnlocked()) return
  for (const def of CREDENTIAL_DEFS) {
    const v = cachedSecret(itemName(def.category, def.provider))?.fields[def.key]
    if (v !== undefined && v !== '') setEnvFromVault(def, v)
  }
}

/** Put process.env back as it was before the unlock (secrets removed). */
export function restoreEnvAfterLock(): void {
  for (const [key, orig] of envOriginals) {
    if (orig === undefined || SECRET_ENV_KEYS.includes(key) || RETIRED_ENV_KEYS.includes(key)) delete process.env[key]
    else process.env[key] = orig
  }
  envOriginals.clear()
}

let lockListener = false
function ensureLockListener(): void {
  if (lockListener) return
  lockListener = true
  onLock(() => restoreEnvAfterLock())
  // After an API restart that the keyholder carried across, the env copies the old code reads come back too.
  onUnlock((how) => { if (how === 'restored') hydrateEnvFromVault() })
}
ensureLockListener()

// ---------------------------------------------------------------------------
//  Get a single credential
// ---------------------------------------------------------------------------

export async function getCredential(category: string, provider: string, key: string): Promise<string | null> {
  requireUnlocked(`${category}/${provider}/${key}`)
  const v = cachedSecret(itemName(category, provider))?.fields[key]
  return v === undefined ? null : v
}

// ---------------------------------------------------------------------------
//  Get all credentials for a provider (map)
// ---------------------------------------------------------------------------

export async function getProviderCredentials(category: string, provider: string): Promise<Record<string, string>> {
  requireUnlocked(`${category}/${provider}`)
  return { ...(cachedSecret(itemName(category, provider))?.fields ?? {}) }
}

// ---------------------------------------------------------------------------
//  Set a credential (cache + write-through to the vault)
// ---------------------------------------------------------------------------

export async function setCredential(category: string, provider: string, key: string, value: string, _masked = true): Promise<void> {
  const sid  = requireSid({ category, provider })
  const name = itemName(category, provider)
  const prev = cachedSecret(name)
  const meta = readMeta(prev)
  meta.updatedAt[key] = new Date().toISOString()

  const fields = { ...(prev?.fields ?? {}), [key]: value }
  putCachedSecret({ name, id: prev?.id ?? '', fields, notes: writeMeta(meta) })

  try {
    await writeThrough(name, sid)
  } catch (e) {
    // Put the old value back unless something newer has replaced ours meanwhile.
    const now = cachedSecret(name)
    if (now && now.fields[key] === value) {
      const restored = { ...now.fields }
      if (prev && key in prev.fields) restored[key] = prev.fields[key]
      else delete restored[key]
      putCachedSecret({ ...now, fields: restored })
    }
    throw e
  }

  const def = CREDENTIAL_DEFS.find(d => d.category === category && d.provider === provider && d.key === key)
  if (def) setEnvFromVault(def, value)
}

/**
 * Several keys of one provider in a single vault write. They live in one vault item, so the item is
 * written once with all of them, and a failure leaves none of them changed: for values that only make
 * sense together (a private key and its certificate), never a half-updated pair.
 */
export async function setCredentials(category: string, provider: string, values: Record<string, string>): Promise<void> {
  const keys = Object.keys(values)
  if (!keys.length) return
  const sid  = requireSid({ category, provider })
  const name = itemName(category, provider)
  const prev = cachedSecret(name)
  const meta = readMeta(prev)
  const at = new Date().toISOString()
  for (const k of keys) meta.updatedAt[k] = at

  putCachedSecret({ name, id: prev?.id ?? '', fields: { ...(prev?.fields ?? {}), ...values }, notes: writeMeta(meta) })

  try {
    await writeThrough(name, sid)
  } catch (e) {
    // Put every old value back, unless something newer has replaced ours meanwhile.
    const now = cachedSecret(name)
    if (now && keys.every(k => now.fields[k] === values[k])) {
      const restored = { ...now.fields }
      for (const k of keys) {
        if (prev && k in prev.fields) restored[k] = prev.fields[k]
        else delete restored[k]
      }
      putCachedSecret({ ...now, fields: restored })
    }
    throw e
  }

  for (const k of keys) {
    const def = CREDENTIAL_DEFS.find(d => d.category === category && d.provider === provider && d.key === k)
    if (def) setEnvFromVault(def, values[k])
  }
}

// ---------------------------------------------------------------------------
//  Get all for a category — returns masked values for UI
// ---------------------------------------------------------------------------

export async function getCategoryForUI(category: string): Promise<Array<{
  provider: string; key: string; label: string; value: string; masked: boolean; isSet: boolean
  decryptFailed: boolean
}>> {
  requireUnlocked(`the ${category} settings`)
  const defs = CREDENTIAL_DEFS.filter(d => d.category === category)

  return defs.map(def => {
    const plain = cachedSecret(itemName(def.category, def.provider))?.fields[def.key]
    const isSet = plain !== undefined && plain !== ''
    return {
      provider: def.provider,
      key:      def.key,
      label:    def.label,
      value:    isSet ? (def.masked ? mask(plain!) : plain!) : '',
      masked:   def.masked,
      isSet,
      // Kept for the settings page: values in the vault cannot be "stored but unreadable".
      decryptFailed: false,
    }
  })
}

// ---------------------------------------------------------------------------
//  Delete a credential
// ---------------------------------------------------------------------------

export async function deleteCredential(category: string, provider: string, key: string): Promise<void> {
  const sid  = requireSid()
  const name = itemName(category, provider)
  const prev = cachedSecret(name)
  if (!prev || !(key in prev.fields)) return

  const fields = { ...prev.fields }
  delete fields[key]
  const meta = readMeta(prev)
  delete meta.updatedAt[key]
  putCachedSecret({ ...prev, fields, notes: writeMeta(meta) })

  try {
    await writeThrough(name, sid)
  } catch (e) {
    const now = cachedSecret(name)
    if (now && !(key in now.fields)) putCachedSecret({ ...now, fields: { ...now.fields, [key]: prev.fields[key] } })
    throw e
  }

  const def = CREDENTIAL_DEFS.find(d => d.category === category && d.provider === provider && d.key === key)
  if (def) setEnvFromVault(def, undefined)
}

/**
 * Remove a whole provider item (every key) in one vault write: the item is deleted, not left empty.
 * For per-object items such as a notification channel's secret (hyperprox:notify/<id>).
 */
export async function deleteProviderCredentials(category: string, provider: string): Promise<void> {
  const sid  = requireSid()
  const name = itemName(category, provider)
  const prev = cachedSecret(name)
  if (!prev) return
  putCachedSecret({ ...prev, fields: {} })
  try {
    await writeThrough(name, sid)
  } catch (e) {
    const now = cachedSecret(name)
    if (!now || Object.keys(now.fields).length === 0) putCachedSecret(prev)
    throw e
  }
}

// ---------------------------------------------------------------------------
//  List the keys under a provider — without exposing the values.
// ---------------------------------------------------------------------------

export async function listCredentialKeys(
  category: string,
  provider: string,
): Promise<Array<{ key: string; updatedAt: Date }>> {
  requireUnlocked(`${category}/${provider}`)
  const item = cachedSecret(itemName(category, provider))
  if (!item) return []
  const meta = readMeta(item)
  return Object.keys(item.fields)
    .sort()
    .map(key => ({ key, updatedAt: meta.updatedAt[key] ? new Date(meta.updatedAt[key]) : new Date(0) }))
}

// =============================================================================
//  Migration: Postgres + .env → vault (first Owner unlock)
// =============================================================================

interface CredentialRow { id: string; category: string; provider: string; key: string; value: string; updatedAt: Date }

/** The slice of Prisma the migration uses — so tests can pass a fake. */
export interface CredentialTable {
  credential: {
    findMany(args?: any): Promise<CredentialRow[]>
    deleteMany(args: { where: { id: { in: string[] } } }): Promise<unknown>
  }
}

let prismaClient: CredentialTable | null = null

function table(): CredentialTable {
  if (!prismaClient) prismaClient = new PrismaClient() as unknown as CredentialTable
  return prismaClient
}

/** Test seam: replace the Postgres client the migration reads from. */
export function setCredentialTable(t: CredentialTable | null): void {
  prismaClient = t
}

export function envFilePath(): string {
  return process.env.ENV_FILE_PATH || '/opt/hyperprox/.env'
}

export interface MigrationResult {
  migrated: number        // values written to the vault
  rowsDeleted: number
  envBlanked: string[]    // .env keys blanked
  backup?: string         // path of the .env backup written this run
}

/** Parse KEY=value lines (no expansion). Comments and blanks are ignored. */
function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line)
    if (!m) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) v = v.slice(1, -1)
    out.set(m[1], v)
  }
  return out
}

/** Blank `KEY=...` lines for the given keys, keeping every other line exactly. */
function blankEnv(text: string, keys: Set<string>): { text: string; blanked: string[] } {
  const blanked: string[] = []
  const lines = text.split('\n').map(line => {
    const m = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)$/.exec(line)
    if (!m || !keys.has(m[2])) return line
    const v = m[4].trim()
    if (v === '' || v === '""' || v === "''") return line
    blanked.push(m[2])
    return `${m[1]}${m[2]}${m[3]}`
  })
  return { text: lines.join('\n'), blanked }
}

/**
 * One-time migration into the vault, run on the first Owner unlock. Safe to run again:
 *  1. Collect every Postgres `credential` row (decrypted with the old ENCRYPTION_KEY) and every
 *     env-seeded value that has no row. A value already in the vault wins over both.
 *  2. Write them to the vault, then read the vault back and compare every value.
 *  3. Only then: delete the migrated rows and blank (no plaintext backup is kept)
 *     ENCRYPTION_KEY, JWT_SECRET and the seeded secrets in `.env`.
 * Any failure before step 3 leaves the old store untouched.
 */
export type MigrationStatus =
  | { state: 'idle' }
  | { state: 'running'; startedAt: string }
  | { state: 'done'; finishedAt: string; migrated: number; rowsDeleted: number; backup?: string }
  | { state: 'failed'; finishedAt: string; error: string }

let migration: MigrationStatus = { state: 'idle' }
let migrationJob: Promise<MigrationResult | undefined> | null = null

/** What the background migration is doing (shown to the Owner/Admin by GET /api/auth/status). */
export function migrationStatus(): MigrationStatus { return migration }

/** Resolves when the current background migration (if any) has finished. For tests and shutdown. */
export async function migrationSettled(): Promise<MigrationResult | undefined> { return migrationJob ?? undefined }

/**
 * Starts the one-time migration without holding up the sign-in. Resolves as soon as the old values are
 * being served from memory (or the migration has failed early, e.g. undecryptable rows), with whether
 * there was anything to migrate and the early error, if any. One run at a time.
 */
export function startMigration(sid: string, log: (msg: string, err?: string) => void = () => {}): Promise<{ started: boolean; error?: string }> {
  if (migrationJob) return Promise.resolve({ started: migration.state === 'running' })
  return new Promise(resolve => {
    let answered = false
    const answer = (v: { started: boolean; error?: string }) => { if (!answered) { answered = true; resolve(v) } }
    migration = { state: 'running', startedAt: new Date().toISOString() }
    migrationJob = seedFromEnv(sid, { onCacheReady: hasWork => answer({ started: hasWork }) })
      .then(r => {
        migration = { state: 'done', finishedAt: new Date().toISOString(), migrated: r.migrated, rowsDeleted: r.rowsDeleted, ...(r.backup ? { backup: r.backup } : {}) }
        answer({ started: false })
        return r
      }, (e: any) => {
        const error = e?.message ?? String(e)
        migration = { state: 'failed', finishedAt: new Date().toISOString(), error }
        log('[auth] vault migration failed; old credential store left in place', error)
        answer({ started: false, error })
        return undefined
      })
      .finally(() => { migrationJob = null })
  })
}

export async function seedFromEnv(sidArg?: string, opts: { onCacheReady?: (hasWork: boolean) => void } = {}): Promise<MigrationResult> {
  const result: MigrationResult = { migrated: 0, rowsDeleted: 0, envBlanked: [] }
  requireUnlocked('the credential store (migration)')
  const sid = sidArg ?? actingSid()
  if (!sid) throw new VaultLockedError('the credential store (migration needs a signed-in Owner)')

  const broker  = getBroker()
  const envPath = envFilePath()
  const envText = existsSync(envPath) ? readFileSync(envPath, 'utf8') : null
  const fileEnv = envText !== null ? parseEnv(envText) : new Map<string, string>()
  const envValue = (k: string): string | undefined => {
    const v = process.env[k] || fileEnv.get(k)
    return v ? v : undefined
  }

  // 1. Old store
  let rows: CredentialRow[] = []
  try {
    rows = await table().credential.findMany()
  } catch (e: any) {
    throw new Error(`Migration: cannot read the old credential table (${e?.message ?? e})`)
  }

  // ENCRYPTION_KEY may already be gone from process.env if a previous run blanked .env and this run
  // still has rows left (e.g. a failed delete); fall back to the backup's copy.
  if (rows.length && !process.env.ENCRYPTION_KEY) {
    const backup = envPath + '.pre-vault'
    const k = existsSync(backup) ? parseEnv(readFileSync(backup, 'utf8')).get('ENCRYPTION_KEY') : undefined
    if (k) process.env.ENCRYPTION_KEY = k
  }

  const pending = new Map<string, Record<string, string>>()   // item name → fields to add
  const migratedRowIds: string[] = []
  const add = (category: string, provider: string, key: string, value: string) => {
    const name = itemName(category, provider)
    const inVault = cachedSecret(name)?.fields[key]
    if (inVault !== undefined && inVault !== '') return      // vault already has it: vault wins
    const p = pending.get(name) ?? {}
    p[key] = value
    pending.set(name, p)
  }

  const undecryptable: string[] = []
  for (const row of rows) {
    const id3 = `${row.category}/${row.provider}/${row.key}`
    if (RETIRED_ROWS.has(id3)) { migratedRowIds.push(row.id); continue }
    let plain: string
    try { plain = decrypt(row.value) } catch { undecryptable.push(id3); continue }
    add(row.category, row.provider, row.key, plain)
    migratedRowIds.push(row.id)
  }
  if (undecryptable.length) {
    throw new Error(
      `Migration stopped: ${undecryptable.length} stored credential(s) cannot be decrypted with ENCRYPTION_KEY ` +
      `(${undecryptable.join(', ')}). Nothing was changed.`,
    )
  }

  const haveRow = new Set(rows.map(r => `${r.category}/${r.provider}/${r.key}`))
  for (const def of CREDENTIAL_DEFS) {
    if (!def.envKey || haveRow.has(`${def.category}/${def.provider}/${def.key}`)) continue
    const v = envValue(def.envKey)
    if (v) add(def.category, def.provider, def.key, v)
  }

  // 2. Serve the old values from memory straight away, so HyperProx works while the (slow) vault writes
  //    run. The old store is untouched until step 3, so a failure below loses nothing: the next Owner
  //    unlock tries again.
  const now = new Date().toISOString()
  const batch = [...pending].map(([name, adds]) => {
    const prev = cachedSecret(name)
    const meta = readMeta(prev)
    for (const k of Object.keys(adds)) meta.updatedAt[k] = now
    const item = { name, fields: { ...(prev?.fields ?? {}), ...adds }, notes: writeMeta(meta) }
    putCachedSecret({ ...item, id: prev?.id ?? '' })
    return item
  })
  hydrateEnvFromVault()
  opts.onCacheReady?.(pending.size > 0 || migratedRowIds.length > 0)

  //    Then write, and verify by reading the vault back.
  if (batch.length) {
    const saved = await broker.upsertSecrets(sid, batch)
    batch.forEach((item, i) => putCachedSecret({ ...item, id: saved[i].id }))
    for (const adds of pending.values()) result.migrated += Object.keys(adds).length
  }

  if (pending.size) {
    const back = new Map((await broker.listSecrets(sid)).map(i => [i.name, i]))
    for (const [name, adds] of pending) {
      for (const [k, v] of Object.entries(adds)) {
        if (back.get(name)?.fields[k] !== v) {
          throw new Error(`Migration stopped: read-back of ${name} field "${k}" did not match. The old store was left in place.`)
        }
      }
    }
  }

  // 3. Retire the old store.
  if (migratedRowIds.length) {
    await table().credential.deleteMany({ where: { id: { in: migratedRowIds } } })
    result.rowsDeleted = migratedRowIds.length
  }

  if (envText !== null) {
    const keys = new Set([...RETIRED_ENV_KEYS, ...SECRET_ENV_KEYS])
    // Only blank a seeded secret the vault now really holds.
    for (const def of CREDENTIAL_DEFS) {
      if (!def.envKey || !keys.has(def.envKey) || RETIRED_ENV_KEYS.includes(def.envKey)) continue
      const v = cachedSecret(itemName(def.category, def.provider))?.fields[def.key]
      if (v === undefined || v === '') keys.delete(def.envKey)
    }
    // No plaintext backup: every value blanked here was written to the vault and read back above (or
    // was already there), so a copy of the old file would only be a second, unprotected store of it.
    // .env is read again here, under the lock every writer shares: the copy read at the start is minutes old
    // by now, and writing it back would undo what others wrote meanwhile (the setup key's removal).
    updateEnvFile(envPath, current => {
      const { text, blanked } = blankEnv(current, keys)
      result.envBlanked = blanked
      return blanked.length ? text : null
    })
  }

  for (const k of RETIRED_ENV_KEYS) delete process.env[k]
  hydrateEnvFromVault()

  if (result.migrated || result.rowsDeleted || result.envBlanked.length) {
    appLog.info(
      `[credentials] Vault migration: ${result.migrated} value(s) moved, ${result.rowsDeleted} row(s) deleted, ` +
      `${result.envBlanked.length} .env key(s) blanked` + '',
    )
  }
  return result
}
