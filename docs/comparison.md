# How HyperProx compares

Checked on **2026-11-30** (HyperProx's own column against the code on `main` the same day; the other
projects were last checked against their own documentation, sites, repositories or changelogs on 2026-11-11, and the two added on 2026-11-30, the Proxmox web
interface and Portainer, are described as of writing, from their documentation). Sources are listed under every product. Tools change quickly: if a cell is out of date, open an issue with a link and it
will be corrected.

**Key:** ✅ yes · ◐ partly (the note says which part) · — no · ? not confirmed either way

## The short version

- **HyperProx** looks after the layer around your Proxmox clusters: apps, proxy, DNS, certificates, alerts,
  updates, your router and the services you run. All of it sits behind a vault, and every change is a
  preview, a confirmation and a read-back.
- The **Proxmox web interface** is the tool for the hypervisor itself on one cluster (storage, Ceph, firewall,
  SDN, backups, restores, LDAP/OIDC). HyperProx sits on top of it and does not replace it.
- **Proxmox Datacenter Manager** and **PegaProx** are cluster managers. They go deeper on the hypervisor
  (cross-cluster migration, VMware import) and do not install or wire up apps.
- **Pulse** watches; **ProxMenux** and the **Helper-Scripts** set up one host; **Coolify**, **Dokploy**,
  **Runtipi** and **Portainer** deploy and manage containers; **Homepage** and **Homarr** show dashboards;
  **Cockpit** administers one Linux machine.

Many people run HyperProx next to one of these, not instead of it.

## Feature table

