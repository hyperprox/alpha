// =============================================================================
//  HyperProx — LLDAP: what the plug-in reads, and what its buttons do
//
//  Reads (GraphQL, with a short-lived login token made from the admin login kept in the vault): people with their
//  groups, groups with their member counts. Writes: add a person, delete a person, add or remove someone from a group,
//  make a group, fix a missing email, email a password-reset link, and make the three groups HyperProx sign-in maps
//  to roles. Each is audited BEFORE it runs, so when the audit cannot be written nothing is done.
//
//  LLDAP has no "disabled" state and its API cannot set a password (that is a cryptographic exchange done by LLDAP's
//  own tools), so a new person gets a reset link by email when LLDAP can send one and otherwise is told, in words, how
//  to give them a password. Nothing here ever holds, logs or audits a password.
// =============================================================================

import { SsoPluginRefusal, UpstreamError, asObject, displayName, email as vEmail, groupName, oneOf, sortProblems, text, username, type Problem, type SsoPluginService } from '../sso-plugins/common'

export interface LldapIo {
  gql<T = any>(query: string, variables?: Record<string, unknown>): Promise<T>
  /** Ask LLDAP to email a reset link. Resolves true when LLDAP accepted it. */
  resetLink(userId: string): Promise<boolean>
}

export interface LldapUser { id: string; email: string; displayName: string; created: string | null; groups: string[] }
export interface LldapGroup { id: number; name: string; members: number; builtIn: boolean }
export interface LldapOverview {
  users: LldapUser[]
  groups: LldapGroup[]
  adminUser: string
  signIn: { connected: boolean }
  problems: Problem[]
}

export const BUILT_IN = ['lldap_admin', 'lldap_password_manager', 'lldap_strict_readonly']
export const SSO_GROUPS = ['hyperprox-admins', 'hyperprox-operators', 'hyperprox-viewers'] as const
const WEAK = new Set(['password', 'admin', 'changeme', 'lldap', 'lldap_password', '12345678', 'password1', 'letmein'])

export const ACTIONS = ['add-user', 'delete-user', 'add-to-group', 'remove-from-group', 'create-group', 'set-email', 'reset-password', 'create-sso-groups'] as const
export type LldapAction = typeof ACTIONS[number]

export interface LldapDeps {
  io(): Promise<LldapIo | null>
  /** The admin login's name, and whether its saved password is one of the well-known defaults (never the password itself). */
  admin(): Promise<{ user: string; weakPassword: boolean }>
  /** Whether HyperProx's directory sign-in already points at this LLDAP. */
  signInConnected(): Promise<boolean>
  audit(action: string, details: Record<string, unknown>): Promise<void>
}

export const isWeakPassword = (p: string) => WEAK.has(p.trim().toLowerCase())

export function problemsOf(o: Pick<LldapOverview, 'users' | 'groups' | 'adminUser' | 'signIn'>, weakAdmin: boolean): Problem[] {
  const out: Problem[] = []
  if (weakAdmin) out.push({ id: 'admin-default', severity: 'bad', title: 'The admin password is a well-known default', detail: `Anyone who tries "${o.adminUser}" with a common password gets in. Send a reset link, then set a strong password.`,
    fix: { action: 'reset-password', target: o.adminUser, label: 'Email a reset link', confirm: `Email a password-reset link to ${o.adminUser}? LLDAP only sends it when it has email set up; nothing else changes.` } })
  const custom = o.groups.filter(g => !g.builtIn)
  if (!custom.length) out.push({ id: 'no-groups', severity: 'warn', title: 'There are no groups of your own', detail: 'Groups decide who is an administrator, an operator or a viewer in HyperProx. Without them every person needs a rule of their own.',
    fix: { action: 'create-sso-groups', label: 'Make the three HyperProx groups', confirm: 'Make the groups hyperprox-admins, hyperprox-operators and hyperprox-viewers in LLDAP? Nothing else changes and nobody is added to them.' } })
  for (const u of o.users.filter(u => !u.email).slice(0, 5)) out.push({ id: `no-email:${u.id}`, severity: 'warn', title: `${u.id} has no email address`, detail: 'Without an email there is no password reset and most apps refuse the sign-in.',
    fix: { action: 'set-email', input: 'email', target: u.id, label: 'Add an email', confirm: `Set the email address of ${u.id}? Only the email changes.` } })
  if (!o.signIn.connected) out.push({ id: 'signin-off', severity: 'warn', title: 'HyperProx sign-in is not connected to this directory', detail: 'People cannot sign in to HyperProx with their LLDAP account yet. Connecting is the owner\'s act and asks for the master password.',
    fix: { action: 'connect-signin', client: 'connect-signin', label: 'Connect as sign-in', confirm: 'Use this LLDAP as a HyperProx sign-in?' } })
  return sortProblems(out)
}

