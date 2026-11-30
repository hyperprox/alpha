// =============================================================================
//  HyperProx — what the Catalogue says about each app
//
//  One place holds the words and links for every recipe in lib/catalogue.ts. The Catalogue
//  card, its details drawer, docs/catalogue.md and the hyperprox.dev pages are all produced from
//  it, so they cannot disagree. Nothing here is typed twice: the sizes and the "what HyperProx
//  sets up" list are worked out from the recipe itself (buildInfo), and only what the recipe's
//  data cannot say is written by hand below.
//
//  Links are the project's own official addresses only. A test checks their shape (https, no
//  query, a real SPDX id); scripts/check-catalogue-links.mjs fetches each one and wants 200 or 3xx.
// =============================================================================

import type { CatalogueRecipe } from './catalogue'

export interface AppLink { url: string }
export interface AppLicense { spdx: string; url: string }

export interface CatalogueInfo {
  /** One line for the Catalogue card. */
  summary: string
  /** Two or three plain sentences. */
  description: string
  links: {
    website: string
    docs: string
    /** The source repository, or null for software with no public source (Plex). */
    source: string | null
    license: AppLicense
  }
  /** What a fresh install gets, and the smallest size the wizard accepts without a warning. */
  requirements: {
    cores: number; memoryMb: number; diskGb: number
    minimum: { cores: number; memoryMb: number; diskGb: number }
    /** Extra needs (a graphics card helps, the swap is off), one line, or null. */
    note: string | null
  }
  /** What the install does, worked out from the recipe, one short sentence each. */
  whatHyperProxSetsUp: string[]
  /** The plug-in's id (its page is /plugins/<id>), or null when there is none. */
  plugin: string | null
  /** How the app is kept up to date. */
  updates: string
}

/** What is written by hand for one app. */
interface Source {
  summary: string
  description: string
  website: string
  docs: string
  source: string | null
  license: [spdx: string, url: string]
  plugin: string | null
  updates: string
  /** What this app's install does beyond what every install does; each line is checked against the recipe's code. */
  sets: string[]
  note?: string
}

const COMPOSE_UPDATE = 'The Updates page pulls a newer image and restarts the compose project (the image is the :latest tag).'

