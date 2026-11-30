// =============================================================================
//  HyperProx — Authentik: what the plug-in reads, and what its buttons do
//
//  Reads (REST API v3 with an API token kept in the vault): people (active or not, last sign-in, groups), groups,
//  applications with their providers, the last day's sign-ins and failures, and the outposts' health. Writes: add a
//  person, deactivate or reactivate, add to a group, make a group, make a recovery link, and the three HyperProx
//  groups. Each is audited BEFORE it runs, so when the audit cannot be written nothing is done, and read back after.
//  A recovery link is handed to the page once; it is not logged and not audited. No password is set from here.
// =============================================================================

import { SsoPluginRefusal, asObject, displayName, email as vEmail, groupName, oneOf, sortProblems, username, type Problem, type SsoPluginService } from '../sso-plugins/common'

export interface AkIo {
  get(path: string): Promise<any>
  post(path: string, body?: Record<string, unknown>): Promise<any>
  patch(path: string, body: Record<string, unknown>): Promise<any>
}

export interface AkUser { id: number; username: string; name: string; email: string; active: boolean; lastLogin: string | null; groups: string[] }
export interface AkGroup { id: string; name: string; members: number }
export interface AkApp { name: string; slug: string; provider: string | null }
export interface AkOutpost { name: string; healthy: boolean | null; lastSeen: string | null; version: string | null; outdated: boolean }
export interface AkFailure { username: string; count: number; lastAt: string | null }
export interface AkOverview {
  version: string | null
  users: AkUser[]
  groups: AkGroup[]
  apps: AkApp[]
  logins24h: number
  failures24h: AkFailure[]
  outposts: AkOutpost[]
  signIn: { connected: boolean }
  problems: Problem[]
}

export const ACTIONS = ['add-user', 'set-active', 'add-to-group', 'create-group', 'create-sso-groups', 'recovery-link'] as const
export type AkAction = typeof ACTIONS[number]
export const SSO_GROUPS = ['hyperprox-admins', 'hyperprox-operators', 'hyperprox-viewers'] as const
export const APP_SLUG = 'hyperprox'
const DAY = 24 * 3600_000

const list = (r: any): any[] => (Array.isArray(r?.results) ? r.results : Array.isArray(r) ? r : [])
const iso = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null)

export function usersOf(r: any): AkUser[] {
  return list(r).filter(u => !/service_account/.test(String(u?.type ?? ''))).map(u => ({
    id: Number(u?.pk), username: String(u?.username ?? '').slice(0, 150), name: String(u?.name ?? '').slice(0, 150), email: String(u?.email ?? '').slice(0, 200),
    active: u?.is_active !== false, lastLogin: iso(u?.last_login),
    groups: (Array.isArray(u?.groups_obj) ? u.groups_obj : []).map((g: any) => String(g?.name ?? '')).filter(Boolean),
  }))
}

export function failuresOf(events: any[], now: number): AkFailure[] {
  const by = new Map<string, AkFailure>()
  for (const e of events) {
    const t = Date.parse(String(e?.created ?? ''))
    if (!Number.isFinite(t) || now - t > DAY) continue
    const who = String(e?.context?.username ?? e?.user?.username ?? 'unknown').slice(0, 150)
    const cur = by.get(who) ?? { username: who, count: 0, lastAt: null }
    cur.count++
    if (!cur.lastAt || t > Date.parse(cur.lastAt)) cur.lastAt = new Date(t).toISOString()
    by.set(who, cur)
  }
  return [...by.values()].sort((a, b) => b.count - a.count).slice(0, 20)
}

export function outpostOf(o: any, health: any[], now: number): AkOutpost {
  const h = health.filter(Boolean)
  const seen = h.map(x => Date.parse(String(x?.last_seen ?? ''))).filter(Number.isFinite).sort((a, b) => b - a)[0]
  const topSeen = Date.parse(String(o?.last_seen ?? ''))
  const last = Number.isFinite(seen) ? seen : Number.isFinite(topSeen) ? topSeen : null
  const outdated = h.some(x => x?.version_outdated === true) || o?.version_outdated === true
  const healthy = h.length ? (last !== null && now - last < 10 * 60_000) : typeof o?.healthy === 'boolean' ? o.healthy : null
  const ver = h.find(x => typeof x?.version === 'string')?.version ?? o?.version
  return { name: String(o?.name ?? o?.outpost?.name ?? 'outpost').slice(0, 80), healthy, lastSeen: last === null ? null : new Date(last).toISOString(), version: typeof ver === 'string' ? ver.slice(0, 30) : null, outdated }
}

