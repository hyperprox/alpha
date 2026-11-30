# HyperProx — Roadmap

> *"Your Proxmox infrastructure, hypercharged."*
>
> [hyperprox.dev](https://hyperprox.dev) · every feature comes from real operational pain running a real 5-node Proxmox homelab.

---

This file says what HyperProx does today, what is partly built, and what comes next. Everything under
**Where it is today** is in the code on `main`. The version in the repository is `0.2.0-alpha`, and there
are no published releases yet (the first beta, v0.9.0, is listed under Next).

For how HyperProx compares with other tools, with a source for every cell, see
[docs/comparison.md](docs/comparison.md).

## Why it is built this way

Each part of HyperProx was written after hitting the problem on a live cluster, not from reading the
Proxmox feature list. The recurring shape: **the platform reports success while the thing it exists to do
is broken.** A guest runs without its GPU. An HA rule is satisfied by leaving a service on the wrong node. A
daemon is "outdated" with no sign that restarting it takes data offline.

HyperProx earns its place by showing the consequence before the action, and by checking the outcome rather
than the component's own status line. That is why almost every change in it is a preview first, is refused
if something changed since the preview, and is read back afterwards.

---

## Where it is today

### Clusters

- **Home cluster** through the Proxmox API. First-run setup signs in once, creates HyperProx's own API
  token and a read-only one for the metrics exporter, and never stores the password.
- **Command center**: any number of remote Proxmox servers or clusters beside the home one, reached over
  Tailscale, WireGuard or any routable address. A remote is never joined to your cluster.
- Each cluster is a panel: nodes, quorum, guests, CPU, memory, storage, a row for each NAS, a row for every
  GPU, the last backup, and one **Needs attention** list across all clusters.
- On a remote: start, stop, shut down, restart, snapshot, back up now, edit settings and delete guests,
  each read back from Proxmox.
- **Adding a server** checks its certificate and node host keys by itself over a private link (Tailscale
  or WireGuard), or asks you to compare a fingerprint once. Its token and logins live in the vault.
- **Hardware scan** per cluster, with `vainfo` where a node login allows it.
- **Monitoring on a remote**: node_exporter on the private link only, plus AMD and Intel GPU figures.
  Removal puts everything back.
- **Send files**: copy folders between or within clusters, node to node with rsync, add-only, every file
  checked by size and checksum. Plex on the other side is asked to rescan. This is a first version and has
  not yet been tried against real servers.

### Guests & HA

- Every VM and container in one list with power actions, snapshots and migration within a cluster.
- Create a container from any template or a VM from any ISO on any node. Delete is confirmed on the page.
- **Templates** (`lib/templates`, 2026-11-30): browse and download container templates and ISO images (by address, with a checksum), turn a stopped VM into a template, clone it (linked or full), build a cloud-init template from an official Debian or Ubuntu image, and create containers and VMs from any template with a checked plan, a suggested node, ID and address, a login kept in the vault, and optional HA and backup job.
- **Guest config editor** (`lib/guest-config`): cores, memory, swap, start-up order, tags, DNS, network
  cards, disks and mount points. Each change is previewed, refused if the guest changed meanwhile, and
  read back.
  - `shared=1` on a bind mount is offered only after HyperProx has checked the path exists on every node.
  - Changes that land in `[pve:pending]` say "applies on next restart", list the keys, and offer the
    restart.
  - Raw `lxc.*` device lines are written only with extra checks. Unknown and raw keys are counted before
    and after every write, so a save cannot silently drop one.
  - History of every change, one-click revert, and passwords and keys masked in the history.
- **GPUs and devices**: give a container a GPU, switch its GPU access off and on, and **Portable GPU** so a
  container picks up whichever node's GPU it lands on. Each node lists its GPUs, USB, serial and PCI devices
  and who uses them.
- **GPU watch**: after an HA move, HyperProx checks that a GPU container still has its GPU and says so
  through your notification channels.
- **High availability** (`lib/ha`), in plain words:
  - Protect a guest, give it a home ("prefer this node" or "only this node"; the strict choice is red and
    needs a second confirmation), and keep guests apart or together.
  - Proxmox's rule conflicts (a weighted node-affinity rule with a resource-affinity rule) are caught
    before Proxmox refuses them.
  - Keep-apart rules show their headroom: how many nodes are left once the guests are placed.
  - Guests with no home, guests not protected, and guests that need one node's hardware are listed.
  - Where each guest would go if its node failed, and a grid of which nodes it can migrate to and why not.
  - Maintenance mode for a node.
  - Every change is previewed, refused without quorum or if HA changed since the preview, and is confirmed
    on the page.

### Storage & Ceph

- **Storage**: every storage on every node, including NFS and CIFS, Ceph health, OSDs with latency, pools,
  and each guest's disks.
- **NAS rows** on Command center panels: Proxmox NFS and CIFS storages, plus network mounts Proxmox does not
  list (read through node_exporter), grouped per NAS server with shared volumes counted once.
- **Space tab** (`lib/space`): explains where storage space went: release progress, recycle bins, limits, a projection and
  recent activity, with snapshots counted per disk image.
- **Ceph safety in Updates**: before restarting an OSD or rebooting a node, HyperProx asks Ceph whether it
  is safe to stop and checks every pool's copies. A step that would take data offline (for example a pool
  with one copy on that node) is skipped and says what would have gone offline. OSDs restart one at a time
  with `noout` set. Ceph packages are levelled to one version across nodes, and a node update never pulls
  Ceph forward by itself.