export const INFO_SOURCE: Record<string, Source> = {
  'nginx-proxy-manager': {
    summary: 'A reverse proxy with a web page and free Let’s Encrypt certificates built in.',
    description: 'Nginx Proxy Manager lets you point names at the apps on your network and get HTTPS for them without editing nginx by hand. HyperProx can drive it for proxy hosts and certificates.',
    website: 'https://nginxproxymanager.com', docs: 'https://nginxproxymanager.com/guide/',
    source: 'https://github.com/NginxProxyManager/nginx-proxy-manager',
    license: ['MIT', 'https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/LICENSE'],
    plugin: null, updates: COMPOSE_UPDATE,
    sets: ['Takes ports 80, 81 (its admin page) and 443 on the container; its data and certificates are in /opt/npm.',
      'Its address becomes the proxy address HyperProx uses for proxy hosts and certificates.'],
  },
  haproxy: {
    summary: 'A fast load balancer and reverse proxy, run and watched from the Proxy page.',
    description: 'HAProxy spreads traffic for an app across several guests and proxies web traffic with very little overhead. HyperProx installs the long-term-support line, adds it to the Proxy page and connects its plug-in.',
    website: 'https://www.haproxy.org', docs: 'https://docs.haproxy.org/',
    source: 'https://github.com/haproxy/haproxy',
    license: ['GPL-2.0-or-later', 'https://github.com/haproxy/haproxy/blob/master/LICENSE'],
    plugin: 'haproxy',
    updates: 'Installed from HAProxy’s own Debian repository and held to the long-term-support line, so Updates (apt) moves it only within that line. The Data Plane API is a pinned download.',
    sets: ['Installs HAProxy and its Data Plane API, each checked against a pinned hash.',
      'Adds it to the Proxy page as a managed proxy and connects its plug-in and Prometheus.',
      'Keeps the Data Plane password in the vault; its admin interfaces listen on the container’s loopback only.',
      'Offers to set up proxy load balancing for an app across two or more guests, with a public name if you want one.'],
  },
  nginx: {
    summary: 'The web server and reverse proxy, in the mainline version.',
    description: 'NGINX serves web pages and proxies traffic to your apps. HyperProx installs it from nginx.org’s own repository, adds it to the Proxy page so you can publish apps through it, and watches it with a plug-in.',
    website: 'https://nginx.org', docs: 'https://nginx.org/en/docs/',
    source: 'https://github.com/nginx/nginx',
    license: ['BSD-2-Clause', 'https://github.com/nginx/nginx/blob/master/LICENSE'],
    plugin: 'nginx',
    updates: 'Installed from nginx.org’s own Debian repository, so Updates (apt) keeps it current.',
    sets: ['Installs one pinned mainline version from nginx.org, the repository key checked against a fixed fingerprint.',
      'Adds it to the Proxy page as a managed proxy, so apps can be published through it.',
      'Every change HyperProx writes is checked with nginx -t before NGINX reloads; its status page is on the container’s loopback only.'],
  },
  caddy: {
    summary: 'A reverse proxy that gets and renews HTTPS certificates by itself.',
    description: 'Caddy turns on HTTPS for the names you give it with no certificate steps. HyperProx installs it, adds it to the Proxy page and watches its routes, upstreams and certificates.',
    website: 'https://caddyserver.com', docs: 'https://caddyserver.com/docs/',
    source: 'https://github.com/caddyserver/caddy',
    license: ['Apache-2.0', 'https://github.com/caddyserver/caddy/blob/master/LICENSE'],
    plugin: 'caddy',
    updates: 'Installed from Caddy’s own Debian repository, so Updates (apt) keeps it current.',
    sets: ['Installs one pinned version from Caddy’s own repository, the key checked against a fixed fingerprint.',
      'Adds it to the Proxy page as a managed proxy.',
      'Its admin API listens on the container’s loopback only. Forward your router’s ports 80 and 443 to it so it can get certificates.'],
  },
  envoy: {
    summary: 'An edge and service proxy, with a plug-in that shows clusters, listeners and errors.',
    description: 'Envoy is a high-performance proxy used for services and edges. HyperProx installs it and its plug-in shows cluster health, listeners and request and error rates, and can drain it or reload its configuration.',
    website: 'https://www.envoyproxy.io', docs: 'https://www.envoyproxy.io/docs/envoy/latest/',
    source: 'https://github.com/envoyproxy/envoy',
    license: ['Apache-2.0', 'https://github.com/envoyproxy/envoy/blob/main/LICENSE'],
    plugin: 'envoy',
    updates: 'A pinned release binary checked against the checksum Envoy publishes; a new version is a new install of the pinned release (Envoy’s apt repository stops at an old Debian).',
    sets: ['Installs one pinned Envoy release binary, checked against the SHA-256 the release publishes.',
      'Its admin interface listens on the container’s loopback only; its routes stay in its own files (it is not a managed proxy).'],
  },
  '3proxy': {
    summary: 'A locked-down forward proxy (HTTP and SOCKS5) for the devices on your network.',
    description: '3proxy is a small proxy that lets chosen devices send their traffic through one place. HyperProx installs it with sign-in required and only your own private networks allowed, and proves those rules before handing it over.',
    website: 'https://3proxy.org', docs: 'https://github.com/3proxy/3proxy/wiki',
    source: 'https://github.com/3proxy/3proxy',
    license: ['LicenseRef-3proxy', 'https://github.com/3proxy/3proxy/blob/master/copying'],
    plugin: '3proxy',
    updates: 'A pinned release of the project’s own Debian package, checked against its published SHA-256; a new version is a new pinned release.',
    sets: ['Installs one pinned 3proxy package and runs it as an unprivileged user.',
      'HTTP proxy on port 3128 and SOCKS5 on 1080 (each can be turned off), listening on the container’s own address only.',
      'Sign-in is always required; the first user’s password is generated and kept in the vault. Only the private networks you list may use it.',
      'Checks its own safety rules (sign-in, allowed networks, refused targets) before it reports done.'],
  },
  pihole: {
    summary: 'Blocks ads and trackers for every device on your network at the DNS level.',
    description: 'Pi-hole answers your network’s DNS questions and refuses the ones that lead to ads and trackers. HyperProx installs it ready to use, with the password generated and the block list loaded, and its plug-in connected.',
    website: 'https://pi-hole.net', docs: 'https://docs.pi-hole.net',
    source: 'https://github.com/pi-hole/pi-hole',
    license: ['EUPL-1.2', 'https://github.com/pi-hole/pi-hole/blob/master/LICENSE'],
    plugin: 'pihole',
    updates: 'A pinned image tag and digest in /opt/pihole/docker-compose.yml; a new version is a changed tag and digest, then docker compose up -d. The plug-in refreshes the block list.',
    sets: ['Runs the official Pi-hole image from /opt/pihole, pinned by tag and digest.',
      'DNS (port 53) and the web page are published on the container’s LAN address only.',
      'Loads the default block list and refreshes it weekly.',
      'Shows how to point your network at it: set the DNS server your router hands out by DHCP to the container’s address. Nothing else changes by itself.'],
  },
  'adguard-home': {
    summary: 'Blocks ads and trackers for every device on your network at the DNS level.',
    description: 'AdGuard Home is a network-wide DNS filter with a clean web page. HyperProx installs it ready to use, with the password generated and its plug-in connected.',
    website: 'https://adguard.com/adguard-home.html', docs: 'https://github.com/AdguardTeam/AdGuardHome/wiki',
    source: 'https://github.com/AdguardTeam/AdGuardHome',
    license: ['GPL-3.0-only', 'https://github.com/AdguardTeam/AdGuardHome/blob/master/LICENSE.txt'],
    plugin: 'adguard',
    updates: 'A pinned release tarball checked against its published SHA-256, in /opt/AdGuardHome as a systemd service; a new version is a new pinned release.',
    sets: ['Installs one pinned AdGuard Home release (checksum checked) as a systemd service.',
      'DNS (port 53) and the web page listen on the container’s LAN address only.',
      'Loads its default block list; the plug-in can refresh it now.',
      'Shows how to point your network at it: set the DNS server your router hands out by DHCP to the container’s address.'],
  },
  lldap: {
    summary: 'A small LDAP directory for your people and groups, with a friendly web page.',
    description: 'LLDAP keeps users and groups in one light directory that other apps can sign in against. HyperProx installs it, connects its plug-in, and can use it as HyperProx\u2019s own directory sign-in.',
    website: 'https://github.com/lldap/lldap', docs: 'https://github.com/lldap/lldap/blob/main/README.md',
    source: 'https://github.com/lldap/lldap',
    license: ['GPL-3.0-only', 'https://github.com/lldap/lldap/blob/main/LICENSE'],
    plugin: 'lldap',
    updates: 'A pinned image tag in /opt/app/docker-compose.yml; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs the official image, pinned by tag, from /opt/app, with its data in SQLite.',
      'Generates the administrator password, the signing secret and the key seed, and keeps them in the vault.',
      'Connects the LLDAP plug-in, which can then use it as HyperProx\u2019s sign-in once you press the button.',
      'Turning that on never unlocks the vault: your vault account still works if the directory is down.'],
  },
  authelia: {
    summary: 'A small sign-in portal with two-step login and OpenID Connect, for the apps behind your proxy.',
    description: 'Authelia sits in front of your apps and asks people to sign in, with two-step checks and rules for who may open what. It needs a domain and HTTPS in front of it to be useful, which the Catalogue\u2019s proxy option can provide.',
    website: 'https://www.authelia.com', docs: 'https://www.authelia.com/overview/prologue/introduction/',
    source: 'https://github.com/authelia/authelia',
    license: ['Apache-2.0', 'https://github.com/authelia/authelia/blob/master/LICENSE'],
    plugin: 'authelia',
    updates: 'A pinned image tag in /opt/app/docker-compose.yml; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs the official image, pinned by tag, with its configuration in /opt/authelia/config.',
      'Generates its secrets, an administrator with a generated password (hashed in the file, kept in the vault) and an OpenID Connect signing key.',
      'Starts with access denied by default except the portal itself, and OpenID Connect ready for the HyperProx client.',
      'Connects the Authelia plug-in, which can use it as HyperProx\u2019s sign-in once you press the button; that never unlocks the vault.'],
  },
  authentik: {
    summary: 'A full identity provider: single sign-on over OpenID Connect, SAML and LDAP, with flows and policies.',
    description: 'Authentik is the heavy, complete option for single sign-on, with a server, a worker and a database. It needs at least 2 GB of memory, and 4 GB is comfortable.',
    website: 'https://goauthentik.io', docs: 'https://docs.goauthentik.io/',
    source: 'https://github.com/goauthentik/authentik',
    license: ['MIT', 'https://github.com/goauthentik/authentik/blob/main/LICENSE'],
    plugin: 'authentik',
    updates: 'Pinned image tags in /opt/app/docker-compose.yml; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs the official server and worker with PostgreSQL, pinned by tag, from /opt/app.',
      'Generates the secret key, the database password and the first administrator\u2019s password and API token, and keeps them in the vault.',
      'Connects the Authentik plug-in, which can create HyperProx\u2019s client and use it as sign-in once you press the button.',
      'Turning that on never unlocks the vault: your vault account still works if Authentik is down.'],
    note: 'Needs 2 GB of memory at least (4 GB recommended).',
  },
  ollama: {
    summary: 'Runs open AI models on your own machines, for free.',
    description: 'Ollama downloads and runs open language models locally, so nothing leaves your network. HyperProx installs it reachable from the network and uses it for its own AI wizard.',
    website: 'https://ollama.com', docs: 'https://docs.ollama.com',
    source: 'https://github.com/ollama/ollama',
    license: ['MIT', 'https://github.com/ollama/ollama/blob/main/LICENSE'],
    plugin: 'ollama',
    updates: 'The Updates page’s app update runs Ollama’s own installer pinned to the version you pick, and restarts the service.',
    sets: ['Installs Ollama from its official installer and makes it listen on 0.0.0.0:11434, not only on loopback, so HyperProx can reach it.',
      'No model is downloaded: pull one from the plug-in once it is up. It runs on the processor; graphics-card sharing is not set up.',
      'Its address is saved as the Ollama address HyperProx’s assistant uses.'],
    note: 'Models take gigabytes of disk each; 40 GB holds a few.',
  },
  'open-webui': {
    summary: 'A ChatGPT-style page for the models you run yourself.',
    description: 'Open WebUI gives you chat, documents and several people on top of your own models. HyperProx installs it, creates the administrator, connects it to your Ollama and connects its plug-in.',
    website: 'https://openwebui.com', docs: 'https://docs.openwebui.com',
    source: 'https://github.com/open-webui/open-webui',
    license: ['LicenseRef-Open-WebUI', 'https://github.com/open-webui/open-webui/blob/main/LICENSE'],
    plugin: 'openwebui',
    updates: 'A pinned image tag in /opt/app/docker-compose.yml; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs the official image, pinned by tag, from /opt/app.',
      'Makes the administrator on its first start from a generated password kept in the vault, with open sign-up off (new accounts start pending).',
      'Connects it to the Ollama HyperProx already knows, or offers to install one.',
      'Gives its API key only the few paths the plug-in uses.'],
  },
  'arr-stack': {
    summary: 'Sonarr, Radarr, Prowlarr and qBittorrent, installed and connected to each other.',
    description: 'The Arr Stack finds, downloads and files your TV shows and films. You pick the apps in the wizard and HyperProx sets up one sign-in, connects them to each other and mounts your library.',
    website: 'https://wiki.servarr.com', docs: 'https://wiki.servarr.com/sonarr',
    source: 'https://github.com/Sonarr/Sonarr',
    license: ['GPL-3.0-only', 'https://github.com/Sonarr/Sonarr/blob/develop/LICENSE.md'],
    plugin: 'arrstack',
    updates: 'Every app is a pinned image in the stack’s compose file; a new release is a changed tag, then docker compose pull and up -d. The plug-in shows what runs.',
    sets: ['Runs the apps you pick in one compose project: Sonarr, Radarr, Prowlarr and qBittorrent are ticked; SABnzbd, Bazarr, Lidarr, Seerr and FlareSolverr are optional.',
      'qBittorrent can go through a VPN with Gluetun (your VPN login is kept in the vault).',
      'Connects the apps to each other, creates one sign-in for them all and keeps the API keys in the same vault item.',
      'Mounts your library folder and sets the folder layout; it does not add your indexers, a Usenet login or subtitle languages.'],
    note: 'Sonarr, Radarr and Prowlarr are GPL-3.0; qBittorrent is GPL-2.0-or-later. The size depends on the apps you tick.',
  },
  plex: {
    summary: 'Your own Plex media server, claimed to your account.',
    description: 'Plex Media Server streams your films, shows and music to any device. HyperProx installs it from Plex’s own repository, claims it to your Plex account and adds your library folders.',
    website: 'https://www.plex.tv', docs: 'https://support.plex.tv/articles/',
    source: null,
    license: ['LicenseRef-Proprietary', 'https://www.plex.tv/about/privacy-legal/plex-terms-of-service/'],
    plugin: 'plex',
    updates: 'Installed from Plex’s own apt repository (its key checked first), so Updates (apt) keeps it current.',
    sets: ['Installs a pinned Plex version from Plex’s own repository.',
      'If you sign in with Plex in the wizard, claims the server to your account; otherwise it stays unclaimed on your network.',
      'Adds a Movies and a TV Shows library when those folders exist in your library.',
      'Looks at the node’s graphics (Intel or AMD VAAPI, or NVIDIA with the node’s own driver) and turns on hardware transcoding; it never installs or changes a driver on the node.',
      'The Plex plug-in connects once it is claimed, with the server’s token kept in the vault.'],
    note: 'Hardware transcoding needs a Plex Pass on the account that claims the server.',
  },
  jellyfin: {
    summary: 'A media server for your own films and shows, free and open source.',
    description: 'Jellyfin streams your own media to phones, TVs and browsers with no account and no subscription. HyperProx installs it in Docker, mounts the media folders you pick, finishes its first-run setup with an administrator kept in the vault, creates one library per folder by type and starts the first scan.',
    website: 'https://jellyfin.org', docs: 'https://jellyfin.org/docs/',
    source: 'https://github.com/jellyfin/jellyfin',
    license: ['GPL-2.0-only', 'https://github.com/jellyfin/jellyfin/blob/master/LICENSE'],
    plugin: "jellyfin", updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app, with your media folders mounted under /media (read-only where you choose).',
      'Gives Jellyfin access to those folders by a group map, never by changing any user, and marks the mount shared only when the folder exists on every node.',
      'Finishes its first-run setup with a generated administrator (the password is in the vault), then creates one library per folder: Movies, TV, Music, Photos or Other, and starts the first scan.',
      'Makes an API key for HyperProx and connects the Jellyfin plug-in with it.',
      'Optionally adds a public name, DNS record, proxy host and certificate.'],
  },
  tautulli: {
    summary: 'Watch history and stream detail for Plex.',
    description: 'Tautulli records who watched what on your Plex server and how it streamed. HyperProx installs it as an optional extra for the Plex plug-in, which adds hours watched and stream quality.',
    website: 'https://tautulli.com', docs: 'https://github.com/Tautulli/Tautulli/wiki',
    source: 'https://github.com/Tautulli/Tautulli',
    license: ['GPL-3.0-only', 'https://github.com/Tautulli/Tautulli/blob/master/LICENSE'],
    plugin: 'plex', updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/tautulli.',
      'Its address is saved as the optional Tautulli address in the Plex plug-in.',
      'You point it at your Plex server in its own setup, because only you know which server and token. History starts the day it is installed.'],
  },
  unmanic: {
    summary: 'Shrinks your video library to a smaller format in the background.',
    description: 'Unmanic converts your videos (for example to HEVC) one file at a time using your graphics card. HyperProx installs it with a first library that changes nothing until you pick a plug-in.',
    website: 'https://unmanic.app', docs: 'https://docs.unmanic.app',
    source: 'https://github.com/Unmanic/unmanic',
    license: ['GPL-3.0-only', 'https://github.com/Unmanic/unmanic/blob/master/LICENSE'],
    plugin: 'unmanic', updates: 'A pinned image in its compose file; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Looks at the node’s hardware (Intel or AMD graphics, an NVIDIA card with its driver already on the node, or the processor); it never installs a driver.',
      'Mounts your library and keeps the working space on the container’s own disk.',
      'Creates a first library called Media with no plug-in enabled, so nothing about your files changes until you choose one.',
      'It has no sign-in and is open to your network only; it gets no public name.'],
    note: 'Scratch space should be at least twice your largest file. A graphics card helps.',
  },
  'unmanic-worker': {
    summary: 'An extra Unmanic worker on another node, using that node’s graphics card.',
    description: 'A worker takes conversion jobs from your main Unmanic and does them on its own hardware. Files cross the network twice, so a fast link matters.',
    website: 'https://unmanic.app', docs: 'https://docs.unmanic.app',
    source: 'https://github.com/Unmanic/unmanic',
    license: ['GPL-3.0-only', 'https://github.com/Unmanic/unmanic/blob/master/LICENSE'],
    plugin: 'unmanic', updates: 'A pinned image in its compose file; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Looks at the chosen node’s hardware and runs Unmanic there.',
      'Links your main Unmanic to the worker once (the link is removed again only if the install fails and it made it).',
      'It has no sign-in and is open to your network only.'],
  },
  tdarr: {
    summary: 'Converts and tidies your video library on a schedule you control.',
    description: 'Tdarr is a server that hands conversion jobs to nodes. HyperProx installs the server and one node beside it, with the library mounted at the same path in both.',
    website: 'https://home.tdarr.io', docs: 'https://docs.tdarr.io/docs/',
    source: 'https://github.com/HaveAGitGat/Tdarr',
    license: ['LicenseRef-Tdarr-EULA', 'https://github.com/HaveAGitGat/Tdarr/blob/master/LICENSE.md'],
    plugin: null, updates: 'Pinned server and node images in its compose file, kept at the same version; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs the Tdarr server (web page on 8265, nodes connect on 8266) and a node that does the work, in one compose project.',
      'Mounts your library at /data/media in both, and keeps the working space on the container’s own disk.',
      'Looks at the node’s hardware; it never installs a driver. It has no sign-in by default and gets no public name.',
      'HyperProx has no Tdarr plug-in yet: you add your library folders in Tdarr itself.'],
    note: 'Scratch space should be at least twice your largest file. A graphics card helps.',
  },
  'tdarr-node': {
    summary: 'An extra Tdarr node on another node, using that node’s graphics card.',
    description: 'A node does the conversion work for the Tdarr server you already run. It registers itself with the server.',
    website: 'https://home.tdarr.io', docs: 'https://docs.tdarr.io/docs/',
    source: 'https://github.com/HaveAGitGat/Tdarr',
    license: ['LicenseRef-Tdarr-EULA', 'https://github.com/HaveAGitGat/Tdarr/blob/master/LICENSE.md'],
    plugin: null, updates: 'The node image matches the server’s Tdarr version; a new version is a changed tag, then docker compose pull and up -d.',
    sets: ['Runs one Tdarr node of the same version as your server, with the library at exactly /data/media.',
      'The node registers itself with your Tdarr server; nothing is published and there is nothing to sign in to.'],
  },
  immich: {
    summary: 'Your own photo and video library, like Google Photos.',
    description: 'Immich backs up your phones, finds people and things in your photos and keeps everything on your own storage. HyperProx installs it with its database and cache and sets up the administrator.',
    website: 'https://immich.app', docs: 'https://docs.immich.app',
    source: 'https://github.com/immich-app/immich',
    license: ['AGPL-3.0-only', 'https://github.com/immich-app/immich/blob/main/LICENSE'],
    plugin: 'immich',
    updates: 'A pinned Immich version in /opt/immich; a new version is a changed version there, then docker compose pull and up -d. The plug-in says when a newer release exists.',
    sets: ['Runs a pinned Immich with its own PostgreSQL (with the vector extension) and Valkey, from /opt/immich.',
      'Makes the administrator from a generated password kept in the vault; photos live in a folder of your choice (a new disk, a NAS folder or a node folder).',
      'A public name gets no upload limit and ten-minute timeouts at the proxy, so phone videos go through.',
      'Uses the graphics you pick for video conversion (Intel, AMD or NVIDIA) and for recognition (Intel or NVIDIA).'],
    note: 'About 4 GB of RAM while it recognises faces and builds search; the first scan of a big library takes hours. A new photo disk is not in the container’s backup: back it up on its own.',
  },
  'uptime-kuma': {
    summary: 'Watches your services and tells you when one goes down.',
    description: 'Uptime Kuma checks your websites and services on a timer and alerts you when one stops answering. You create its account on its first page.',
    website: 'https://uptime.kuma.pet', docs: 'https://github.com/louislam/uptime-kuma/wiki',
    source: 'https://github.com/louislam/uptime-kuma',
    license: ['MIT', 'https://github.com/louislam/uptime-kuma/blob/master/LICENSE'],
    plugin: null, updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app on port 3001, data in /opt/app/data.',
      'You create the account on its first-run page; the AI wizard can also deploy it with a public name.'],
  },
  grafana: {
    summary: 'Dashboards for metrics and logs.',
    description: 'Grafana draws charts and dashboards from your monitoring data. HyperProx installs it with a generated administrator password kept in the vault.',
    website: 'https://grafana.com/oss/grafana/', docs: 'https://grafana.com/docs/grafana/latest/',
    source: 'https://github.com/grafana/grafana',
    license: ['AGPL-3.0-only', 'https://github.com/grafana/grafana/blob/main/LICENSE'],
    plugin: null, updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app on port 3000, data in /opt/app/data.',
      'The admin password is a generated one passed to Grafana as its admin password.'],
  },
  'home-assistant': {
    summary: 'Your smart home in one place, in its own virtual machine.',
    description: 'Home Assistant controls lights, sensors, cameras and automations from hundreds of brands, all on your own machines. HyperProx installs Home Assistant OS as a virtual machine, the way Home Assistant recommends, and sets up your account.',
    website: 'https://www.home-assistant.io', docs: 'https://www.home-assistant.io/docs/',
    source: 'https://github.com/home-assistant/core',
    license: ['Apache-2.0', 'https://github.com/home-assistant/core/blob/dev/LICENSE.md'],
    plugin: 'home-assistant',
    updates: 'Home Assistant updates itself from inside (Settings, System, Updates). The install is pinned to one Home Assistant OS release.',
    sets: ['Downloads the official Home Assistant OS image and checks it against the SHA-256 the release publishes, then makes a UEFI virtual machine and imports the disk.',
      'Sets up the owner account (the password is generated and kept in the vault), the home name and the fixed address you choose.',
      'For a public name it writes Home Assistant’s proxy settings through the guest agent and proves they work before making the name.',
      'The first start downloads Home Assistant from the internet and can take ten minutes or more.'],
    note: 'A virtual machine, not a container. A USB stick passed in (Zigbee, Z-Wave) ties it to its node.',
  },
  'proxmox-backup-server': {
    summary: 'Deduplicated, verified backups for your guests.',
    description: 'Proxmox Backup Server stores your guest backups compactly and can check them. HyperProx installs it, makes the tokens Proxmox needs and connects its plug-in. A NAS is recommended as the place the backups live.',
    website: 'https://www.proxmox.com/en/products/proxmox-backup-server/overview', docs: 'https://pbs.proxmox.com/docs/',
    source: 'https://git.proxmox.com/?p=proxmox-backup.git;a=summary',
    license: ['AGPL-3.0-or-later', 'https://www.gnu.org/licenses/agpl-3.0.html'],
    plugin: 'pbs',
    updates: 'Installed from Proxmox’s own no-subscription repository, so Updates (apt) keeps it current.',
    sets: ['Installs Proxmox Backup Server and a datastore on a disk of its own (left out of backups) or on a NAS folder over NFS; SMB is refused.',
      'Makes a backup token (DatastoreBackup on that datastore only) and a read-only token for HyperProx (Audit), both kept in the vault.',
      'Connects the PBS plug-in, pinned to the server’s certificate; adding it as Proxmox storage is optional and off by default.',
      'Default schedules: prune daily, garbage collection Saturday, verify Sunday.'],
    note: 'A backup server on the cluster it backs up is not an off-site copy.',
  },
  nextcloud: {
    summary: 'Files, calendar and contacts you host yourself.',
    description: 'Nextcloud is your own cloud for files, calendars, contacts and more. HyperProx installs it in Docker and you create the account on its first page; its plug-in does careful updates.',
    website: 'https://nextcloud.com', docs: 'https://docs.nextcloud.com',
    source: 'https://github.com/nextcloud/server',
    license: ['AGPL-3.0-or-later', 'https://github.com/nextcloud/server/blob/master/COPYING'],
    plugin: 'nextcloud',
    updates: 'Updated from the Nextcloud page, not the Updates page: it takes a database dump, turns on maintenance mode and moves one major version at a time.',
    sets: ['Runs the official image from /opt/app on port 80, data in /opt/app/data.',
      'You create the administrator on its first page; the AI wizard can also deploy it.'],
  },
  vaultwarden: {
    summary: 'A Bitwarden-compatible password server, lightweight.',
    description: 'Vaultwarden is a small server that works with the Bitwarden apps and browser extensions. HyperProx installs it with sign-ups off and an admin token generated and kept in the vault.',
    website: 'https://github.com/dani-garcia/vaultwarden', docs: 'https://github.com/dani-garcia/vaultwarden/wiki',
    source: 'https://github.com/dani-garcia/vaultwarden',
    license: ['AGPL-3.0-only', 'https://github.com/dani-garcia/vaultwarden/blob/main/LICENSE.txt'],
    plugin: null, updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app on port 80, data in /opt/app/data.',
      'Turns sign-ups off, so a published server is not open to anyone who finds it.',
      'Generates the /admin token, shows it once and keeps it in the vault; you invite each user from /admin.'],
  },
  gitea: {
    summary: 'A lightweight Git service with a web page.',
    description: 'Gitea hosts your Git repositories with issues, pull requests and a web interface, in very little memory. You finish setup on its first page.',
    website: 'https://about.gitea.com', docs: 'https://docs.gitea.com',
    source: 'https://github.com/go-gitea/gitea',
    license: ['MIT', 'https://github.com/go-gitea/gitea/blob/main/LICENSE'],
    plugin: null, updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app on port 3000, data in /opt/app/data.',
      'You finish setup on its first-run page; the AI wizard can also deploy it.'],
  },
  homepage: {
    summary: 'A start page that links to everything you run.',
    description: 'Homepage shows your services as tiles with live widgets. HyperProx installs it and its plug-in can build the page from what it finds.',
    website: 'https://gethomepage.dev', docs: 'https://gethomepage.dev/configs/',
    source: 'https://github.com/gethomepage/homepage',
    license: ['GPL-3.0-only', 'https://github.com/gethomepage/homepage/blob/main/LICENSE'],
    plugin: 'homepage', updates: COMPOSE_UPDATE,
    sets: ['Runs the official image from /opt/app on port 3000 with its config in /opt/app/config.',
      'Sets the allowed host to the container’s address (current images answer nothing else) and creates an empty private key file for widget keys, mode 0600.'],
  },
  k3s: {
    summary: 'Lightweight Kubernetes: a server with ingress, load balancer and storage.',
    description: 'K3s is a small, certified Kubernetes. HyperProx installs a server, keeps its login in the vault and connects the K3s page; you can add agents on other nodes afterwards.',
    website: 'https://k3s.io', docs: 'https://docs.k3s.io',
    source: 'https://github.com/k3s-io/k3s',
    license: ['Apache-2.0', 'https://github.com/k3s-io/k3s/blob/main/LICENSE'],
    plugin: 'k3s',
    updates: 'Pinned to one K3s release, the binary and install script checked against their SHA-256; the K3s page says when a newer stable release exists.',
    sets: ['Enables keyctl on the container from the node first, then installs the pinned K3s server.',
      'Keeps the admin kubeconfig and join token in the vault and gives HyperProx two accounts: a read-only one for everything it shows and a narrower one for actions you confirm.',
      'Built in: Traefik ingress, ServiceLB, local-path storage and metrics-server (the first two can be turned off). The API is for your network only.',
      'Connects the K3s page. Swap is off, as Kubernetes expects.'],
  },
  'k3s-agent': {
    summary: 'One more worker node for a K3s cluster, placed away from the others.',
    description: 'An agent adds capacity to the K3s cluster HyperProx looks after. It is placed on a node that does not already hold the cluster, so one node going down does not take every worker.',
    website: 'https://k3s.io', docs: 'https://docs.k3s.io',
    source: 'https://github.com/k3s-io/k3s',
    license: ['Apache-2.0', 'https://github.com/k3s-io/k3s/blob/main/LICENSE'],
    plugin: 'k3s',
    updates: 'Pinned to the same K3s release as the server; the K3s page says when a newer stable release exists.',
    sets: ['Installs the pinned K3s agent and joins it to your server with the join token from the vault.',
      'Placement avoids the nodes that already run this cluster.',
      'It appears on the K3s page as a node.'],
  },
  'apt-cacher-ng': {
    summary: 'A package cache so each Debian or Ubuntu update downloads once.',
    description: 'apt-cacher-ng keeps a copy of every package your guests download, so an update run fetches each package from the internet once instead of once per guest. HyperProx points Updates at it by itself.',
    website: 'https://www.unix-ag.uni-kl.de/~bloch/acng/', docs: 'https://www.unix-ag.uni-kl.de/~bloch/acng/html/index.html',
    source: 'https://salsa.debian.org/blade/apt-cacher-ng',
    license: ['LicenseRef-apt-cacher-ng', 'https://salsa.debian.org/blade/apt-cacher-ng/-/blob/master/COPYING'],
    plugin: 'apt-cacher-ng',
    updates: 'Installed from Debian 13’s own archive, so Updates (apt) keeps it current.',
    sets: ['Installs apt-cacher-ng from Debian’s own archive.',
      'Gives the cache a disk of its own, left out of backups because everything on it can be downloaded again.',
      'Listens on its own LAN address only, for the networks you list; refuses to install on a public address.',
      'Updates uses it for Debian and Ubuntu packages only, and skips it when it is down or sick.'],
    note: 'It cannot cache HTTPS repositories such as Docker’s.',
  },
  'static-site': {
    summary: 'nginx serving plain HTML, CSS and JavaScript, optionally from a Git repository.',
    description: 'A static site is just files on a web server: a project page, a portfolio or a docs site. Installed through the New website wizard, which also makes the DNS record, proxy host and certificate.',
    website: 'https://nginx.org', docs: 'https://nginx.org/en/docs/',
    source: 'https://github.com/nginx/nginx',
    license: ['BSD-2-Clause', 'https://github.com/nginx/nginx/blob/master/LICENSE'],
    plugin: null,
    updates: 'nginx comes from Debian’s archive, so Updates (apt) keeps it current. Your files change by git pull (site-pull) or by you.',
    sets: ['Installs nginx serving /var/www/site, with gzip and security headers on; assets are cached 30 days, HTML never.',
      'If you give a public https Git repository, pulls it now and on the interval you set.',
      'Through the wizard, also makes the DNS record, proxy host and certificate and checks the public address; metrics read its access log.',
      'A backup job and a plug-in panel are not automatic yet.'],
  },
  wordpress: {
    summary: 'A website or blog: WordPress on nginx and PHP, with its own database.',
    description: 'WordPress is the most widely used way to run a website or blog. HyperProx installs it hardened, with its own MariaDB, WP-CLI and an optional Redis cache.',
    website: 'https://wordpress.org', docs: 'https://wordpress.org/documentation/',
    source: 'https://github.com/WordPress/WordPress',
    license: ['GPL-2.0-or-later', 'https://github.com/WordPress/WordPress/blob/master/license.txt'],
    plugin: null,
    updates: 'Minor WordPress core releases update themselves; nginx, PHP and MariaDB come from Debian’s archive, so Updates (apt) keeps them current. Plug-in and theme file editing is turned off.',
    sets: ['Installs nginx, PHP-FPM, MariaDB (on localhost only) and WP-CLI, and an optional Redis object cache.',
      'Hardens it: file editing off, salts generated, XML-RPC blocked, PHP cannot run from uploads.',
      'Creates the admin you name; its password and the database password are generated and kept in one vault item.',
      'Through the wizard, makes the DNS record, proxy host and certificate. A backup job and a plug-in panel are not automatic yet.'],
  },
  ghost: {
    summary: 'A blog and newsletter, with its own MySQL.',
    description: 'Ghost is a publishing platform for blogs and paid newsletters. HyperProx installs it with its own MySQL 8 in Docker behind nginx, and sets the owner and site title.',
    website: 'https://ghost.org', docs: 'https://ghost.org/docs/',
    source: 'https://github.com/TryGhost/Ghost',
    license: ['MIT', 'https://github.com/TryGhost/Ghost/blob/main/LICENSE'],
    plugin: null,
    updates: 'Pinned by tag and digest, Ghost and MySQL, in /opt/ghost/docker-compose.yml; an upgrade is a changed tag and digest, then docker compose up -d.',
    sets: ['Runs a pinned Ghost and MySQL 8 in Docker; Ghost listens on loopback and the container’s nginx serves it on port 80.',
      'Makes the owner for you; the password, the database passwords and HyperProx’s Admin API key are kept in one vault item. The database passwords are root-only files read as Docker secrets.',
      'Through the wizard, makes the DNS record, proxy host and certificate. Mail is optional (no SMTP means no invites, resets or newsletters). A backup job and a plug-in panel are not automatic yet.'],
  },
}

