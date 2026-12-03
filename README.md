<p align="center">
  <img alt="HyperProx" src="docs/hyperprox-banner.png" width="700" />
</p>

<p align="center">
  <strong>Your Proxmox infrastructure, hypercharged.</strong>
</p>

<p align="center">
  <a href="https://www.gnu.org/licenses/agpl-3.0"><img src="https://img.shields.io/badge/License-AGPL_v3-blue.svg" alt="License: AGPL v3"></a>
  <a href="https://github.com/hyperprox/hyperprox/stargazers"><img src="https://img.shields.io/github/stars/hyperprox/hyperprox?style=flat" alt="GitHub Stars"></a>
  <a href="https://hyperprox.dev"><img src="https://img.shields.io/badge/website-hyperprox.dev-2fd6e8?style=flat" alt="Website: hyperprox.dev"></a>
</p>

<p align="center">
  <a href="docs/screenshots/command-center-desktop-dark.png"><img src="docs/screenshots/command-center-desktop-dark.png" alt="The HyperProx command center, showing a home cluster and a remote server" width="800" /></a>
</p>

## What it is

HyperProx is a self-hosted control panel that sits on top of Proxmox VE. It puts the things a homelab runs
around the hypervisor (reverse proxy hosts, DNS records, TLS certificates, monitoring, updates, SSH access,
backups and the services on your network) into one web interface, behind a built-in, zero-knowledge vault.

It runs in a single container on your cluster, installs with one command, and talks to Proxmox through its API.

**[Try the live demo](https://demo.hyperprox.dev)**: the real interface on invented data. Nothing you do there changes anything.
More: [hyperprox.dev](https://hyperprox.dev) (tour, comparison, roadmap) · [Documentation](docs/README.md) · [Screenshots](docs/screenshots.md)

## Highlights

- **Proxmox**: every VM and container with power actions, snapshots, migration, HA state and an SSH console.
- **Reverse proxy, DNS and certificates**: Nginx Proxy Manager, Traefik, Caddy, HAProxy and more in one table; GoDaddy and Cloudflare records; ACME issuance and renewal. Every change is previewed, then read back.
- **Updates**: pending packages everywhere, and a gated update run that respects HA and quorum and refuses a restart that would take data offline.
- **Catalogue**: guided installs of Nextcloud, Jellyfin, Pi-hole, Proxmox Backup Server, a wired-up Arr stack and many more.
- **Templates in the Catalogue**: Proxmox base systems, cloud images, TurnKey appliances and your own VM templates are installed from the Catalogue with a checked plan, a suggested node, ID and address, and the login kept in the vault. Templates and ISOs on each storage are managed under Storage; convert and clone are on the guest. A daily sync picks up new TurnKey appliances by itself.
- **Websites**: from a domain to a live HTTPS site (WordPress, Ghost or static), with privacy-friendly metrics.
- **Monitoring and alerts**: bundled Prometheus and Grafana, with alerts to Discord, Slack, Teams, ntfy, Gotify, Telegram or a webhook.
- **Storage and backups**: every storage on every node, Ceph health, and Proxmox Backup Server health.
- **Terminal (the Deck)**: browser SSH with persistent tmux sessions, split panes and saved layouts, for your cluster and for every other server you connect, each under its own heading.
- **Single sign-on**: sign in with Authentik, Authelia, Pocket ID, Keycloak or Google (OIDC), or a directory such as LLDAP or Active Directory (LDAP), with groups mapped to roles. It never unlocks the vault, and your vault account always works.
- **Plug-ins**: Arr Stack, Plex, Home Assistant, MikroTik, QNAP, Nextcloud, Pi-hole, LLDAP, Authelia, Authentik and more, none of them with access to your credentials. The Plex plug-in warns you when plex.tv stops listing your server as a server, and has a button that fixes it.
- **AI assistant**: ask about your cluster, or describe a deploy in plain language and confirm it.
- **More than one cluster**: a command center for all of them.

The full list is in [docs/features.md](docs/features.md).

## Quick install

| Requirement | Details |
|---|---|
| Proxmox VE | Shell access as `root` on one node |
| Container (bootstrap defaults) | 4 cores, 8 GB RAM, 100 GB disk, privileged with nesting and keyctl |
| Network | Outbound internet during install (Debian, Docker, NodeSource and GitHub) |
| Browser | Any current browser on Windows, macOS, Linux, iOS or Android |

Open a shell on a Proxmox node (**Node → Shell** in the Proxmox web interface, or `ssh root@<your-node>` from Windows PowerShell, macOS Terminal or Linux), then run:

```bash
curl -fsSL https://raw.githubusercontent.com/hyperprox/hyperprox/main/bootstrap.sh | bash
```

When it finishes, open the setup link it prints (`https://<container-ip>/setup#k=<setup key>`), finish the
wizard, then create the owner account at `https://<container-ip>/login` (the wizard's last button carries the setup key there; the owner account cannot be created without it). Other ways to install, HTTPS,
first-run setup and updating are in [docs/install.md](docs/install.md); if something goes wrong, see
[docs/troubleshooting.md](docs/troubleshooting.md).

## Security in brief

- **Vault.** Every install runs stock Vaultwarden. You sign in with your vault account and two-factor code; credentials are held in memory only, and HyperProx locks itself after a reboot or idle time.
- **Confirmations.** Actions that change something important say what will happen in plain words and ask you to confirm. The server enforces it, not just the page.
- **Audit.** Every confirmed action is written to the audit log before it runs, and API tokens are role-limited and can never read secrets.

Details, and what is not protected: [docs/security-model.md](docs/security-model.md) and [docs/security.md](docs/security.md).

## More

- [Documentation index](docs/README.md): features, plug-ins, the Catalogue, architecture, troubleshooting and how HyperProx compares
- [Verifying a release](docs/verifying-releases.md): the release signing key and how to check a tag
- [CHANGELOG.md](CHANGELOG.md): every change in plain English, newest first (also at [hyperprox.dev/changelog.html](https://hyperprox.dev/changelog.html), with an [RSS feed](https://hyperprox.dev/feed.xml))
- [ROADMAP.md](ROADMAP.md): what is built, partly built and next

## Contributing and licence

Bug reports, ideas and pull requests are welcome through [GitHub Issues](https://github.com/hyperprox/hyperprox/issues). See [Reporting a bug](docs/reporting-bugs.md) for what to include and how to redact it.

Keep [CHANGELOG.md](CHANGELOG.md) updated: a change people will notice gets a plain-English line under today's
entry (New, Improved, Fixed, or Before you update), written by hand, with any technical detail indented under it.
The website, the RSS feed and the in-app update page show only the plain lines.

HyperProx is free software under the [GNU AGPL v3](https://www.gnu.org/licenses/agpl-3.0).

<p align="center">
  <a href="https://hyperprox.dev">hyperprox.dev</a>
</p>