export class LldapService implements SsoPluginService {
  constructor(private d: LldapDeps) {}

  private async need(): Promise<LldapIo> {
    const io = await this.d.io()
    if (!io) throw new SsoPluginRefusal('not_connected', 'LLDAP is not connected yet. Add its address and an administrator login in the plug-in\'s settings.', 409)
    return io
  }

  async overview(): Promise<LldapOverview> {
    const io = await this.need()
    const data = await io.gql<any>('{ users { id email displayName creationDate groups { id displayName } } groups { id displayName users { id } } }')
    const users: LldapUser[] = (Array.isArray(data?.users) ? data.users : []).map((u: any) => ({
      id: String(u?.id ?? '').slice(0, 64), email: String(u?.email ?? '').slice(0, 200), displayName: String(u?.displayName ?? '').slice(0, 100),
      created: typeof u?.creationDate === 'string' ? u.creationDate.slice(0, 10) : null,
      groups: (Array.isArray(u?.groups) ? u.groups : []).map((g: any) => String(g?.displayName ?? '')).filter(Boolean),
    }))
    const groups: LldapGroup[] = (Array.isArray(data?.groups) ? data.groups : []).map((g: any) => ({
      id: Number(g?.id), name: String(g?.displayName ?? '').slice(0, 64), members: Array.isArray(g?.users) ? g.users.length : 0, builtIn: BUILT_IN.includes(String(g?.displayName ?? '')),
    }))
    const [admin, connected] = await Promise.all([this.d.admin(), this.d.signInConnected().catch(() => false)])
    const base = { users, groups, adminUser: admin.user, signIn: { connected } }
    return { ...base, problems: problemsOf(base, admin.weakPassword) }
  }

  private async groupId(io: LldapIo, name: string): Promise<number> {
    const data = await io.gql<any>('{ groups { id displayName } }')
    const g = (Array.isArray(data?.groups) ? data.groups : []).find((x: any) => String(x?.displayName).toLowerCase() === name.toLowerCase())
    if (!g) throw new SsoPluginRefusal('no_group', `There is no group called ${name}.`, 409)
    return Number(g.id)
  }

  private async ensureGroups(io: LldapIo, names: readonly string[]): Promise<string[]> {
    const data = await io.gql<any>('{ groups { id displayName } }')
    const have = new Set((Array.isArray(data?.groups) ? data.groups : []).map((x: any) => String(x?.displayName).toLowerCase()))
    const made: string[] = []
    for (const n of names) if (!have.has(n.toLowerCase())) { await io.gql('mutation($n: String!) { createGroup(name: $n) { id } }', { n }); made.push(n) }
    const back = await io.gql<any>('{ groups { displayName } }')
    const now = new Set((Array.isArray(back?.groups) ? back.groups : []).map((x: any) => String(x?.displayName).toLowerCase()))
    for (const n of names) if (!now.has(n.toLowerCase())) throw new SsoPluginRefusal('not_applied', `LLDAP did not keep the group ${n}.`, 502)
    return made
  }

  /** Make sure the groups exist (used by "Connect as sign-in" too). Returns the ones it made. */
  async makeGroups(names: readonly string[]): Promise<string[]> { return this.ensureGroups(await this.need(), names) }