export function problemsOf(o: Pick<AkOverview, 'users' | 'groups' | 'apps' | 'failures24h' | 'outposts' | 'signIn'>): Problem[] {
  const out: Problem[] = []
  for (const f of o.failures24h.filter(f => f.count >= 10).slice(0, 3)) {
    const u = o.users.find(x => x.username === f.username)
    out.push({ id: `failures:${f.username}`, severity: 'bad', title: `${f.count} failed sign-ins for ${f.username} in a day`, detail: 'That looks like someone guessing a password, or a device with an old one. Deactivating the account stops it until you are sure.',
      fix: u && u.active ? { action: 'set-active', target: String(u.id), label: `Deactivate ${f.username}`, confirm: `Deactivate ${f.username}? They cannot sign in to anything until you turn the account on again. Nothing is deleted.` } : null })
  }
  for (const p of o.outposts.filter(p => p.healthy === false)) out.push({ id: `outpost:${p.name}`, severity: 'bad', title: `The outpost ${p.name} is not reporting`, detail: 'Apps behind this outpost cannot be signed in to. Check that its container is running; HyperProx cannot restart it from here.', fix: null })
  for (const p of o.outposts.filter(p => p.outdated && p.healthy !== false)) out.push({ id: `outpost-old:${p.name}`, severity: 'warn', title: `The outpost ${p.name} runs a different version than Authentik`, detail: 'Update its container to the same version as the Authentik server.', fix: null })
  for (const a of o.apps.filter(a => !a.provider).slice(0, 3)) out.push({ id: `app-noprov:${a.slug}`, severity: 'warn', title: `${a.name} has no provider`, detail: 'An application with no provider cannot sign anyone in. Attach a provider in Authentik.', fix: null })
  const have = new Set(o.groups.map(g => g.name.toLowerCase()))
  if (SSO_GROUPS.some(g => !have.has(g))) out.push({ id: 'sso-groups', severity: 'warn', title: 'The HyperProx groups are missing', detail: 'hyperprox-admins, hyperprox-operators and hyperprox-viewers decide a person\'s HyperProx role once sign-in is connected.',
    fix: { action: 'create-sso-groups', label: 'Make the three groups', confirm: 'Make the groups hyperprox-admins, hyperprox-operators and hyperprox-viewers in Authentik? Nobody is added to them.' } })
  if (!o.signIn.connected) out.push({ id: 'signin-off', severity: 'warn', title: 'HyperProx sign-in is not connected to Authentik', detail: 'People cannot sign in to HyperProx with their Authentik account yet. Connecting is the owner\'s act and asks for the master password.',
    fix: { action: 'connect-signin', client: 'connect-signin', label: 'Connect as sign-in', confirm: 'Use Authentik as a HyperProx sign-in?' } })
  return sortProblems(out)
}

export interface AkDeps {
  io(): Promise<AkIo | null>
  signInConnected(): Promise<boolean>
  audit(action: string, details: Record<string, unknown>): Promise<void>
  now?: () => number
}

const q = (s: string) => encodeURIComponent(s)

export class AuthentikService implements SsoPluginService {
  constructor(private d: AkDeps) {}
  private now() { return this.d.now ? this.d.now() : Date.now() }

  private async need(): Promise<AkIo> {
    const io = await this.d.io()
    if (!io) throw new SsoPluginRefusal('not_connected', 'Authentik is not connected yet. Add its address and an API token in the plug-in\'s settings.', 409)
    return io
  }

