// =============================================================================
//  HyperProx — Authelia: what the plug-in reads, and what its buttons do
//
//  Authelia has no admin API, so everything goes through the guest it runs in: the users file, the log, the
//  configuration file and Authelia's own `validate-config` (index.ts builds those commands). Reads reduce the files to
//  names, emails, groups, a disabled flag, sign-in counts and a few yes/no facts about the configuration: never a hash,
//  never a secret. Writes: disable or enable a person, add a person to a group, restart Authelia, and "connect HyperProx
//  as an app" (an OIDC client in the configuration). Each is audited BEFORE it runs, so when the audit cannot be
//  written nothing is done. A file edit is backed up beside the file, checked against the file as it was read (a change in
//  between stops it), validated by Authelia itself and rolled back when it does not pass; every change is read back.
// =============================================================================

import { SsoPluginRefusal, asObject, groupName, oneOf, sortProblems, username, type Problem, type SsoPluginService } from '../sso-plugins/common'
import { addToGroup, analyseConfig, ensureClient, hashKinds, parseAuthLog, parseUsers, setDisabled, type AuthEvents, type AutheliaUser, type ConfigFacts } from './files'

export interface Snapshot {
  users: string; config: string; usersSha: string; configSha: string
  validate: { ok: boolean; message: string }
  logs: string
  healthy: boolean | null
}
export type WriteResult = { ok: true; backup: string } | { ok: false; reason: 'changed' | 'invalid'; message: string }

export interface AutheliaIo {
  snapshot(): Promise<Snapshot>
  /** Replace a file only if it still has `expectedSha`; a backup is made beside it; the configuration is validated and put back when it fails. */
  write(file: 'users' | 'config', expectedSha: string, content: string): Promise<WriteResult>
  restore(file: 'users' | 'config', backup: string): Promise<void>
  /** Restart Authelia; true when it answers afterwards. */
  restart(): Promise<boolean>
  /** A new random secret and its digest, made by Authelia itself. */
  hash(): Promise<{ password: string; digest: string }>
}

export interface AutheliaOverview {
  healthy: boolean | null
  users: AutheliaUser[]
  events: AuthEvents
  config: ConfigFacts & { valid: boolean; validation: string; hashKinds: Record<string, number> }
  signIn: { connected: boolean }
  problems: Problem[]
}

export const ACTIONS = ['set-disabled', 'add-to-group', 'restart'] as const

export function problemsOf(o: Omit<AutheliaOverview, 'problems'>, publicHttps: boolean): Problem[] {
  const out: Problem[] = []
  if (o.healthy === false) out.push({ id: 'down', severity: 'bad', title: 'Authelia is not answering', detail: 'Nobody can sign in to the apps it protects. Restarting it often fixes a stuck process.',
    fix: { action: 'restart', label: 'Restart Authelia', confirm: 'Restart Authelia? Everyone is signed out of the apps it protects for a few seconds; nothing is changed in its files.' } })
  if (!o.config.valid) out.push({ id: 'config-invalid', severity: 'bad', title: 'Authelia says its configuration is not valid', detail: `${o.config.validation || 'Its own check failed.'} A restart would likely fail until the file is fixed.`, fix: null })
  for (const f of o.events.failures.filter(f => f.count >= 10).slice(0, 3)) {
    const u = o.users.find(x => x.username === f.username)
    out.push({ id: `failures:${f.username}`, severity: 'bad', title: `${f.count} failed sign-ins for ${f.username} in a day`, detail: 'That looks like someone guessing a password. Disabling the account stops it until you are sure.',
      fix: u && !u.disabled ? { action: 'set-disabled', target: u.username, label: `Disable ${f.username}`, confirm: `Disable ${f.username}? They cannot sign in to anything Authelia protects until you enable them again. Their entry stays in the file; a backup of the file is made first.` } : null })
  }
  if (o.config.defaultPolicy === 'bypass') out.push({ id: 'policy-bypass', severity: 'bad', title: 'The default access policy is bypass', detail: 'Any site that has no rule of its own is open to everyone. Set default_policy to deny in Authelia\'s configuration.', fix: null })
  else if (o.config.defaultPolicy === 'one_factor') out.push({ id: 'policy-one', severity: 'warn', title: 'The default access policy is one factor', detail: 'A site with no rule of its own needs only a password. Two factor or deny is safer.', fix: null })
  if (!publicHttps) out.push({ id: 'not-https', severity: 'warn', title: 'Authelia is reached over plain http', detail: 'Sign-ins cross the network unencrypted. Put it behind https.', fix: null })
  if (o.config.inlineSecrets.length) out.push({ id: 'inline-secrets', severity: 'warn', title: 'Secrets are written in the configuration file', detail: `${o.config.inlineSecrets.length === 1 ? 'One secret is' : `${o.config.inlineSecrets.length} secrets are`} stored in plain text in the file. Authelia can read them from files or the environment instead.`, fix: null })
  if (!o.signIn.connected) out.push({ id: 'signin-off', severity: 'warn', title: 'HyperProx sign-in is not connected to Authelia', detail: o.config.oidc ? 'People cannot sign in to HyperProx with their Authelia account yet. Connecting is the owner\'s act and asks for the master password.' : 'Authelia has no OpenID Connect section yet, so it cannot be a HyperProx sign-in until one is added.',
    fix: o.config.oidc ? { action: 'connect-signin', client: 'connect-signin', label: 'Connect as sign-in', confirm: 'Use Authelia as a HyperProx sign-in?' } : null })
  return sortProblems(out)
}

