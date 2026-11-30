// =============================================================================
//  HyperProx — Authelia: the files, read and edited as text
//
//  Pure functions (tested on their own). Authelia has no admin API, so the plug-in reads its users file, its log and its
//  configuration file through the guest. Nothing here returns a password hash or a secret: the users are reduced to
//  name, email, groups and whether they are disabled, the configuration to a few yes/no facts. Edits are made to the
//  file's text line by line, so comments and layout survive, and every edit is checked by parsing the result again and
//  finding the intended change in it before anything is written.
// =============================================================================

// js-yaml ships no types here; only load() is used.
// @ts-ignore
import yaml from 'js-yaml'

export interface AutheliaUser { username: string; displayName: string; email: string; groups: string[]; disabled: boolean }

const parse = (t: string): any => { try { return yaml.load(t) } catch { return null } }

export function parseUsers(text: string): AutheliaUser[] | null {
  const doc = parse(text)
  const u = doc?.users
  if (!u || typeof u !== 'object' || Array.isArray(u)) return doc && typeof doc === 'object' && !('users' in doc) ? [] : null
  return Object.entries(u).map(([name, v]: [string, any]) => ({
    username: String(name).slice(0, 80), displayName: String(v?.displayname ?? v?.display_name ?? '').slice(0, 100), email: String(v?.email ?? '').slice(0, 200),
    groups: (Array.isArray(v?.groups) ? v.groups : []).map((g: unknown) => String(g)).filter(Boolean).slice(0, 50), disabled: v?.disabled === true,
  }))
}

