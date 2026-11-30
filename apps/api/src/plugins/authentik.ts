// =============================================================================
//  Plug-in — Authentik
//
//  Your identity provider as something to look after: people and groups, applications and their providers, the last
//  day's sign-ins and failures, whether the outposts report, and whether HyperProx sign-in is connected to it. Its page
//  (routes/authentik-plugin.ts) names people and has the buttons: add a person, deactivate or reactivate, add to a
//  group, make a group, make a recovery link and "Connect as sign-in" (the owner's act). Connected with Authentik's
//  address and an API token; the token is a secret setting kept in the vault.
//
//  This card and its detail are viewer reads and carry COUNTS only: no name, email or group name.
// =============================================================================

import type { Plugin, PluginDetail, PluginTileData } from '../lib/plugin-host'
import { authentikService, type AkOverview } from '../lib/authentik'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const failed = (o: AkOverview) => o.failures24h.reduce((a, f) => a + f.count, 0)

export function tileOf(o: AkOverview): PluginTileData {
  const bad = o.problems.filter(p => p.severity === 'bad').length
  return {
    headline: bad ? plural(bad, 'serious problem') : `${plural(o.users.length, 'person', 'people')} in Authentik`,
    rows: [
      { label: 'People', value: `${o.users.filter(u => u.active).length} active of ${o.users.length}` },
      { label: 'Applications', value: String(o.apps.length) },
      { label: 'Failed sign-ins (24 h)', value: String(failed(o)), tone: failed(o) >= 10 ? 'bad' as const : undefined },
      { label: 'HyperProx sign-in', value: o.signIn.connected ? 'connected' : 'not connected', tone: o.signIn.connected ? 'good' as const : 'warn' as const },
    ],
    tone: bad ? 'bad' : o.problems.length ? 'warn' : 'good',
  }
}

export function detailOf(o: AkOverview): PluginDetail {
  return {
    stats: [
      { label: 'Version', value: o.version ?? '—' },
      { label: 'People', value: String(o.users.length) },
      { label: 'Groups', value: String(o.groups.length) },
      { label: 'Applications', value: String(o.apps.length) },
      { label: 'Sign-ins (24 h)', value: String(o.logins24h) },
      { label: 'Failed (24 h)', value: String(failed(o)), tone: failed(o) >= 10 ? 'bad' : 'good' },
      { label: 'Outposts not reporting', value: String(o.outposts.filter(p => p.healthy === false).length), tone: o.outposts.some(p => p.healthy === false) ? 'bad' : 'good' },
    ],
    tables: [],
  }
}

export const authentikPlugin: Plugin = {
  manifest: {
    id: 'authentik',
    name: 'Authentik',
    about: 'Shows who can sign in through Authentik, what they sign in to and what is failing, with buttons to add people, deactivate them, change groups and make recovery links, and one to use Authentik as HyperProx\'s sign-in.',
    description: 'Your identity provider: people, applications, failed sign-ins and outposts, and a way to use it as HyperProx\'s sign-in.',
    kind: 'device',
    icon: 'AK',
    baseUrlSetting: 'url',
    auth: { kind: 'none' },
    settings: [
      { key: 'url', label: 'Authentik address', type: 'url', required: true, webAddress: true, hint: 'The address you open Authentik at, such as https://auth.example.com.' },
      { key: 'token', label: 'API token', type: 'secret', required: true, hint: 'Authentik → Directory → Tokens and App passwords → Create (intent: API). Use an administrator\'s. Kept in the vault.' },
    ],
  },
  async load() { return tileOf(await authentikService().overview()) },
  async detail() { return detailOf(await authentikService().overview()) },
  async summary() {
    const o = await authentikService().overview()
    return { title: 'Authentik', lines: [`${plural(o.users.length, 'person', 'people')}, ${plural(o.apps.length, 'application')}, ${failed(o)} failed sign-ins in 24 h, HyperProx sign-in ${o.signIn.connected ? 'connected' : 'not connected'}`, `${plural(o.problems.length, 'thing')} need attention`] }
  },
}