export interface AutheliaDeps {
  io(): Promise<AutheliaIo | null>
  /** The address people reach Authelia at (a setting). */
  publicUrl(): Promise<string>
  signInConnected(): Promise<boolean>
  audit(action: string, details: Record<string, unknown>): Promise<void>
  now?: () => number
}

export class AutheliaService implements SsoPluginService {
  constructor(private d: AutheliaDeps) {}

  private async need(): Promise<AutheliaIo> {
    const io = await this.d.io()
    if (!io) throw new SsoPluginRefusal('not_connected', 'Authelia is not connected yet. Add its address in the plug-in\'s settings and make sure HyperProx can reach the container it runs in.', 409)
    return io
  }

  private build(s: Snapshot, connected: boolean): Omit<AutheliaOverview, 'problems'> {
    const users = parseUsers(s.users)
    if (users === null) throw new SsoPluginRefusal('unreadable', 'Authelia\'s users file did not parse, so HyperProx did not read it.', 502)
    return {
      healthy: s.healthy, users, events: parseAuthLog(s.logs, this.d.now ? this.d.now() : Date.now()),
      config: { ...analyseConfig(s.config), valid: s.validate.ok, validation: s.validate.ok ? '' : s.validate.message, hashKinds: hashKinds(s.users) }, signIn: { connected },
    }
  }

  async overview(): Promise<AutheliaOverview> {
    const io = await this.need()
    const [s, url, connected] = await Promise.all([io.snapshot(), this.d.publicUrl(), this.d.signInConnected().catch(() => false)])
    const base = this.build(s, connected)
    return { ...base, problems: problemsOf(base, url.startsWith('https://')) }
  }

