# Roadmap

[ROADMAP.md](../ROADMAP.md) lists what is built, what is partly built and what comes next. Designs for
upcoming work are in [docs/superpowers/specs/](superpowers/specs).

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
- **Next**: the six-point standard for every catalogue install (address, proxy and certificate; login in
  the vault; backed up; monitored; under update policy; plug-in panel), MeshCentral remote desktop,
  automatic restore tests for the Proxmox Backup Server plug-in, catalogue packs, noVNC and container text
  consoles, Ceph operations, versioned releases with `hyperprox update`, demo mode and screenshots, and
  more DNS providers (beyond GoDaddy and Cloudflare), email notifications and LDAP/OIDC sign-in.
- **Later, as ideas**: live migration between clusters, ESXi import, XCP-ng, bare-metal install, CVE
  scanning and hardening, and a commercial tier.