  async run(raw: unknown, actor: string): Promise<{ message: string; overview: LldapOverview; resetSent?: boolean }> {
    const b = asObject(raw)
    const action = oneOf(ACTIONS, b.action)
    const io = await this.need()
    const admin = await this.d.admin()
    const userOf = async (v: unknown): Promise<string> => {
      const id = username(v)
      const data = await io.gql<any>('{ users { id } }')
      const hit = (Array.isArray(data?.users) ? data.users : []).find((u: any) => String(u?.id).toLowerCase() === id.toLowerCase())
      if (!hit) throw new SsoPluginRefusal('no_user', `There is no person called ${id}.`, 409)
      return String(hit.id)
    }
    let message = ''
    let resetSent: boolean | undefined
    switch (action) {
      case 'add-user': {
        const id = username(b.userId ?? b.username)
        const mail = vEmail(b.email)
        const name = displayName(b.displayName, id)
        const group = typeof b.group === 'string' && b.group.trim() ? groupName(b.group) : null
        const gid = group ? await this.groupId(io, group) : null
        const have = await io.gql<any>('{ users { id } }')
        if ((Array.isArray(have?.users) ? have.users : []).some((u: any) => String(u?.id).toLowerCase() === id.toLowerCase())) throw new SsoPluginRefusal('exists', `${id} already exists.`, 409)
        await this.d.audit('lldap.add-user', { by: actor, user: id, group })
        await io.gql('mutation($u: CreateUserInput!) { createUser(user: $u) { id } }', { u: { id, email: mail, displayName: name } })
        if (gid !== null) await io.gql('mutation($u: String!, $g: Int!) { addUserToGroup(userId: $u, groupId: $g) { ok } }', { u: id, g: gid })
        const back = await io.gql<any>('{ users { id email groups { displayName } } }')
        const row = (Array.isArray(back?.users) ? back.users : []).find((u: any) => String(u?.id).toLowerCase() === id.toLowerCase())
        if (!row) throw new SsoPluginRefusal('not_applied', 'LLDAP did not keep the new person.', 502)
        if (group && !(row.groups ?? []).some((g: any) => String(g?.displayName).toLowerCase() === group.toLowerCase())) throw new SsoPluginRefusal('not_applied', `${id} was added but is not in ${group}.`, 502)
        resetSent = await io.resetLink(id).catch(() => false)
        message = resetSent ? `${id} was added and LLDAP emailed them a link to choose a password.`
          : `${id} was added, but LLDAP could not email a link (it needs email set up), so they have no password yet. Set one with LLDAP's own set-password tool or its web page, or set up email in LLDAP and use "Email a reset link".`
        break
      }
      case 'delete-user': {
        const id = await userOf(b.userId)
        if (id.toLowerCase() === admin.user.toLowerCase()) throw new SsoPluginRefusal('refused', 'That is the login HyperProx itself uses for this plug-in. Change the login in the plug-in\'s settings first.', 409)
        await this.d.audit('lldap.delete-user', { by: actor, user: id })
        await io.gql('mutation($u: String!) { deleteUser(userId: $u) { ok } }', { u: id })
        const back = await io.gql<any>('{ users { id } }')
        if ((Array.isArray(back?.users) ? back.users : []).some((u: any) => String(u?.id).toLowerCase() === id.toLowerCase())) throw new SsoPluginRefusal('not_applied', `${id} is still there.`, 502)
        message = `${id} was deleted from LLDAP.`
        break
      }
      case 'add-to-group':
      case 'remove-from-group': {
        const id = await userOf(b.userId)
        const g = groupName(b.group)
        const gid = await this.groupId(io, g)
        await this.d.audit(`lldap.${action}`, { by: actor, user: id, group: g })
        await io.gql(action === 'add-to-group' ? 'mutation($u: String!, $g: Int!) { addUserToGroup(userId: $u, groupId: $g) { ok } }' : 'mutation($u: String!, $g: Int!) { removeUserFromGroup(userId: $u, groupId: $g) { ok } }', { u: id, g: gid })
        const back = await io.gql<any>('query($u: String!) { user(userId: $u) { groups { displayName } } }', { u: id })
        const inIt = (back?.user?.groups ?? []).some((x: any) => String(x?.displayName).toLowerCase() === g.toLowerCase())
        if (inIt !== (action === 'add-to-group')) throw new SsoPluginRefusal('not_applied', 'LLDAP did not keep the change.', 502)
        message = action === 'add-to-group' ? `${id} is now in ${g}.` : `${id} is no longer in ${g}.`
        break
      }
      case 'create-group': {
        const g = groupName(b.name)
        await this.d.audit('lldap.create-group', { by: actor, group: g })
        const made = await this.ensureGroups(io, [g])
        message = made.length ? `The group ${g} was made.` : `The group ${g} already exists.`
        break
      }
      case 'create-sso-groups': {
        await this.d.audit('lldap.create-sso-groups', { by: actor })
        const made = await this.ensureGroups(io, SSO_GROUPS)
        message = made.length ? `Made ${made.join(', ')}.` : 'The three HyperProx groups already exist.'
        break
      }
      case 'set-email': {
        const id = await userOf(b.userId)
        const mail = vEmail(b.email)
        await this.d.audit('lldap.set-email', { by: actor, user: id })
        await io.gql('mutation($u: UpdateUserInput!) { updateUser(user: $u) { ok } }', { u: { id, email: mail } })
        const back = await io.gql<any>('query($u: String!) { user(userId: $u) { email } }', { u: id })
        if (String(back?.user?.email ?? '').toLowerCase() !== mail.toLowerCase()) throw new SsoPluginRefusal('not_applied', 'LLDAP did not keep the email.', 502)
        message = `${id} now has an email address.`
        break
      }
      case 'reset-password': {
        const id = await userOf(b.userId ?? b.target)
        await this.d.audit('lldap.reset-password', { by: actor, user: id })
        resetSent = await io.resetLink(id).catch(() => false)
        if (!resetSent) throw new SsoPluginRefusal('no_mail', 'LLDAP could not send the email. It needs email (SMTP) set up before it can send reset links.', 409)
        message = `LLDAP emailed ${id} a link to choose a new password.`
        break
      }
    }
    return { message, overview: await this.overview(), ...(resetSent === undefined ? {} : { resetSent }) }
  }
}

export { UpstreamError, text }