### Network

- **Reverse proxy** (`lib/proxy/providers`): Nginx Proxy Manager, Traefik, Caddy, HAProxy and Pangolin,
  several at once in one table. Each proxy is one you run or one HyperProx installed. Every change is
  previewed and read back; hosts other tools made are read-only.
- **DNS**: GoDaddy and Cloudflare (`lib/cloudflare-client.ts`). Records, guided creation, domain expiry, A
  records that differ from your WAN IP flagged, and DDNS.
- **Certificates** (`lib/certs`): probes every endpoint like a client, issues and renews over ACME DNS-01
  through GoDaddy or Cloudflare, delivers into guests or HyperProx's own nginx, and checks each delivery by fingerprint.
- **VPN and remote access**: installs and manages Tailscale and NetBird on nodes, containers and VMs, and
  adopts clients it did not install. WireGuard servers in a container, phones and laptops by QR code, and
  WireGuard peers on a MikroTik router.
- **The Deck**: SSH in the browser to every guest and to hosts you add, with tmux sessions that survive
  closing the tab, tabs, splits, grids, saved layouts and pinned host keys.

### Apps & Plug-ins

- **Catalogue** (`lib/catalogue.ts`): 36 recipes: 33 apps on the Catalogue page (reverse proxies Nginx Proxy Manager,
  NGINX, Caddy, Envoy and HAProxy; Ollama, Tautulli, Proxmox Backup Server, Arr Stack, Nextcloud, Jellyfin, Vaultwarden, Gitea,
  Uptime Kuma, Homepage, Grafana, Immich, Open WebUI, Home Assistant, LLDAP, Authelia, Authentik, Plex, Unmanic and its worker, Tdarr and its node, Pi-hole, AdGuard Home,
  3proxy, a package cache, K3s and a K3s agent), and three website recipes (Static site, WordPress, Ghost)
  used by the Websites section. A wizard picks resources,
  recommends a node from live capacity, sets ID, hostname and address, and shows the exact plan. A failed
  install can remove only the container it made. An app already running on the cluster is found by a
  read-only probe of each proxy target and web-serving container (`lib/catalogue-detect.ts`) and shown
  with where it runs; Install becomes Install another, which asks first.
- **Websites** (`/sites`, `lib/sites.ts`): its own section in the rail, with Sites, New website, Add existing
  and Metrics tabs. New website is a wizard for a static site or WordPress that also makes the DNS record,
  proxy host and certificate and checks the public address, with a clean-up of only what a failed run made;
  then open, one-time WordPress admin sign-in, reveal password, pull now and health.