| | HyperProx | Proxmox web UI | PDM | PegaProx | ProxMenux | Pulse | Helper-Scripts | Coolify | Dokploy | Runtipi | Portainer | Homepage | Homarr | Cockpit |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Licence | AGPL-3.0 | AGPL-3.0 | AGPL-3.0 | AGPL-3.0 | GPL-3.0 | MIT (paid Pro tiers) | MIT | Apache-2.0 | Apache-2.0 + proprietary dir | GPL-3.0 | zlib (CE) + paid Business | GPL-3.0 | Apache-2.0 | LGPL-2.1+ |
| Proxmox guests: create, power, migrate | ✅ create, power, snapshot, migrate within a cluster, edit settings | ✅ everything, incl. templates, clones, cloud-init | ◐ power, migrate; create planned | ✅ incl. cross-cluster | ◐ creates VMs | — read-only | ◐ creates guests | — | — | — | — | — | — | — |
| Several clusters in one place | ✅ view and control (Command center) | — one cluster | ✅ | ✅ | — | ◐ view only | — | — | — | — | — | ◐ widgets | ? | — |
| Installs apps | ✅ 30 guided installs (about 25 apps, the rest workers and website kinds), a Home Assistant VM, and an AI wizard; the Arr stack wired together | — (container templates only) | — | ◐ cloud-init templates | ✅ | — | ✅ 700+ scripts | ✅ 360+ | ✅ 600+ | ✅ 266 | ✅ Docker app templates | — | — | — |
| Reverse proxy | ✅ NPM, Traefik, Caddy, HAProxy, Pangolin, NGINX in one table; installs NGINX, Caddy, Envoy, HAProxy | — | — | — | — | — | — | ✅ | ✅ | ✅ | — | — | — | — |
| Load balancing | ✅ evens out nodes on request, and HAProxy plug-in spreads traffic across guests | ◐ HA scheduler can rebalance | — | ✅ | — | — | — | — | — | — | — | — | — | — |
| DNS records | ✅ GoDaddy, Cloudflare | ◐ ACME DNS challenge for its own cert only | — | — | — | — | — | — | — | — | — | — | — | — |
| Certificates | ✅ issue, deploy, watch | ◐ ACME for its own nodes | ◐ own cert | ◐ own UI cert | — | ◐ expiry warnings | — | ✅ | ✅ | ✅ | — | — | — | — |
| Monitoring and alerts | ✅ Prometheus + Grafana, per-site traffic, hardware alerts (GPU not responding, hot CPU or GPU, stuck fan); Discord, Slack, Teams, ntfy, Gotify, Telegram, webhook | ◐ graphs and notification targets (incl. email, Gotify, webhook) | ◐ metrics; alerts planned | ✅ | ✅ | ✅ | — | ✅ | ✅ | ? | ◐ | ◐ status only | ◐ status only | ◐ metrics only |
| Updates for hosts and guests | ✅ policy file, holds and kernel pin respected, Ceph-safe, automatic install and reboots (opt-in), choose single guests, packages or apps; updates itself | ◐ apt per node | ✅ hosts | ◐ rolling host updates | ✅ | ◐ alerts | ◐ per script | ◐ OS checks | ? | ◐ per app | ◐ image updates | — | — | ◐ own host |
| Backups (PBS) | ✅ plug-in: datastores, stale guests, jobs, optional Verify; opt-in delete, prune, clean up. No restore, restore tests or backup-job creation | ✅ full: jobs, restore, PBS storage | ✅ PBS remotes | ✅ | ◐ host config | ✅ visibility + alerts | — | ◐ to S3 | ◐ to S3 | ◐ per app | — | ◐ widget | ? | — |
| Secrets vault | ✅ zero-knowledge Vaultwarden | — | — | — | — | — | — | — | — | — | — | — | — | — |
| Sign-in and roles | ✅ owner, admin, operator, viewer; 2FA; API tokens; OIDC and LDAP sign-in with groups mapped to roles (never unlocks the vault) | ✅ realms: LDAP, AD, OIDC, 2FA, fine-grained ACLs | ✅ + LDAP/AD/OIDC | ✅ + LDAP/OIDC, 2FA | ◐ one login + 2FA | ◐ Pro only | — | ✅ | ✅ | ? | ◐ RBAC in Business | — | ✅ + OIDC/LDAP | ◐ system accounts |
| Browser terminal | ✅ persistent tmux sessions, splits, saved layouts (SSH only: no noVNC console yet) | ✅ noVNC, xterm.js | ? | ◐ consoles | ✅ | — | — | ✅ | ✅ | ? | ✅ container console | — | ? | ✅ |
| App control panels | ✅ 26 plug-ins (Home Assistant, Plex, Arr Stack, Unmanic, Immich, Open WebUI, Ollama, Nextcloud, K3s, Pi-hole, AdGuard Home, MikroTik, ASUS, QNAP, PBS and more) | — | — | ◐ plug-in system | — | — | — | — | — | — | — | ✅ 100+ read-only widgets | ✅ 91+ integrations | ◐ add-on apps |
| Router management | ✅ MikroTik: forwards, fixed addresses, per-device block; each change self-undoes in 90 s unless confirmed, with history and Undo. ASUS: AiMesh nodes | — | — | — | — | — | — | — | — | — | — | — | — | — |
| NAS | ✅ QNAP plug-in, NAS on cluster cards | ◐ NFS/CIFS storage | ? | — | ✅ NAS VMs, shares | ◐ TrueNAS monitoring | — | — | — | — | — | ◐ widgets | ? | ◐ 45Drives add-on |
| Kubernetes | ◐ K3s install and plug-in | — | — | — | — | ✅ monitoring | — | ? | ? | — | ✅ | — | — | ? |
| Websites | ✅ wizard (static, WordPress, Ghost): DNS, proxy, certificate; traffic with bots apart | — | — | — | — | — | — | ✅ | ✅ | ✅ | — | — | — | — |
| VPN / remote access | ✅ WireGuard, Tailscale, NetBird | — | — | — | ? | — | ◐ Tailscale add-on | — | — | ◐ Tailscale app | — | — | — | — |
| AI assistant | ✅ local model first, then Haiku, Sonnet, Opus with a spend cap; answers and prepares actions, nothing runs unconfirmed | — | — | — | ◐ rewrites alerts | ✅ Patrol + MCP | — | ◐ MCP | ✅ | — | — | — | ? | — |
| Try it first | ✅ live demo on invented data | — | — | ? | — | ? | — | ? | ? | ? | ? | ? | ? | ? |
| Install | one-line script | ISO | ISO | script, APT, Docker | one-line script | Docker, script, Helm | one line per app | script | script | script | Docker | Docker | Docker | distro package |

## What others do better

Being fair matters more than winning a table.

- **Proxmox web interface:** it is the hypervisor's own interface. It manages everything on a cluster,
  including templates, clones, cloud-init, SDN, firewall, Ceph, backup jobs and restores, and signs in through
  LDAP, AD and OIDC. HyperProx edits guest settings but does not yet do templates, clones, restores or SDN.
- **PDM:** it is Proxmox's own product with enterprise support, and it does live migration between clusters. It also adds Proxmox Backup Server as a remote, which goes further than HyperProx's plug-in.
  It also manages SDN/EVPN across clusters and sign-in through LDAP, AD and OIDC.
- **PegaProx:** load balancing and affinity rules across clusters, import from ESXi, vCenter and XCP-ng,
  rolling updates that move guests out of the way first, SIEM forwarding and multi-tenancy.
- **ProxMenux:** tuned for a single host: a GPU passthrough and NVIDIA installer, Log2RAM, NAS VMs, and six
  languages.