/** The hash types in use, by name only ("argon2id", "pbkdf2", "other"): never a hash. */
export function hashKinds(text: string): Record<string, number> {
  const u = parse(text)?.users
  const out: Record<string, number> = {}
  if (!u || typeof u !== 'object') return out
  for (const v of Object.values(u) as any[]) {
    const p = String(v?.password ?? '')
    const k = /^\$argon2/.test(p) ? 'argon2' : /^\$pbkdf2/.test(p) ? 'pbkdf2' : /^\$(scrypt|bcrypt|2[aby]\$)/.test(p) ? 'bcrypt-scrypt' : /^\$(5|6)\$/.test(p) ? 'sha-crypt' : 'other'
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}

const indentOf = (l: string) => l.length - l.trimStart().length
const blank = (l: string) => !l.trim() || l.trim().startsWith('#')

/** The lines of one user's entry under `users:`: [first, end) where `first` is the line `name:`. */
function userBlock(lines: string[], name: string): { first: number; end: number; indent: number } | null {
  const usersAt = lines.findIndex(l => /^users\s*:/.test(l))
  if (usersAt < 0) return null
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^(\\s+)(?:${esc}|"${esc}"|'${esc}')\\s*:\\s*(#.*)?$`)
  for (let i = usersAt + 1; i < lines.length; i++) {
    if (!blank(lines[i]) && indentOf(lines[i]) === 0) return null
    const m = re.exec(lines[i])
    if (!m) continue
    const indent = m[1].length
    let end = i + 1
    while (end < lines.length && (blank(lines[end]) || indentOf(lines[end]) > indent)) end++
    while (end > i + 1 && blank(lines[end - 1])) end--
    return { first: i, end, indent }
  }
  return null
}

const join = (lines: string[]) => lines.join('\n')

/** Set or clear `disabled:` for one user. Null when the user is not in the file or the edit did not parse back as intended. */
export function setDisabled(text: string, name: string, disabled: boolean): string | null {
  const lines = text.split('\n')
  const b = userBlock(lines, name)
  if (!b) return null
  const child = b.first + 1 < b.end ? indentOf(lines[b.first + 1]) : b.indent + 2
  const at = lines.slice(b.first + 1, b.end).findIndex(l => new RegExp(`^\\s{${child}}disabled\\s*:`).test(l))
  if (at >= 0) lines[b.first + 1 + at] = `${' '.repeat(child)}disabled: ${disabled}`
  else lines.splice(b.first + 1, 0, `${' '.repeat(child)}disabled: ${disabled}`)
  const out = join(lines)
  const back = parseUsers(out)?.find(u => u.username === name)
  return back && back.disabled === disabled ? out : null
}

/** Add a group to one user. Null when the user is missing, already in it, or the edit did not parse back as intended. */
export function addToGroup(text: string, name: string, group: string): string | null {
  const lines = text.split('\n')
  const b = userBlock(lines, name)
  if (!b) return null
  const quoted = `'${group.replace(/'/g, "''")}'`
  const child = b.first + 1 < b.end ? indentOf(lines[b.first + 1]) : b.indent + 2
  const gi = lines.slice(b.first + 1, b.end).findIndex(l => new RegExp(`^\\s{${child}}groups\\s*:`).test(l))
  if (gi < 0) lines.splice(b.end, 0, `${' '.repeat(child)}groups:`, `${' '.repeat(child + 2)}- ${quoted}`)
  else {
    const at = b.first + 1 + gi
    const flow = /^(\s*groups\s*:\s*)\[(.*)\]\s*$/.exec(lines[at])
    if (flow) lines[at] = `${flow[1]}[${[flow[2].trim(), quoted].filter(Boolean).join(', ')}]`
    else if (/^\s*groups\s*:\s*$/.test(lines[at])) {
      let last = at
      let itemIndent = child + 2
      for (let i = at + 1; i < b.end; i++) { if (/^\s*-\s/.test(lines[i]) || /^\s*-$/.test(lines[i])) { last = i; itemIndent = indentOf(lines[i]) } else if (!blank(lines[i])) break }
      lines.splice(last + 1, 0, `${' '.repeat(itemIndent)}- ${quoted}`)
    } else return null
  }
  const out = join(lines)
  const back = parseUsers(out)?.find(u => u.username === name)
  return back && back.groups.includes(group) ? out : null
}

// ── the log ──

export interface AuthEvents { successes: number; failures: Array<{ username: string; count: number; lastAt: string | null }>; recent: Array<{ at: string | null; username: string; ok: boolean }> }

/** Sign-in lines of the last 24 hours: who, whether it worked, when. No address, no secret, no other text of the line. */
export function parseAuthLog(text: string, now: number): AuthEvents {
  const fails = new Map<string, { username: string; count: number; lastAt: number | null }>()
  const recent: AuthEvents['recent'] = []
  let successes = 0
  for (const line of text.split('\n').slice(-5000)) {
    const m = /(Successful|Unsuccessful)\s+(?:1FA|2FA)?\s*authentication[^']*'([^']{1,80})'/i.exec(line)
    if (!m) continue
    const tm = /time="?(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))"?/.exec(line)
    const t = tm ? Date.parse(tm[1]) : NaN
    if (Number.isFinite(t) && now - t > 24 * 3600_000) continue
    const ok = /^Successful$/i.test(m[1])
    const user = m[2]
    if (ok) successes++
    else { const f = fails.get(user) ?? { username: user, count: 0, lastAt: null }; f.count++; if (Number.isFinite(t) && (f.lastAt === null || t > f.lastAt)) f.lastAt = t; fails.set(user, f) }
    recent.push({ at: Number.isFinite(t) ? new Date(t).toISOString() : null, username: user, ok })
  }
  return {
    successes,
    failures: [...fails.values()].sort((a, b) => b.count - a.count).slice(0, 20).map(f => ({ username: f.username, count: f.count, lastAt: f.lastAt === null ? null : new Date(f.lastAt).toISOString() })),
    recent: recent.slice(-30).reverse(),
  }
}

// ── the configuration ──

export interface ConfigFacts {
  parsed: boolean
  defaultPolicy: string | null
  storage: string | null
  oidc: boolean
  oidcClients: number
  hyperproxClient: boolean
  /** Keys whose value is written in the file itself rather than read from a file or the environment. */
  inlineSecrets: string[]
}

const isLiteral = (v: unknown) => typeof v === 'string' && v.trim() !== '' && !/^\$\{|^\{\{/.test(v.trim())

export function analyseConfig(text: string): ConfigFacts {
  const c = parse(text)
  if (!c || typeof c !== 'object') return { parsed: false, defaultPolicy: null, storage: null, oidc: false, oidcClients: 0, hyperproxClient: false, inlineSecrets: [] }
  const inline: string[] = []
  const check = (label: string, v: unknown) => { if (isLiteral(v) && !/^(file|env):/.test(String(v))) inline.push(label) }
  check('jwt_secret', c.jwt_secret ?? c.identity_validation?.reset_password?.jwt_secret)
  check('session.secret', c.session?.secret)
  check('storage.encryption_key', c.storage?.encryption_key)
  check('identity_providers.oidc.hmac_secret', c.identity_providers?.oidc?.hmac_secret)
  const clients = Array.isArray(c.identity_providers?.oidc?.clients) ? c.identity_providers.oidc.clients : []
  const st = c.storage && typeof c.storage === 'object' ? Object.keys(c.storage).find(k => ['local', 'mysql', 'postgres'].includes(k)) ?? null : null
  return {
    parsed: true, defaultPolicy: typeof c.access_control?.default_policy === 'string' ? c.access_control.default_policy : null, storage: st,
    oidc: !!c.identity_providers?.oidc, oidcClients: clients.length, hyperproxClient: clients.some((x: any) => x?.client_id === 'hyperprox'), inlineSecrets: inline,
  }
}

// ── the HyperProx OIDC client ──

export const CLIENT_ID = 'hyperprox'

const clientsBlock = (lines: string[]): { at: number; indent: number } | null => {
  let inIdp = false, inOidc = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^identity_providers\s*:/.test(l)) { inIdp = true; continue }
    if (inIdp && !blank(l) && indentOf(l) === 0) { inIdp = false; inOidc = false }
    if (inIdp && /^\s+oidc\s*:/.test(l)) { inOidc = true; continue }
    if (inIdp && inOidc && /^\s+clients\s*:/.test(l)) return { at: i, indent: indentOf(l) }
  }
  return null
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`

export function clientYaml(pad: number, digest: string, redirectUri: string): string[] {
  const p = ' '.repeat(pad), c = ' '.repeat(pad + 2)
  return [
    `${p}- client_id: ${q(CLIENT_ID)}`, `${c}client_name: 'HyperProx'`, `${c}client_secret: ${q(digest)}`, `${c}public: false`, `${c}authorization_policy: 'one_factor'`,
    `${c}redirect_uris:`, `${c}  - ${q(redirectUri)}`, `${c}scopes:`, `${c}  - 'openid'`, `${c}  - 'profile'`, `${c}  - 'email'`, `${c}  - 'groups'`,
    `${c}token_endpoint_auth_method: 'client_secret_basic'`,
  ]
}

export type ClientEdit = { text: string; changed: boolean } | { problem: string }

/**
 * Make sure the HyperProx client is in the file with `redirectUri`. A new client takes `digest`. An existing one keeps its
 * secret unless `digest` is given (rotate). Anything it cannot do safely is answered as a `problem` in words.
 */
export function ensureClient(text: string, redirectUri: string, digest: string | null): ClientEdit {
  const facts = analyseConfig(text)
  if (!facts.parsed) return { problem: 'Authelia\'s configuration file does not parse, so HyperProx will not edit it.' }
  if (!facts.oidc) return { problem: 'Authelia\'s configuration has no identity_providers: oidc: section yet. It needs a signing key and a secret there first (Authelia\'s own docs show how); HyperProx will not invent one.' }
  const lines = text.split('\n')
  const cb = clientsBlock(lines)
  if (!cb) return { problem: 'HyperProx could not find the clients: list under identity_providers: oidc: in the configuration file.' }
  const existsAt = lines.findIndex((l, i) => i > cb.at && /^\s*-\s*client_id\s*:\s*['"]?hyperprox['"]?\s*(#.*)?$/.test(l))
  if (existsAt < 0) {
    if (!digest) return { problem: 'No secret was prepared for the new client.' }
    const inline = /^\s*clients\s*:\s*\[\s*\]\s*(#.*)?$/.test(lines[cb.at])
    let pad = cb.indent + 2
    if (!inline) for (let i = cb.at + 1; i < lines.length; i++) { if (/^\s*-\s/.test(lines[i])) { pad = indentOf(lines[i]); break } if (!blank(lines[i]) && indentOf(lines[i]) <= cb.indent) break }
    if (inline) lines[cb.at] = `${' '.repeat(cb.indent)}clients:`
    lines.splice(cb.at + 1, 0, ...clientYaml(pad, digest, redirectUri))
    const out = join(lines)
    return check(out, redirectUri) ? { text: out, changed: true } : { problem: 'The edit did not read back as intended, so nothing was changed.' }
  }
  // An existing client: find its extent and touch only the return address and, when asked, the secret.
  const pad = indentOf(lines[existsAt])
  let end = existsAt + 1
  while (end < lines.length && (blank(lines[end]) || indentOf(lines[end]) > pad || (indentOf(lines[end]) === pad && !/^\s*-\s/.test(lines[end])))) end++
  while (end > existsAt + 1 && blank(lines[end - 1])) end--
  const sub = (re: RegExp) => lines.slice(existsAt, end).findIndex(l => re.test(l))
  let changed = false
  const have = lines.slice(existsAt, end).some(l => l.includes(redirectUri))
  if (!have) {
    const ri = sub(/^\s*redirect_uris\s*:\s*$/)
    if (ri < 0) return { problem: 'The existing HyperProx client in Authelia\'s configuration has its return addresses written in a way HyperProx will not edit. Add the address by hand.' }
    let itemPad = pad + 4
    for (let i = existsAt + ri + 1; i < end; i++) if (/^\s*-\s/.test(lines[i])) { itemPad = indentOf(lines[i]); break }
    lines.splice(existsAt + ri + 1, 0, `${' '.repeat(itemPad)}- ${q(redirectUri)}`)
    end++
    changed = true
  }
  if (digest) {
    const si = lines.slice(existsAt, end).findIndex(l => /^\s*client_secret\s*:/.test(l))
    if (si < 0) return { problem: 'The existing HyperProx client has no client_secret line HyperProx can replace.' }
    lines[existsAt + si] = lines[existsAt + si].replace(/client_secret\s*:.*/, `client_secret: ${q(digest)}`)
    changed = true
  }
  const out = join(lines)
  return check(out, redirectUri) ? { text: out, changed } : { problem: 'The edit did not read back as intended, so nothing was changed.' }
}

function check(text: string, redirectUri: string): boolean {
  const c = parse(text)
  const cl = (c?.identity_providers?.oidc?.clients ?? []).find((x: any) => x?.client_id === CLIENT_ID)
  return !!cl && Array.isArray(cl.redirect_uris) && cl.redirect_uris.includes(redirectUri) && typeof cl.client_secret === 'string' && cl.client_secret.length > 10
}
