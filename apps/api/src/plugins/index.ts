// =============================================================================
//  Bundled plug-ins
//
//  These go through exactly the same interface a third-party plug-in would —
//  that is what keeps the interface honest. If something here needs a shortcut,
//  the interface is wrong, not the plug-in.
// =============================================================================

import type { Plugin } from '../lib/plugin-host'
// The Home Assistant plug-in's only transport (its token never goes through the generic broker).
import '../lib/ha-control/broker'
import { arrstackPlugin } from './arrstack'
import { asusPlugin }     from './asus'
import { homeAssistantPlugin } from './home-assistant'
import { meshcentralPlugin } from './meshcentral'
import { mikrotikPlugin } from './mikrotik'
import { nextcloudPlugin } from './nextcloud'
import { plexPlugin }     from './plex'
import { jellyfinPlugin } from './jellyfin'
import { qnapPlugin }     from './qnap'
import { pbsPlugin }      from './pbs'
import { unmanicPlugin }  from './unmanic'
import { homepagePlugin } from './homepage'
import { haproxyPlugin }  from './haproxy'
import { nginxPlugin, caddyPlugin, envoyPlugin } from './web-proxies'
import { piholePlugin, adguardPlugin } from './dns-blocker'
import { threeProxyPlugin } from './threeproxy'
import { k3sPlugin }      from './k3s'
import { aptCachePlugin } from './apt-cache'
import { immichPlugin }   from './immich'
import { openWebuiPlugin } from './openwebui'
import { ollamaPlugin }   from './ollama'
import { lldapPlugin }    from './lldap'
import { autheliaPlugin } from './authelia'
import { authentikPlugin } from './authentik'

export const PLUGINS: Plugin[] = [
  arrstackPlugin,
  homeAssistantPlugin,
  plexPlugin,
  jellyfinPlugin,
  unmanicPlugin,
  mikrotikPlugin,
  asusPlugin,
  meshcentralPlugin,
  qnapPlugin,
  pbsPlugin,
  nextcloudPlugin,
  homepagePlugin,
  haproxyPlugin,
  nginxPlugin,
  caddyPlugin,
  envoyPlugin,
  piholePlugin,
  adguardPlugin,
  threeProxyPlugin,
  k3sPlugin,
  aptCachePlugin,
  immichPlugin,
  openWebuiPlugin,
  ollamaPlugin,
  lldapPlugin,
  autheliaPlugin,
  authentikPlugin,
]

export function findPlugin(id: string): Plugin | undefined {
  return PLUGINS.find(p => p.manifest.id === id)
}
