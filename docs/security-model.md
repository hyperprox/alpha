# Security model

HyperProx can change everything it manages, so it is built around a vault. Full details, and what is
not protected, are in [docs/security.md](security.md).

- **Built-in vault.** Every install runs stock Vaultwarden, pinned by digest and bound to
  `127.0.0.1:8222` over TLS. The API does not start without it. Public sign-ups are off.
- **One login.** You sign in with your vault account: email, master password and two-factor code.
- **Locked by default.** After a reboot nothing is decrypted and every route except health and sign-in
  answers `423`. Signing in unlocks it. It locks again after 30 minutes with no activity (the owner changes this in Settings, About; an install can also set
  `VAULT_IDLE_LOCK_MINUTES`), or at once with **Lock now** or `hyperprox lock`.
- **Secrets in memory only.** Credentials are read from the vault into memory on unlock and never
  written to disk. A small `hyperprox-keyholder` service holds the unlocked state so `deploy.sh` does
  not lock you out; restarting the keyholder, or rebooting, locks.
- **Roles** come from the vault's "HyperProx" organization:

  | Vault role | HyperProx role | Can |
  |---|---|---|
  | Owner | owner | Everything, including role management |
  | Admin | admin | Everything except role management |
  | Manager | operator | View, start, stop and restart guests, open consoles |
  | User | viewer | View only |

- **Confirmations.** Actions that change something important show what will happen in plain words and ask you to
  confirm on the page: destroying or moving a guest, rebooting a node, running, resuming or rolling back updates,
  installing from the Catalogue (or removing a failed install), plug-in actions (locks, alarms, garage doors, network
  gear, NAS power, backups, Nextcloud, K3s, Plex removals), saving settings and connections, and, for remote clusters,
  adding or removing one, replacing its token, confirming its certificate or node keys, node logins, monitoring and
  Send files' first setup. The confirmation is enforced by the server, not just drawn by the page: it is a single-use
  token for that person and that exact request (the same action, on the same cluster, with the same details), it
  lasts five minutes, another site cannot get or use one, and an API token can never have one. Every confirmed
  action is written to the audit log ("confirmed in page") before it runs, and nothing runs if that row cannot be
  written. Where a page already shows a preview with an Apply button, or asks you to type a name, that is the
  confirmation.
- **Single sign-on** (OIDC or LDAP, off until the owner turns it on) makes a session that is not a vault session. It can never unlock HyperProx, reveal a secret, re-confirm, open the vault, users or API-token pages, change the sign-in settings, or write to the vault, and it is never above admin. Only the vault sign-in can do those, and it always works whatever a provider does. See [Single sign-on](features/sso.md).
- **The master password** is asked for again (valid five minutes) only to reveal a stored secret (the Secrets page,
  Send, a guest config's secret value, a WireGuard device's private key, deleting a vault item) and to change who can
  sign in or what they may do (inviting, confirming or removing a person, changing a role, creating or revoking an API
  token, letting a token save plug-in settings, or marking a notification channel private, since sign-in links
  go there), and to create network access keys, approve devices, open a site's admin login, or trust a node's SSH host
  keys (a Tailscale or NetBird one-time key or sign-in link, approving a device, a new WireGuard device or a rotated device key, a site's
  one-time WordPress sign-in, saving or confirming host keys on the Setup checklist, pinning a key for HA maintenance,
  Verify keys on a remote cluster). Replacing the host keys the installer read asks for it once more.
- **Remote clusters.** Each remote's API token, node logins, sending keys and Plex token live only in
  the vault, one item per cluster (`hyperprox:proxmox/<id>` and so on): never in `.env`, the database,
  logs, audit entries or API answers. Its API is reached only over a connection that accepts the one
  certificate you confirmed (or HyperProx verified over a private link), and the token is not sent until that
  check passes. Node logins go only to host keys that are verified or confirmed. The audit log records who did what on which cluster, never a value. As a safety
  net (it is not a sandbox), every script sent to a remote cluster's node is checked first: one naming
  corosync, `pve-cluster` or `pmxcfs`, or any `/etc/pve` path other than a container's own config file
  (the config editor), reading `ceph.conf` (the hardware probe) and reading the cluster's record of its nodes'
  SSH host keys with `cat` (host-key verification, which also runs it for home nodes), is refused. A folder that copies may
  write into can never be a system folder or inside one (`/etc`, `/var`, `/tmp`, `/usr`, `/root` and
  the like).
- **API tokens** (`Authorization: Bearer hpx_...`) carry a role of viewer, operator or admin, stop
  working while HyperProx is locked, and can never read secrets, open the terminal or WebSockets, or
  manage tokens. Only a SHA-256 hash is stored.
- **Plug-in settings without a confirmation (opt-in, off by default).** An owner can let one admin token
  save plug-in settings, so a script can connect a plug-in such as Plex for you. Turn it on in Settings → API tokens
  (it asks for your master password, like every change to a token), or as root on the HyperProx machine with
  `hyperprox token plugin-settings <name> on|off`. Anyone holding that token can then change plug-in addresses and
  their keys or passwords. It also covers adding or changing a Proxmox Backup Server (by its token, not by signing in),
  a Home Assistant house or a QNAP, including reading the certificate to confirm; not a house's security settings,
  backup management, verify, actions, or removing a server, house or NAS. Nothing else changes: it still cannot read a saved secret back, use Secrets or Send,
  manage users, roles or tokens, change cluster logins, or delete or remove anything. The save is written with the
  signed-in session of the owner who allowed it (any signed-in owner, if root allowed it), so it works only while
  that owner is signed in. Every save is in the audit log with the
  token's name (setting names only, never values). Turning it off takes effect on the next request (from the
  command line, within 10 seconds).

From the HyperProx machine, as root:

```bash
hyperprox status                                   # vault, keyholder, locked or unlocked
hyperprox lock                                     # lock now: wipe memory, end every session
hyperprox token create ci --role admin --expires-days 90
hyperprox token list
hyperprox token revoke ci
hyperprox token plugin-settings ci on               # let token "ci" save plug-in settings (off to stop)
hyperprox pve-exporter                             # give the PVE exporter its read-only token (unlocked)
hyperprox pve-exporter --fresh                     # replace one that is not read-only
```

**What is exposed on the network.** Only nginx, on 80 and 443. Everything else, the API, the frontend,
Prometheus and Grafana included, is bound to loopback (`deploy.sh` adds systemd drop-ins that move an
older install's API and frontend there too). Grafana's anonymous read-only viewer is reached only
through nginx at `/grafana/`, which checks for a HyperProx session first; every signed-in person sees
every metric (see [docs/security.md](security.md)). Put HyperProx on a network you trust; access
over the internet needs your own TLS and access controls in front of it.

**Keep safe:** `/opt/hyperprox/.env` (readable only by root; it holds the internal start-up keys,
including `VAULT_ADMIN_TOKEN` and the database password, but none of your own credentials once the owner
account exists)
and the `vault_data` Docker volume, which holds every account. Back up the volume; losing it loses the
vault.
