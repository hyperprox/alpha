// =============================================================================
//  Plug-in — Authelia
//
//  Your sign-in portal as something to look after: how many people, how many are disabled, the last day's sign-ins and
//  failures, whether the configuration passes Authelia's own check, and whether HyperProx sign-in is connected. Authelia
//  has no admin API, so it is read through the machine it runs in (lib/authelia): its users file (names, emails, groups
//  and a disabled flag, never a password hash), its log and its configuration (a few yes/no facts, never a secret). Its
//  page (routes/authelia-plugin.ts) has the buttons: disable or enable a person, add a person to a group, restart
//  Authelia and "Connect as sign-in" (the owner's act), each confirmed and audited.
//
//  This card and its detail are viewer reads and carry COUNTS only: no name, email or group name.
// =============================================================================

import type { Plugin, PluginDetail, PluginTileData } from '../lib/plugin-host'
import { autheliaService, type AutheliaOverview } from '../lib/authelia'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const failed = (o: AutheliaOverview) => o.events.failures.reduce((a, f) => a + f.count, 0)

export function tileOf(o: AutheliaOverview): PluginTileData {
  const bad = o.problems.filter(p => p.severity === 'bad').length
  return {
    headline: bad ? plural(bad, 'serious problem') : `${plural(o.users.length, 'person', 'people')} can sign in`,
    rows: [
      { label: 'Authelia', value: o.healthy === null ? 'unknown' : o.healthy ? 'answering' : 'not answering', tone: o.healthy ? 'good' as const : o.healthy === false ? 'bad' as const : 'warn' as const },
      { label: 'People', value: `${o.users.filter(u => !u.disabled).length} enabled of ${o.users.length}` },
      { label: 'Failed sign-ins (24 h)', value: String(failed(o)), tone: failed(o) >= 10 ? 'bad' as const : undefined },
      { label: 'Configuration', value: o.config.valid ? 'valid' : 'not valid', tone: o.config.valid ? 'good' as const : 'bad' as const },
    ],
    tone: bad ? 'bad' : o.problems.length ? 'warn' : 'good',
  }
}

export function detailOf(o: AutheliaOverview): PluginDetail {
  return {
    stats: [
      { label: 'People', value: String(o.users.length) },
      { label: 'Disabled', value: String(o.users.filter(u => u.disabled).length) },
      { label: 'Sign-ins (24 h)', value: String(o.events.successes) },
      { label: 'Failed (24 h)', value: String(failed(o)), tone: failed(o) >= 10 ? 'bad' : 'good' },
      { label: 'Configuration', value: o.config.valid ? 'valid' : 'not valid', tone: o.config.valid ? 'good' : 'bad' },
      { label: 'HyperProx sign-in', value: o.signIn.connected ? 'connected' : 'not connected', tone: o.signIn.connected ? 'good' : 'warn' },
    ],
    tables: [],
  }
}

export const autheliaPlugin: Plugin = {
  manifest: {
    id: 'authelia',
    name: 'Authelia',
    about: 'Shows who can sign in through Authelia, how many sign-ins worked and failed, and whether its configuration is sound, with buttons to disable people, change groups, restart it, and use it as HyperProx\'s sign-in.',
    description: 'Your sign-in portal: people, sign-ins and failures, configuration health, and a way to use it as HyperProx\'s sign-in.',
    kind: 'device',
    icon: 'AUTH',
    baseUrlSetting: 'url',
    auth: { kind: 'none' },
    settings: [
      { key: 'url', label: 'Authelia address', type: 'url', required: true, webAddress: true, hint: 'The address people sign in at, such as https://auth.example.com.' },
      { key: 'host', label: 'Machine Authelia runs in (address)', type: 'text', required: false, hint: 'Optional. The address of the container or VM Authelia runs in, if the address above is a reverse proxy, such as 10.0.0.20.' },
      { key: 'runtime', label: 'How it runs', type: 'text', required: false, hint: 'docker (the default) or systemd.' },
      { key: 'service', label: 'Container or service name', type: 'text', required: false, hint: 'authelia by default.' },
      { key: 'config_path', label: 'Configuration folder', type: 'text', required: false, hint: '/opt/authelia/config by default: the folder with configuration.yml and users_database.yml in that machine.' },
      { key: 'container_config_dir', label: 'Configuration folder inside the container', type: 'text', required: false, hint: '/config by default. Only for Docker.' },
    ],
  },
  async load() { return tileOf(await autheliaService().overview()) },
  async detail() { return detailOf(await autheliaService().overview()) },
  async summary() {
    const o = await autheliaService().overview()
    return { title: 'Authelia', lines: [`${plural(o.users.length, 'person', 'people')}, ${o.events.successes} sign-ins and ${failed(o)} failures in 24 h, configuration ${o.config.valid ? 'valid' : 'not valid'}`, `${plural(o.problems.length, 'thing')} need attention`] }
  },
}