- **People, bots and probes** (2026-11-11/12): the Metrics tab counts people apart from bots and scanners (a
  person is a visitor that behaves like a browser: a page plus its assets), keeps unconfirmed visitors
  separate, and has a **Security** card for probes. HyperProx's own checks are recognised by both their
  `HyperProx-…` User-Agent and their source address, so a scanner cannot borrow the name. LiteSpeed and
  CyberPanel sites are supported read-only, with unique visitors approximated when LiteSpeed logs the proxy's
  address. The dashboard's Websites row shows the same counts.
- **Site metrics** (`lib/site-metrics`): privacy-friendly analytics read from each site's own nginx access log
  (and, read-only, from LiteSpeed and CyberPanel sites, with visitors approximated) every 5 minutes (no scripts, no cookies, addresses never stored; visitors counted with a salted hash whose
  key changes daily), the public check and certificate days, container gauges, a read-only WordPress check,
  alerts (down, server errors, certificate, traffic spike), a Websites panel on Monitoring, Prometheus gauges
  and a Grafana dashboard. **Add existing** lists the websites HyperProx finds (proxy hosts matched to their
  guests, and containers serving on 80/443), with each one's access log, log format and kind read from inside
  the container (`lib/site-metrics/discovery.ts`), and adopts the one picked read-only, with an optional,
  previewed and re-confirmed change to its nginx log format for response times.
- **AI assistant** (`lib/ai`): answers questions about one cluster or all of them, with each fact labelled
  by cluster. Plain-language deploys of Nextcloud, Jellyfin, Gitea, Uptime Kuma and Homepage run end to
  end on the home cluster: container, service, proxy host, DNS record and certificate. A static site (its
  starter page) is offered to it too and goes through the same steps. On any cluster it can
  prepare guest power, snapshot, back up now, delete, monitoring and copies; nothing runs until you confirm,
  with the same role and confirmation checks as by hand. It also reads every QNAP NAS, network storage, the
  alerts Prometheus has firing, notification channels, every Home Assistant house by room, the websites
  HyperProx made, and the plug-in pages' figures, and answers the common questions about them by code. It
  plans a new website through the New website wizard's own code (reviewed and installed in the wizard),
  and prepares a static site's pull now and a NAS disk's quick SMART test. Visitor figures wait for the
  site-metrics module: until it is added the assistant says they are not collected. Providers: Anthropic,
  OpenAI-compatible, Ollama. The **AI operator** adds a ladder (a local model first, then Haiku, Sonnet and Opus) with a
  monthly spend cap, a side panel on every page, a handbook of playbooks and read-only live readings of the cluster, Arr Stack, Unmanic, Plex and Live TV.
- **Plug-ins** (`apps/api/src/plugins`): among them: Arr Stack, Jellyfin, LLDAP, Authelia, Authentik, Home Assistant, Plex, Unmanic, MikroTik, ASUS routers,
  MeshCentral, QNAP, Proxmox Backup Server, Nextcloud, Homepage, HAProxy, NGINX, Caddy, Envoy, Pi-hole,
  AdGuard Home, 3proxy, K3s, a package cache, Immich, Open WebUI and Ollama. Each has a visual page that follows the theme, with the old tables
  under **Details**. Plug-ins never read a credential: HyperProx makes their HTTP calls. **Scan for
  services** finds known apps on running guests.
- **Arr Stack recipe** (`lib/arr`, 2026-11-12): a component picker in the wizard (Sonarr, Radarr, Prowlarr and
  qBittorrent ticked to start; SABnzbd, Bazarr, Lidarr, Seerr and FlareSolverr optional; qBittorrent can go
  through a VPN with Gluetun). One user and group and a `/data` layout that allows hardlinks, every app wired to
  the others at install, and every login kept in the vault.