  async overview(): Promise<AkOverview> {
    const io = await this.need()
    const now = this.now()
    const [ver, users, groups, apps, logins, fails, outposts] = await Promise.all([
      io.get('/api/v3/admin/version/').catch(() => null),
      io.get('/api/v3/core/users/?page_size=200&ordering=username'),
      io.get('/api/v3/core/groups/?page_size=200&ordering=name'),
      io.get('/api/v3/core/applications/?page_size=100').catch(() => null),
      io.get('/api/v3/events/events/?action=login&page_size=200&ordering=-created').catch(() => null),
      io.get('/api/v3/events/events/?action=login_failed&page_size=200&ordering=-created').catch(() => null),
      io.get('/api/v3/outposts/instances/?page_size=50').catch(() => null),
    ])
    const outpostRows = await Promise.all(list(outposts).slice(0, 20).map(async o => {
      const id = o?.pk ?? o?.uuid
      const h = id ? await io.get(`/api/v3/outposts/instances/${q(String(id))}/health/`).catch(() => []) : []
      return outpostOf(o, Array.isArray(h) ? h : [], now)
    }))
    const userRows = usersOf(users)
    const groupRows: AkGroup[] = list(groups).map(g => ({ id: String(g?.pk ?? ''), name: String(g?.name ?? '').slice(0, 100), members: Array.isArray(g?.users) ? g.users.length : Number(g?.users_obj?.length ?? 0) }))
    const appRows: AkApp[] = list(apps).map(a => ({ name: String(a?.name ?? '').slice(0, 100), slug: String(a?.slug ?? '').slice(0, 100), provider: a?.provider_obj?.name ? String(a.provider_obj.name).slice(0, 100) : a?.provider ? String(a.provider) : null }))
    const base = {
      users: userRows, groups: groupRows, apps: appRows,
      logins24h: list(logins).filter(e => now - Date.parse(String(e?.created ?? '')) <= DAY).length,
      failures24h: failuresOf(list(fails), now), outposts: outpostRows,
      signIn: { connected: await this.d.signInConnected().catch(() => false) },
    }
    return { version: typeof ver?.version_current === 'string' ? ver.version_current.slice(0, 20) : null, ...base, problems: problemsOf(base) }
  }

  private async groupByName(io: AkIo, name: string): Promise<{ pk: string; name: string } | null> {
    const r = list(await io.get(`/api/v3/core/groups/?name=${q(name)}`))
    const g = r.find((x: any) => String(x?.name).toLowerCase() === name.toLowerCase())
    return g ? { pk: String(g.pk), name: String(g.name) } : null
  }

  /** Make the groups that are missing; returns the ones it made. Read back. */
  async makeGroups(names: readonly string[]): Promise<string[]> { return this.ensureGroups(await this.need(), names) }

  private async ensureGroups(io: AkIo, names: readonly string[]): Promise<string[]> {
    const made: string[] = []
    for (const n of names) if (!(await this.groupByName(io, n))) { await io.post('/api/v3/core/groups/', { name: n }); made.push(n) }
    for (const n of names) if (!(await this.groupByName(io, n))) throw new SsoPluginRefusal('not_applied', `Authentik did not keep the group ${n}.`, 502)
    return made
  }

  private pk(v: unknown): number {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : NaN
    if (!Number.isInteger(n) || n < 1) throw new SsoPluginRefusal('bad_request', 'Choose a person from the list.')
    return n
  }

  private async userRow(io: AkIo, pk: number): Promise<AkUser> {
    const r = await io.get(`/api/v3/core/users/${pk}/`).catch(() => null)
    if (!r || !r.username) throw new SsoPluginRefusal('no_user', 'Authentik has no such person.', 409)
    return usersOf([r])[0]
  }

