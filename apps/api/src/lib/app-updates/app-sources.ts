// =============================================================================
//  HyperProx — App updates: which apps, and where their notes come from
//
//  The apps that run as services of a Docker Compose project and can be updated one at a time, each with the image it
//  runs and the GitHub project whose releases are both "what is the newest version" and "what changed". Adding an app is
//  adding a row here: the provider (compose-app.ts) does the rest.
//
//  The image is matched by its path without the registry, so `lscr.io/linuxserver/sonarr` and `linuxserver/sonarr` are
//  the same app.
// =============================================================================

import type { ComposeAppDef } from './compose-app'

/** The Arr Stack plug-in's services. Tunarr has its own provider (lib/arr-tunarr). */
export const ARRSTACK_APP: ComposeAppDef = {
  id: 'arrstack', name: 'Arr Stack',
  services: [
    { label: 'Sonarr', image: 'linuxserver/sonarr', repo: 'Sonarr/Sonarr', http: { port: 8989, path: '/ping' } },
    { label: 'Radarr', image: 'linuxserver/radarr', repo: 'Radarr/Radarr', http: { port: 7878, path: '/ping' } },
    { label: 'Prowlarr', image: 'linuxserver/prowlarr', repo: 'Prowlarr/Prowlarr', http: { port: 9696, path: '/ping' } },
    { label: 'Lidarr', image: 'linuxserver/lidarr', repo: 'Lidarr/Lidarr', http: { port: 8686, path: '/ping' } },
    { label: 'qBittorrent', image: 'linuxserver/qbittorrent', repo: 'qbittorrent/qBittorrent', http: { port: 8080, path: '/' } },
    { label: 'gluetun', image: 'qmcgaw/gluetun', repo: 'passteque/gluetun', dependents: true },
    { label: 'Seerr', image: 'seerr/seerr', repo: 'seerr-team/seerr', http: { port: 5055, path: '/api/v1/status' } },
    { label: 'FlareSolverr', image: 'flaresolverr/flaresolverr', repo: 'FlareSolverr/FlareSolverr', http: { port: 8191, path: '/' } },
  ],
}

/** Immich: the server and its machine learning move together. */
export const IMMICH_APP: ComposeAppDef = {
  id: 'immich', name: 'Immich',
  services: [{ label: 'Immich', image: 'immich-app/immich-server', repo: 'immich-app/immich', lockstep: ['immich-app/immich-machine-learning'], http: { port: 2283, path: '/api/server/ping' } }],
}

export const OPENWEBUI_APP: ComposeAppDef = {
  id: 'open-webui', name: 'Open WebUI',
  services: [{ label: 'Open WebUI', image: 'open-webui/open-webui', repo: 'open-webui/open-webui', http: { port: 8080, path: '/health' } }],
}

/** Unmanic workers. Started with `docker run` on this cluster, so each shows its version and notes and says why it is not one click. */
export const UNMANIC_APP: ComposeAppDef = {
  id: 'unmanic', name: 'Unmanic',
  services: [{ label: 'Unmanic', image: 'josh5/unmanic', repo: 'Unmanic/Unmanic', http: { port: 8888, path: '/' } }],
}