- **Jellyfin**: the recipe ends with working libraries (the Media folders step mounts the folders you pick and creates a
  library for each, with a generated administrator kept in the vault), and a Jellyfin plug-in shows what is playing and the
  library. In progress: hardware transcoding through a shared graphics card.
- **Arr Stack Remove options**: **Remove…** on every queue item with three plain choices: get a new copy, stop looking, or just
  remove the download.
- **Arr Stack VPN switcher**: pick a server by measured latency, or switch provider, with an automatic put-back if the new
  one does not work.
- **Plex** (2026-11-12): works from Plex alone, with Tautulli optional. **Sign in with Plex** uses a PIN code
  and stores only the server's own token in the vault. The page updates live, and covers come through a
  signed-in image proxy so the token never reaches the browser. **Clear-out** lists what nobody watches, with
  keep rules. **Library** removes shows, seasons, episodes and films through Sonarr or Radarr (or through Plex
  when none manages the item), after a preview, with a warning for someone's next-up episode, a refusal while
  it is streaming and an in-page confirmation. An optional message when something new is added.
- **Proxmox Backup Server** (`lib/pbs`, 2026-11-12): a plug-in, and a catalogue recipe that puts the datastore
  on a NAS over NFS (recommended) or on a local disk. The plug-in is read-only by default and pins the
  server's certificate. **Add a backup server** by signing in once: HyperProx makes its own read-only token and
  drops the password. It shows datastores, stale guests and job health, with an optional **Verify now**.
  **Backup management** is opt-in (delete, prune, clean up) with its own token; protected snapshots are never
  touched.
- **Home Assistant control** (`lib/ha-control`): more than one house, devices as tiles by room, read-back
  after every action, and an audit entry for each. Locks, alarm panels, sirens and other security devices
  need the admin role and a confirm step where you type the device name.
- **QNAP** (`lib/qnap`): each NAS's bays with SMART, volumes, shares, temperatures, fans and firmware; quick
  SMART test; restart and shut down behind the confirm step; alerts; and a NAS on a remote cluster's LAN read
  through one of that cluster's nodes.

- **MikroTik changes with a safety net** (`lib/mikrotik-change`): fixed DHCP addresses, port forwards and a
  per-device internet block, each shown as a plan in words first. The router's settings are saved, and a scheduler
  entry on the router undoes the change by itself after 90 seconds unless HyperProx confirms it. A change that would
  cut HyperProx off is refused, and a history keeps an Undo for each change. ASUS routers (Asuswrt and Merlin)
  and their AiMesh nodes are managed from the ASUS plug-in.
- **Load balancing** (`lib/placement`): how evenly the nodes are loaded, a plan of the fewest moves, and a move on request,
  with HA left to Proxmox's own scheduler when its auto-rebalance is on.

### Monitoring & Alerts

- Bundled Prometheus and Grafana with HyperProx dashboards, a plug-ins dashboard, and the node list kept up
  to date by itself.
- The installer and **Settings → Setup checklist** ask plain questions and do the node work: node_exporter,
  CPU power counters, GPU exporters, and built-in graphics for containers. They only add packages.
- Alert rules for nodes, CPU, memory, disk, Ceph, GPUs and hardware (`config/prometheus/rules/cluster.yml`):
  GPUNotResponding, GPUHot, CPUHot, FanStuckAtMax, MonitoringTargetDown (a stopped graphics card, a hot CPU or GPU, a fan stuck at full speed).
- **Alerts are forwarded** (`lib/alerts/forwarder.ts`): one message when an alert starts, one when it clears,
  and one warning if Prometheus stops answering.
- **Websites** (`lib/site-metrics`): every site in the Websites section is checked every 5 minutes, with its traffic,
  errors, p95 and certificate on the Monitoring page and in Grafana, and its alerts in the same feed.
- **Notifications** (`lib/notify`): Discord, Slack, Teams, ntfy, Gotify, Telegram and generic webhooks, with
  severity filters, quiet hours and a test button.

### Updates