  async run(raw: unknown, actor: string): Promise<{ message: string; overview: AkOverview; link?: string }> {
    const b = asObject(raw)
    const action = oneOf(ACTIONS, b.action)
    const io = await this.need()
    let message = ''
    let link: string | undefined
    switch (action) {
      case 'add-user': {
        const name = username(b.username)
        const mail = vEmail(b.email)
        const full = displayName(b.displayName, name)
        const group = typeof b.group === 'string' && b.group.trim() ? groupName(b.group) : null
        const g = group ? await this.groupByName(io, group) : null
        if (group && !g) throw new SsoPluginRefusal('no_group', `There is no group called ${group}.`, 409)
        if (list(await io.get(`/api/v3/core/users/?username=${q(name)}`)).some((u: any) => String(u?.username).toLowerCase() === name.toLowerCase())) throw new SsoPluginRefusal('exists', `${name} already exists.`, 409)
        await this.d.audit('authentik.add-user', { by: actor, user: name, group })
        const made = await io.post('/api/v3/core/users/', { username: name, name: full, email: mail, is_active: true, ...(g ? { groups: [g.pk] } : {}) })
        const row = list(await io.get(`/api/v3/core/users/?username=${q(name)}`)).find((u: any) => String(u?.username).toLowerCase() === name.toLowerCase())
        if (!row) throw new SsoPluginRefusal('not_applied', 'Authentik did not keep the new person.', 502)
        if (g && !(Array.isArray(row.groups) ? row.groups : []).map(String).includes(g.pk)) throw new SsoPluginRefusal('not_applied', `${name} was added but is not in ${group}.`, 502)
        void made
        message = `${name} was added with no password. Make a recovery link so they can choose one.`
        break
      }
      case 'set-active': {
        const pk = this.pk(b.userId ?? b.target)
        const active = b.active !== false
        const u = await this.userRow(io, pk)
        if (!active) {
          const me = await io.get('/api/v3/core/users/me/').catch(() => null)
          if (Number(me?.user?.pk) === pk) throw new SsoPluginRefusal('refused', 'That account is the one HyperProx\'s API token belongs to. Deactivating it would cut HyperProx off.', 409)
        }
        await this.d.audit('authentik.set-active', { by: actor, user: u.username, active })
        await io.patch(`/api/v3/core/users/${pk}/`, { is_active: active })
        if ((await this.userRow(io, pk)).active !== active) throw new SsoPluginRefusal('not_applied', 'Authentik did not keep the change.', 502)
        message = active ? `${u.username} can sign in again.` : `${u.username} is deactivated and cannot sign in.`
        break
      }
      case 'add-to-group': {
        const pk = this.pk(b.userId)
        const gname = groupName(b.group)
        const g = await this.groupByName(io, gname)
        if (!g) throw new SsoPluginRefusal('no_group', `There is no group called ${gname}.`, 409)
        const u = await this.userRow(io, pk)
        await this.d.audit('authentik.add-to-group', { by: actor, user: u.username, group: g.name })
        await io.post(`/api/v3/core/groups/${q(g.pk)}/add_user/`, { pk })
        if (!(await this.userRow(io, pk)).groups.some(x => x.toLowerCase() === gname.toLowerCase())) throw new SsoPluginRefusal('not_applied', 'Authentik did not keep the change.', 502)
        message = `${u.username} is now in ${g.name}.`
        break
      }
      case 'create-group': {
        const gname = groupName(b.name)
        await this.d.audit('authentik.create-group', { by: actor, group: gname })
        const made = await this.ensureGroups(io, [gname])
        message = made.length ? `The group ${gname} was made.` : `The group ${gname} already exists.`
        break
      }
      case 'create-sso-groups': {
        await this.d.audit('authentik.create-sso-groups', { by: actor })
        const made = await this.ensureGroups(io, SSO_GROUPS)
        message = made.length ? `Made ${made.join(', ')}.` : 'The three HyperProx groups already exist.'
        break
      }
      case 'recovery-link': {
        const pk = this.pk(b.userId ?? b.target)
        const u = await this.userRow(io, pk)
        await this.d.audit('authentik.recovery-link', { by: actor, user: u.username })
        const r = await io.post(`/api/v3/core/users/${pk}/recovery/`).catch((e: any) => { throw new SsoPluginRefusal('no_recovery', `Authentik could not make a recovery link (${String(e?.message ?? e).slice(0, 100)}). It needs a recovery flow set on the brand.`, 409) })
        if (typeof r?.link !== 'string' || !/^https?:\/\//.test(r.link)) throw new SsoPluginRefusal('no_recovery', 'Authentik did not give a recovery link.', 502)
        link = r.link
        message = `A recovery link for ${u.username} is below. It is shown once: give it to them now.`
        break
      }
    }
    return { message, overview: await this.overview(), ...(link ? { link } : {}) }
  }
}
