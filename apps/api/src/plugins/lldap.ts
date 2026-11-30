// =============================================================================
//  Plug-in — LLDAP
//
//  Your lightweight directory as something to look after: how many people and groups, whether HyperProx sign-in uses
//  it, and what needs attention. Its page (routes/lldap-plugin.ts) names the people with their groups and has the
//  buttons: add a person, put someone in or out of a group, make a group, add a missing email, email a reset link,
//  delete a person, and "Connect as sign-in" (the owner's act). Connected with LLDAP's address and an administrator
//  login; the password is a secret setting kept in the vault.
//
//  This card and its detail are viewer reads and carry COUNTS only: no name, email or group name.
// =============================================================================

import type { Plugin, PluginDetail, PluginTileData } from '../lib/plugin-host'
import { lldapService, type LldapOverview } from '../lib/lldap'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function tileOf(o: LldapOverview): PluginTileData {
  const bad = o.problems.filter(p => p.severity === 'bad').length
  const own = o.groups.filter(g => !g.builtIn).length
  return {
    headline: bad ? `${plural(bad, 'serious problem')}` : `${plural(o.users.length, 'person', 'people')} in the directory`,
    rows: [
      { label: 'People', value: String(o.users.length) },
      { label: 'Groups', value: `${o.groups.length} (${own} of your own)` },
      { label: 'HyperProx sign-in', value: o.signIn.connected ? 'connected' : 'not connected', tone: o.signIn.connected ? 'good' as const : 'warn' as const },
    ],
    tone: bad ? 'bad' : o.problems.length ? 'warn' : 'good',
  }
}

export function detailOf(o: LldapOverview): PluginDetail {
  return {
    stats: [
      { label: 'People', value: String(o.users.length) },
      { label: 'Groups', value: String(o.groups.length) },
      { label: 'Need attention', value: String(o.problems.length), tone: o.problems.length ? 'warn' : 'good' },
      { label: 'HyperProx sign-in', value: o.signIn.connected ? 'connected' : 'not connected', tone: o.signIn.connected ? 'good' : 'warn' },
    ],
    tables: [],
  }
}

export const lldapPlugin: Plugin = {
  manifest: {
    id: 'lldap',
    name: 'LLDAP',
    about: 'Shows the people and groups in your LLDAP directory, with buttons to add people, change their groups, make groups and email a password reset, and one to use the directory as HyperProx\'s sign-in.',
    description: 'Your lightweight directory: people and groups, what needs attention, and a way to use it as HyperProx\'s sign-in.',
    kind: 'device',
    icon: 'LDAP',
    baseUrlSetting: 'url',
    auth: { kind: 'none' },
    settings: [
      { key: 'url', label: 'LLDAP address', type: 'url', required: true, webAddress: true, hint: 'The address you open LLDAP at, such as http://lldap.example.lan:17170.' },
      { key: 'username', label: 'Administrator user name', type: 'text', required: true, hint: 'An LLDAP administrator, usually admin.' },
      { key: 'password', label: 'Administrator password', type: 'secret', required: true, hint: 'Kept in the vault. HyperProx uses it only to sign in to LLDAP and never shows it.' },
      { key: 'ldap_url', label: 'LDAP address (for HyperProx sign-in)', type: 'text', required: false, hint: 'Optional. Such as ldaps://lldap.example.lan:6360. Left blank, HyperProx guesses from the address above.' },
      { key: 'base_dn', label: 'Base DN (for HyperProx sign-in)', type: 'text', required: false, hint: 'Optional until you connect sign-in. Such as dc=example,dc=com.' },
    ],
  },
  async load() { return tileOf(await lldapService().overview()) },
  async detail() { return detailOf(await lldapService().overview()) },
  async summary() {
    const o = await lldapService().overview()
    return { title: 'LLDAP', lines: [`${plural(o.users.length, 'person', 'people')}, ${plural(o.groups.length, 'group')}, HyperProx sign-in ${o.signIn.connected ? 'connected' : 'not connected'}`, `${plural(o.problems.length, 'thing')} need attention`] }
  },
}