- Pending packages and kernel pins on every node and guest, on every cluster (`lib/updates`).
- A full update round: preflight checks, guests in batches with a snapshot first, Ceph levelled, then nodes
  one at a time with HA maintenance mode and `noout` around a reboot. It stops at the first failure.
- A policy file (`config/updates.yaml`) with per-cluster sections. Without it you get dry runs only. A node
  with held packages or a pinned kernel gets `apt-get upgrade`, never `dist-upgrade`, unless the policy
  names it.
- On a remote: apt's own simulation as the preview, an in-page confirmation to apply, every package read back,
  and no automatic reboot.
- A daily read-only check of every cluster, with one notification when something new needs updating.
- **App updates** for software outside apt and Docker, contributed by plug-ins. MeshCentral (npm installs)
  is bundled, and Tunarr is listed when it runs in Docker. Every node, package, guest, compose project and app
  is a row you can tick or update on its own, and a node that holds or pins its kernel never gets a kernel or
  `dist-upgrade` that way.
- **App updates for more apps** (`lib/app-updates`): Plex, Jellyfin, Nextcloud, Ollama, Immich, Open WebUI, Unmanic and the Arr
  Stack join MeshCentral. Each plug-in has an **Updates** card, every update shows its changelog, an app in the Catalogue
  drawer has a one-click **Update to <version>**, and **Update all** takes them one at a time.
- **Install updates automatically** (every morning at 08:00) and **Automatic reboots** in a window you choose
  (both off until you turn them on), with Ceph and HA gates before any reboot.
- **HyperProx updates itself** from Updates → HyperProx, with a rollback if the install fails.
- A run is one table, a row per machine and a column per stage, with the live output beneath it; a package
  cache (from the Catalogue) makes each download happen once for all guests.

### Security & Vault

- A built-in Vaultwarden is the only sign-in: email, master password and two-factor code. The API does not
  start without it.
- **Single sign-on**: OIDC and LDAP sign-in with groups mapped to roles, never unlocking the vault, with LLDAP, Authelia and
  Authentik plug-ins and Catalogue recipes ([docs/features/sso.md](docs/features/sso.md)).
- **Security review**: an in-house review of the API, the vault gate and the installer, with its findings fixed (guest
  creation and snapshot discard and rollback confirmed on the page, the plan runner closed to API tokens, dependency updates).
- **Continuous integration**: a GitLab pipeline runs type checks, the API, web app and setup tests and the build on every
  push, with a nightly fresh-install job (`.gitlab-ci.yml`).
- **The installer does the first chores**: on a fresh install the node login and the node host keys are set up automatically.
- Locked after a reboot, auto-lock after idle time, secrets in memory only, and a small keyholder so a
  deploy does not lock you out.