  async run(raw: unknown, actor: string): Promise<{ message: string; overview: AutheliaOverview }> {
    const b = asObject(raw)
    const action = oneOf(ACTIONS, b.action)
    const io = await this.need()
    let message = ''
    if (action === 'restart') {
      await this.d.audit('authelia.restart', { by: actor })
      if (!(await io.restart())) throw new SsoPluginRefusal('not_applied', 'Authelia was restarted but does not answer yet. Check its log.', 502)
      message = 'Authelia restarted and answers.'
    } else {
      const name = username(b.username ?? b.target)
      const s = await io.snapshot()
      const users = parseUsers(s.users)
      if (!users) throw new SsoPluginRefusal('unreadable', 'Authelia\'s users file did not parse, so HyperProx did not touch it.', 502)
      const u = users.find(x => x.username === name)
      if (!u) throw new SsoPluginRefusal('no_user', `There is no person called ${name} in the users file.`, 409)
      let next: string | null
      let what: string
      if (action === 'set-disabled') {
        const disabled = b.disabled !== false
        if (disabled && users.filter(x => !x.disabled).length <= 1) throw new SsoPluginRefusal('refused', 'That is the only enabled person. Disabling them would lock everyone out.', 409)
        if (disabled === u.disabled) throw new SsoPluginRefusal('no_change', `${name} is already ${disabled ? 'disabled' : 'enabled'}.`, 409)
        next = setDisabled(s.users, name, disabled)
        what = disabled ? `${name} is disabled and cannot sign in.` : `${name} can sign in again.`
        await this.guard(next, action, actor, { user: name, disabled })
      } else {
        const g = groupName(b.group)
        if (u.groups.includes(g)) throw new SsoPluginRefusal('no_change', `${name} is already in ${g}.`, 409)
        next = addToGroup(s.users, name, g)
        what = `${name} is now in ${g}.`
        await this.guard(next, action, actor, { user: name, group: g })
      }
      const w = await io.write('users', s.usersSha, next!)
      if (!w.ok) throw new SsoPluginRefusal(w.reason === 'changed' ? 'changed' : 'invalid', w.reason === 'changed' ? 'The users file changed while HyperProx was editing it, so nothing was written. Try again.' : `Nothing was changed: ${w.message}`, 409)
      const back = parseUsers((await io.snapshot()).users)?.find(x => x.username === name)
      const ok = action === 'set-disabled' ? back?.disabled === (b.disabled !== false) : back?.groups.includes(groupName(b.group))
      if (!ok) { await io.restore('users', w.backup); throw new SsoPluginRefusal('not_applied', 'The file does not read back as intended, so the backup was put back.', 502) }
      message = what
    }
    return { message, overview: await this.overview() }
  }

  private async guard(next: string | null, action: string, actor: string, details: Record<string, unknown>) {
    if (next === null) throw new SsoPluginRefusal('unsafe_edit', 'HyperProx could not make that edit to the users file safely (its layout is unusual), so nothing was changed. Edit the file by hand.', 409)
    await this.d.audit(`authelia.${action}`, { by: actor, ...details })
  }

  /**
   * Add the HyperProx client to Authelia's configuration. Returns the plain secret ONCE (null when an existing client kept its
   * own), for the owner's route to put in the vault. Validated by Authelia, restarted, put back from the backup if either fails.
   */
  async connectOidc(redirectUri: string, rotate: boolean, actor: string): Promise<{ secret: string | null; created: boolean }> {
    const io = await this.need()
    const s = await io.snapshot()
    const facts = analyseConfig(s.config)
    const hasUri = s.config.includes(redirectUri)
    if (facts.parsed && facts.hyperproxClient && hasUri && !rotate) return { secret: null, created: false }
    const needsSecret = !facts.hyperproxClient || rotate
    const minted = needsSecret ? await io.hash() : null
    if (minted && !/^[A-Za-z0-9]{24,128}$/.test(minted.password)) throw new SsoPluginRefusal('hash_failed', 'Authelia did not make a usable secret.', 502)
    if (minted && !/^\$[a-z0-9-]+\$\S+$/.test(minted.digest)) throw new SsoPluginRefusal('hash_failed', 'Authelia did not make a usable secret digest.', 502)
    const edit = ensureClient(s.config, redirectUri, minted ? minted.digest : null)
    if ('problem' in edit) throw new SsoPluginRefusal('unsafe_edit', edit.problem, 409)
    await this.d.audit('authelia.connect-sso', { by: actor, rotate })
    const w = await io.write('config', s.configSha, edit.text)
    if (!w.ok) throw new SsoPluginRefusal(w.reason === 'changed' ? 'changed' : 'invalid', w.reason === 'changed' ? 'The configuration file changed while HyperProx was editing it, so nothing was written. Try again.' : `Authelia's own check refused the new configuration, so the backup was put back: ${w.message}`, 409)
    const up = await io.restart().catch(() => false)
    if (!up) {
      await io.restore('config', w.backup)
      await io.restart().catch(() => false)
      throw new SsoPluginRefusal('not_applied', 'Authelia did not come back with the new configuration, so the backup was put back and Authelia restarted.', 502)
    }
    if (!analyseConfig((await io.snapshot()).config).hyperproxClient) throw new SsoPluginRefusal('not_applied', 'The HyperProx client does not read back in the configuration.', 502)
    return { secret: minted ? minted.password : null, created: !facts.hyperproxClient }
  }
}