// ── What every install does, worked out from the recipe ──────────────────────

const mb = (n: number) => (n >= 1024 && n % 1024 === 0 ? `${n / 1024} GB` : `${n} MB`)
const cores = (n: number) => `${n} ${n === 1 ? 'core' : 'cores'}`

/** The lines every install shares, taken from the recipe's own fields. Each mirrors what lib/catalogue-installer.ts does. */
export function derivedSetup(r: CatalogueRecipe): string[] {
  const out: string[] = []
  if (r.install.kind === 'vm') {
    out.push(`Makes a virtual machine (${cores(r.defaults.cores)}, ${mb(r.defaults.memoryMb)} RAM, ${r.defaults.diskGb} GB disk) on the node you choose. It starts on boot.`)
  } else {
    out.push(`Makes an unprivileged container (${cores(r.defaults.cores)}, ${mb(r.defaults.memoryMb)} RAM, ${r.defaults.diskGb} GB disk${r.defaults.swapMb ? `, ${r.defaults.swapMb} MB swap` : ''}) on the node you choose, numbered for you. It starts on boot.`)
    if (r.needsDocker) out.push(`Installs Docker in it${r.install.kind === 'compose' ? ` and runs the app from ${r.install.kind === 'compose' ? r.install.dir : ''}/docker-compose.yml` : ''}.`)
  }
  out.push(`Waits for the app to answer on port ${r.port} before it says the install is done.`)
  switch (r.firstRun.kind) {
    case 'env-admin':
      out.push(r.firstRun.secrets?.length
        ? 'Generates the admin password and the database passwords, shows the admin one once and keeps them all in the vault.'
        : 'Generates the admin password (or token), shows it once and keeps it in the vault.')
      break
    case 'setup-url': out.push('The first sign-in is the app’s own setup page, where you create the account; HyperProx stores no login.'); break
    default: break
  }
  if (r.satisfies?.kind === 'plugin') out.push(`Fills in the ${r.satisfies.id} plug-in’s address for you.`)
  if (r.satisfies?.kind === 'credential') out.push(`Saves its address as the ${r.satisfies.id} address HyperProx uses.`)
  if (r.registersProxy) out.push('Adds it to the Proxy page as a managed proxy.')
  if (r.category === 'web' || r.category === 'network' || r.publishable) out.push('Optionally makes a public name: a DNS record, a proxy host and a certificate, with the same helpers as the Websites wizard.')
  else out.push('Gives no public name; to publish it, add a proxy host on the Proxy page yourself.')
  if (r.wantsGpu || r.needsGpu) out.push('Uses a graphics card on the node when there is one.')
  return out
}