- Four roles from the vault's organization: owner, admin, operator, viewer.
- Dangerous actions (destroying a guest, catalogue installs, remote cluster changes, and more) are confirmed on
  the page: you see what will happen and press Confirm. The master password is asked again only to reveal a
  stored secret, to change who can sign in or what they may do, and to hand out a way in (network access keys,
  device approval, a site's admin login, trusting host keys).
- API tokens with a role, stored as a hash, that stop working while locked and can never read secrets.
- Secrets page: reveal, send as a one-view link, or generate and store a password.
- Node host keys and remote certificates are verified automatically where HyperProx has evidence, and
  compared by hand only where it has none.
- Actions are written to an audit log.
- Only nginx listens on the network; everything else is bound to loopback.

### Interface

- A redesigned interface with a grouped side rail, a **Find anything** box, and Auto, Light and Dark themes.
- A dashboard built for a glance (condensed 2026-11-12): one status header with a verdict in words, storage
  and what is happening now, a chip for each plug-in (Active, Needs attention or Not set up) and a Websites row (sites
  up, people today, bots apart, certificate and alert pills). Dials, GPU, network, bandwidth, Ceph and HA are
  folded under **More detail**; the node tiles moved to Infrastructure.
- Works on a phone and installs as an app.

---

## In progress / partly built

### Network storage health

Born from an offline CIFS/NFS mount that silently caused 10-second node_exporter scrape timeouts and false
NodeDown alerts with no obvious cause.

**Built:** the Storage page lists NFS and CIFS storages on every node, and the Command center shows each NAS
with how full it is, including mounts Proxmox does not list.

**Not built:**
- A per-node mount status (online, unreachable, degraded) with a "last seen online" time.
- Named alerts ("NAS-Storage (CIFS) unreachable on node1"), not just NodeDown, cleared when the mount
  returns.
- Root-cause correlation: when a node's scrape is slow or failing, check that node for offline mounts and
  show it as the likely cause.
- AI assistant awareness of the same (today it reads the usage the Command center shows, not mount status).

### Ceph: measurement, not just status

The stock Ceph panel answers "is it green". The questions that cost time are "what changed", "what is slow",
and "what is unsafe to touch".

**Built:** restart and reboot safety inside Updates (see above), Ceph packages levelled across nodes in an
update round, and OSD latency on the Storage page.

**Not built:**
- **Outdated daemon detection, done properly.** A daemon is outdated when the installed package on its node
  is newer than the running daemon. Show it per daemon, grouped by node, with both versions side by side.
- **A version-skew view**, called out loudly. A split-version cluster reports healthy and is not a state to
  sit in.
- **"Upgrade Ceph" as its own cluster-level action**, outside a full update round: installed, available and
  running versions per node first; `--only-upgrade` on the Ceph packages; packages first and restarts
  second as separate gated steps; and the package cache cleaned so a small root filesystem does not push a
  monitor under its free-space threshold mid-upgrade.
- **A guided rolling restart on its own**: mon, mgr, osd, mds in order, one daemon at a time, `noout` set
  and cleared, a health gate between steps. Where a pool has no replicas, smallest OSD first, and each step
  says what goes offline in gigabytes and percent of the pool.
- **Slow-op history**: which OSDs, since when, on which device, and whether it is getting worse.
- **Per-OSD benchmarks** stored over time, so a slow OSD shows as a trend against its peers.
- **Pool detail**: PG count and whether autoscale agrees, per-pool IOPS and throughput, and a projected full
  date.
- **Device health** (SMART, power-on hours, unsafe shutdowns, reallocated sectors) next to the OSD it
  backs.
- **Single-failure-domain statements**: all of a pool's OSDs on one node, or a `size=1` pool, shown once as
  an accepted risk with its blast radius instead of a health warning people learn to ignore.

### More on remote clusters

**Built:** see Clusters above. **Not built:** high availability and GPU sharing on a remote (labelled "home
cluster only" in the interface), Proxmox figures in Grafana for a remote (its own PVE exporter), Sync and
Move in Send files, and editing guest settings or deploying a service from the AI assistant.

### Home Assistant

**Built:** see Apps & Plug-ins above. **Not built:** locks and alarm panels that need a code, live state over
Home Assistant's WebSocket instead of refreshing every few seconds, and control from the AI assistant (it reads
every house, room by room, and on purpose switches nothing).

### MeshCentral

**Built:** the plug-in finds MeshCentral npm installs in guests and updates them through Updates.
**Not built:** it holds no MeshCentral login, so it shows no devices and offers no remote desktop.

### Backups

**Built:** the last backup per cluster on the Command center, back up now on any cluster, the assistant
answering questions about backup runs, and the Proxmox Backup Server plug-in (see Apps & Plug-ins).
**Not built:** automatic restore tests, restoring from the plug-in, and creating or editing backup jobs.

### Audit and access control

**Built:** actions are written to an audit log, a read-only page shows the last 200 rows (Settings, Audit log, for
owners and admins), and four roles apply to everything. **Not built:** a timeline that joins it with the vault's event log, roles scoped to a cluster, node or
guest, and temporary users.

### Smart suggestions

**Built, as separate pieces:** A records that differ from the WAN IP are flagged with a one-click DDNS
update, a certificate whose check turns bad (or good again) is notified, Prometheus's node list follows nodes joining, and the
Needs attention list collects problems. **Not built:** one engine that connects these, such as "a new proxy
host has no DNS record, create one?". Every suggestion would still need you to confirm it.

### Console

**Built:** a guest's **Console** tab opens an SSH pane in the Deck. **Not built:** a real console for guests
SSH cannot reach (see Next).

---

## Next

The test for this list: **an operator can run a normal week without opening the Proxmox web UI or an SSH
session.** Today consoles, templates, Ceph maintenance and backups still send you there. In rough order:

1. **The seven-point standard for every catalogue install.** An app is not installed until it has:
   1. a web address, a proxy host and a certificate;
   2. its login in the vault;
   3. a backup (added to a backup job, or a new one, in the mode that suits the guest);
   4. monitoring with alerts;
   5. a place under the update policy;
   6. a plug-in panel, connected automatically where a plug-in exists;
   7. for media apps, a connection to your media library.

   **Built** (`lib/catalogue-standard`): the install review lists the seven points with what the install will do
   about each; the backup, monitoring, update-policy and plug-in steps run as steps of the install and each can be
   switched off in the review; and an installed app's Catalogue drawer shows each point as holding or missing with a
   **Set this up** button, so apps installed earlier can be brought up to the standard. Monitoring is a one-minute check
   of the app with the `CatalogueAppDown` alert. A point that cannot apply to a recipe says why (a proxy has no page to put
   behind a proxy). An optional eighth line, **Accelerator**, shows whether a graphics device is attached to an app that can
   use one; it is never counted against an app.

   Also built: the first account of an app you make yourself on first open (Nextcloud, Gitea, Uptime Kuma, Tautulli, Nginx Proxy
   Manager) can be kept in the vault from the drawer; Nextcloud trusts its public name; the media folders you mount become root
   folders in the Arr Stack and external libraries in Immich, as well as Jellyfin's libraries; a per-node list of graphics with
   what already uses each card; and opt-in hardware transcoding (Intel or AMD, VAAPI) for Jellyfin. Tautulli running as a Home
   Assistant add-on is found through the Supervisor (read only).

   **Not built yet:** the address is a choice made in the install (it needs your domain), so it is never automatic; media
   folders do not yet create libraries in Plex, Unmanic or Tdarr; the graphics step is a list plus Jellyfin only (not yet Immich
   machine learning, Ollama, Open WebUI or NVIDIA for Jellyfin); and plain guests from base systems, TurnKey and your own
   templates still use the Templates create wizard, not the Catalogue wizard.
   The per-recipe table is in the audit report kept with the project notes.
2. **Beta release v0.9.0 and the repository rename**: the first numbered release, with checksum-verified builds
   (see Versioned releases below, item 9), and the project moving to its permanent name.
3. **MeshCentral remote desktop**: a catalogue recipe that installs MeshCentral, an adopt flow for an
   existing install, and its devices and remote desktop on the plug-in page.
4. **More plug-ins, requested by users**: UniFi, TrueNAS, Frigate, Zigbee2MQTT, OPNsense and pfSense, a Docker
   host, a UPS plug-in (NUT and apcupsd), and an Uptime Kuma page (it installs from the Catalogue today but has no
   plug-in; Jellyfin and Immich have one).
5. **Automatic restore tests for the Proxmox Backup Server plug-in.** The plug-in itself is built (datastore
   use, job history, stale guests, verify and opt-in cleanup). What is missing is the proof: restore a recent
   backup to a throwaway guest on a schedule, check it starts and holds data, then remove it. A backup nobody
   has restored is not known to work.
6. **Catalogue packs**: one install for a set of apps that belong together, each meeting the seven-point
   standard. Planned packs: family server, network, media automation (the Arr Stack recipe is the first piece of it), and home security with Frigate.
7. **Consoles: when SSH cannot reach.** The Deck reaches every guest over SSH, which is the path that is
   missing when you need a console most: a Windows VM, an appliance with no shell, a guest whose network is
   broken, a VM stuck at boot.
   - noVNC as a Deck pane type, beside SSH panes, with the same tabs, splits and layouts. Proxmox provides
     the console (`vncproxy` and `vncwebsocket`).
   - The stream relayed through the HyperProx API, never browser to Proxmox, so the browser never sees a
     Proxmox ticket and the console works wherever HyperProx is reachable.
   - termproxy for containers, through the same xterm.js terminal, so a container with no SSH or no network
     still gets a shell.
   - Offered automatically when an SSH pane cannot connect.
   - Send Ctrl-Alt-Del, paste as typed keystrokes, scale to pane, fullscreen.
8. **Ceph operations**: the unbuilt part of "Ceph: measurement, not just status" above.
9. **Versioned releases**: ~~installing whatever `main` is~~ done 2026-12-01: stable and beta install tagged
   releases (the tag's commit is read again at the remote and must be exactly the one confirmed), the developer
   "track main" channel is separate, and Updates → HyperProx can roll back to the previous build. Still to do:
   a checksum file (SHA-256 of the source archive and of each build) published with every release and checked
   before installing, and signed tags by default (signed-tag checking already exists for installs that configure
   trusted keys; see "Signed releases" in [RELEASING.md](RELEASING.md)). ~~Self-update~~ is done: see
   "Updating HyperProx" in [docs/install.md](docs/install.md). The design is in
   [docs/superpowers/specs/2026-10-06-installer-design.md](docs/superpowers/specs/2026-10-06-installer-design.md).
10. **Retake the screenshots**: the live demo at demo.hyperprox.dev is built; the dashboard pictures in the README still show the layout from before the 2026-11-12 condense.
11. **More integrations**:
    - DNS providers beyond GoDaddy and Cloudflare: Namecheap, Route 53, Porkbun, with a provider chosen per
      domain.
    - Email notifications.
    - ~~LDAP / Active Directory and OIDC / SSO sign-in~~ done 2026-11-30: see [docs/features/sso.md](docs/features/sso.md).

Also not built, and wanted:

- **Bulk clones and provisioning profiles**: many clones at once with a naming pattern and sequential addresses, and a named bundle of cores, memory, storage, network and features so "a standard Docker container here" stops being a checklist someone remembers.
- **Configuration export**: a point-in-time export of HyperProx's configuration, with secrets encrypted by a
  passphrase, that a fresh install can restore.
- **The rest of the vault design**: temporary users, owner recovery, and the audit timeline
  ([docs/superpowers/specs/2026-10-14-vault-gate-design.md](docs/superpowers/specs/2026-10-14-vault-gate-design.md)).
- The remote-cluster, Home Assistant and network-storage remainders listed under In progress.

---

## Later

Ideas, not plans. None of these has code today.

- **Cross-cluster live migration**: move guests between Proxmox clusters, with resource checks first,
  progress, and rollback.
- **ESXi import**: bring VMware workloads into Proxmox, with disk conversion and network mapping, for people
  leaving VMware.
- **XCP-ng**: manage Xen pools and VMs beside Proxmox.
- **Bare metal**: a Proxmox installer with HyperProx included, post-install bootstrap, adding nodes from the
  dashboard, and a major-version upgrade wizard.
- **OpenCode and Hermes Agent** as Catalogue recipes: coding and AI agents that run in their own container, with their model
  endpoint pointed at an Ollama the cluster already runs.
- **Security scanning**: known CVEs across nodes and guests, and guided Proxmox host hardening.

---

## Contributing

Bug reports, feature requests, and pull requests welcome via [GitHub Issues](https://github.com/hyperprox/hyperprox/issues).

---

## License

[AGPL v3](LICENSE) — free for personal and open-source use.  


---

<div align="center">
<a href="https://hyperprox.dev">hyperprox.dev</a> · built and run on a real 5-node Proxmox cluster, so every feature solves a real problem.
</div>
