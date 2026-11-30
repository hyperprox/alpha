# Roadmap

[ROADMAP.md](../ROADMAP.md) lists what is built, what is partly built and what comes next. Designs for
upcoming work are in [docs/superpowers/specs/](superpowers/specs).

- **Done in late November 2026**: single sign-on (OIDC and LDAP, groups mapped to roles, never unlocking the vault) with LLDAP, Authelia and Authentik plug-ins and Catalogue recipes; Updates made calmer and easier to read, with automatic installs and reboots in a window you choose, per-item updates and HyperProx updating itself; load balancing; MikroTik changes that undo themselves, and ASUS AiMesh nodes; the AI operator (local model, then Haiku, Sonnet, Opus); hardware alerts; and new plug-ins for Immich, Open WebUI, K3s, Nextcloud, Homepage and Ollama.
- **Done on 11-12 November 2026**: the condensed dashboard (status header, plug-in chips, a Websites row,
  detail folded away); people counted apart from bots and scanners, with a Security card, and LiteSpeed and
  CyberPanel sites read-only; the Plex plug-in working from Plex alone, with Sign in with Plex, live updates,
  Clear-out, Library removal and new-in-library messages; the Proxmox Backup Server plug-in and its catalogue
  recipe; the Arr Stack catalogue recipe; and the opt-in for an API token to save plug-in settings.
- **Partly built**: network-mount health (NAS usage is shown; per-mount status and named alerts are not),
  Ceph measurement (restart safety in Updates is built; version-skew view, rolling restarts and slow-op
  history are not), remote clusters (no high availability, GPU sharing, or Sync and Move in Send files
  there yet), Home Assistant (no locks that need a code), Proxmox Backup Server (reading, verify and
  opt-in cleanup are built; restore tests and creating backup jobs are not), and the audit log (recorded,
  with no page to read it).
- **Next**: the v0.9.0 beta release and the repository rename, an installer that does the setup chores itself, Remove options on Arr Stack downloads, MeshCentral remote desktop, more apps updatable one at a time, requested plug-ins (UniFi, TrueNAS, Frigate, Zigbee2MQTT, OPNsense and pfSense, a Docker host, a UPS plug-in), the six-point standard for every catalogue install, automatic restore tests for the Proxmox Backup Server plug-in, catalogue packs, noVNC and container text consoles, Ceph operations, and more DNS providers and email notifications.
- **Later, as ideas**: live migration between clusters, ESXi import, XCP-ng, bare-metal install, and CVE
  scanning and hardening.