export function buildInfo(r: CatalogueRecipe): CatalogueInfo | undefined {
  const s = INFO_SOURCE[r.id]
  if (!s) return undefined
  return {
    summary: s.summary,
    description: s.description,
    links: { website: s.website, docs: s.docs, source: s.source, license: { spdx: s.license[0], url: s.license[1] } },
    requirements: {
      cores: r.defaults.cores, memoryMb: r.defaults.memoryMb, diskGb: r.defaults.diskGb, minimum: r.minimum,
      note: s.note ?? null,
    },
    whatHyperProxSetsUp: [...derivedSetup(r), ...s.sets],
    plugin: s.plugin,
    updates: s.updates,
  }
}

// ── docs/catalogue.md and the website read the same data ─────────────────────

export const DOCS_START = '<!-- catalogue-apps:start (generated by apps/api/scripts/gen-catalogue-docs.ts from lib/catalogue-info.ts: edit that, not this block) -->'
export const DOCS_END = '<!-- catalogue-apps:end -->'

const sizeLine = (r: { cores: number; memoryMb: number; diskGb: number }) => `${cores(r.cores)} · ${mb(r.memoryMb)} RAM · ${r.diskGb} GB disk`

/** The "Every app" section of docs/catalogue.md, between DOCS_START and DOCS_END. */
export function renderCatalogueDocs(recipes: CatalogueRecipe[], labels: Record<string, string>): string {
  const out: string[] = [DOCS_START, '', '## Every app', '',
    'Each app below lists the same things the Catalogue drawer and its page on hyperprox.dev show: what it is, its official links and licence, the size a fresh install gets, what HyperProx sets up, its plug-in and how it is kept up to date. Links are the projects’ own.', '']
  for (const r of recipes) {
    const i = r.info
    if (!i) continue
    out.push(`### ${r.name}`, '', `*${labels[r.category] ?? r.category}* · \`${r.id}\``, '', `**${i.summary}**`, '', i.description, '',
      `- **Links:** [Website](${i.links.website}) · [Docs](${i.links.docs})${i.links.source ? ` · [Source](${i.links.source})` : ''}`,
      `- **Licence:** [${i.links.license.spdx}](${i.links.license.url})`,
      `- **Requirements:** a fresh install gets ${sizeLine(i.requirements)}; the wizard warns below ${sizeLine(i.requirements.minimum)}.${i.requirements.note ? ` ${i.requirements.note}` : ''}`,
      `- **Plug-in:** ${i.plugin ? `\`${i.plugin}\` (Plug-ins → ${i.plugin})` : 'none'}`,
      `- **Updates:** ${i.updates}`, '', '**What HyperProx sets up**', '', ...i.whatHyperProxSetsUp.map(l => `- ${l}`), '')
  }
  out.push(DOCS_END)
  return out.join('\n')
}