- **Pulse:** the widest monitoring coverage (Proxmox VE, PBS, PMG, Docker, Kubernetes, TrueNAS) and an AI
  patrol.
- **Helper-Scripts:** the largest catalogue of Proxmox installers, and the community standard.
- **Coolify / Dokploy:** deploys straight from a git push, PR preview environments, and hundreds of templates.
- **Runtipi:** the simplest single-host app store.
- **Portainer:** the most mature manager for Docker, Swarm, Podman and Kubernetes, with registries, stacks
  from git and edge agents. It does not manage Proxmox.
- **Homepage / Homarr:** lightweight dashboards with large widget libraries and SSO.
- **Cockpit:** ships with most Linux distributions and covers storage, network and packages on one host.

## Where HyperProx is still behind

- Sign-in through LDAP or OIDC is new: there is no SAML, no SCIM and no per-guest permissions yet.
- Notifications cannot go out by email yet.
- DNS works with GoDaddy and Cloudflare only.
- Guests can move between nodes of one cluster, but not to another cluster.
- Guest settings (cores, memory, disks, network cards, mount points) are edited in HyperProx, but templates, clones and a cloud-init editor are not built yet.
- Proxmox Backup Server is read and cleaned up, not driven: no restores, no automatic restore tests and no creating backup jobs.
- The browser terminal reaches guests over SSH only: no noVNC console for a VM with no network, and no Ceph management pages.
- HyperProx is in alpha and installs whatever `main` is; versioned releases are planned.

## Sources

**HyperProx:** this repository (`apps/api/src/lib/notify`, `lib/clusters/guest-actions.ts`,
`lib/catalogue.ts`, `lib/roles.ts`, `lib/remote`, `lib/placement`, `lib/updates`, `lib/mikrotik-change`,
`lib/ai/operator`, `plugins/`, `config/prometheus/rules/cluster.yml`, `lib/pbs`, `lib/arr`, `lib/site-metrics`) and `CHANGELOG.md`.

**Proxmox VE web interface** and **Portainer** (as of writing, from their documentation):
- https://pve.proxmox.com/pve-docs/
- https://docs.portainer.io/

**Proxmox Datacenter Manager** (1.1, 2026-05-28):
- https://pdm.proxmox.com/docs/roadmap.html
- https://www.proxmox.com/en/products/proxmox-datacenter-manager/overview
- https://pdm.proxmox.com/docs/remotes.html

**PegaProx** (1.4.1, 2026-10-24):
- https://github.com/PegaProx/project-pegaprox
- https://pegaprox.com/
- https://github.com/PegaProx/project-pegaprox/releases/tag/v1.4.1

**ProxMenux** (1.2.8, 2026-11-02):
- https://github.com/MacRimi/ProxMenux
- https://raw.githubusercontent.com/MacRimi/ProxMenux/main/CHANGELOG.md

**Pulse** (6.7.0, 2026-11-02):
- https://github.com/rcourtman/Pulse

**Proxmox VE Helper-Scripts** (rolling):
- https://github.com/community-scripts/ProxmoxVE
- https://community-scripts.org/scripts?id=add-tailscale-lxc

**Coolify** (4.7.5, 2026-11-10):
- https://github.com/coollabsio/coolify
- https://coolify.io/docs/knowledge-base/notifications
- https://coolify.io/docs/core/team/roles-and-permissions
- https://coolify.io/docs/core/infrastructure/servers/web-terminal
- https://coolify.io/docs/mcp/clients/claude-code

**Dokploy** (0.31.0, 2026-11-05):
- https://github.com/Dokploy/dokploy
- https://docs.dokploy.com/docs/core/domains
- https://docs.dokploy.com/docs/core/ai
- https://raw.githubusercontent.com/Dokploy/dokploy/canary/LICENSE.MD

**Runtipi** (4.12.0, 2026-10-31):
- https://github.com/runtipi/runtipi
- https://runtipi.io/docs/learn/reverse-proxy
- https://runtipi.io/docs/apps-available

**Homepage** (2.7.0, 2026-10-23):
- https://gethomepage.dev/
- https://gethomepage.dev/widgets/services/proxmox/
- https://gethomepage.dev/widgets/services/proxmoxbackupserver/

**Homarr** (2.12.0, 2026-11-06):
- https://homarr.dev/
- https://homarr.dev/docs/integrations/proxmox

**Cockpit** (372, 2026-11-10):
- https://cockpit-project.org/
- https://github.com/cockpit-project/cockpit-machines
- https://github.com/45Drives/cockpit-file-sharing

Umbrel (PolyForm Noncommercial licence, a whole OS) and CasaOS (no release since 2024-12-19) are left out of
the table for those reasons.
