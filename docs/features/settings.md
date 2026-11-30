# Settings

Settings is for owners and admins. The page has two parts: **Connections**, the logins HyperProx uses, and
**Settings areas**, one tile for each other settings page. A small **About** panel at the foot shows the version,
the commit and how long the vault stays unlocked when nobody is signed in.

## Connections

Five tabs. Each provider has its fields (a tick beside a field means a value is saved; a secret is never shown),
a **Save** button that sends only what you typed, and a **Test** button (the HyperProx tab has none).

| Tab | Providers |
|---|---|
| Proxmox | Proxmox VE |
| Proxy | Your first Nginx Proxy Manager. More proxies of any kind are added on the Proxy page. |
| DNS | GoDaddy, Cloudflare |
| Remote access | Tailscale, NetBird, MikroTik WireGuard (a separate, limited RouterOS login for peers only) |
| System | HyperProx's own address |

Only Proxmox and the proxy manager are needed for HyperProx to work. The header counts them separately from the
optional connections, so an unused provider never makes setup look unfinished. Saving or testing a connection
sends a stored secret somewhere, so HyperProx shows what will happen and asks you to confirm first.

## Settings areas

- **Setup checklist**: the installer's questions, whether each is done on every node, and a button to do it now.
  **Check now** reads the nodes again.
- **Users**: who can sign in and with which role. Invite someone with a one-time link; an admin confirms them after
  comparing a key fingerprint. Inviting or confirming an operator or admin, and changing a role, is the owner's, and
  every change asks for the master password.
- **Single sign-on**: let people sign in with your identity provider (OIDC) or directory (LDAP) and map groups to
  roles. It never unlocks the vault. See [Single sign-on](sso.md).
- **Secrets**: the names of everything in the vault, never the values. **Add a secret** stores a key you already
  have; **Generate password** makes a random one and stores it without showing it. Reveal, Send (an expiring,
  limited-view link) and Delete need the master password again; Delete moves the item to the vault's trash. Items
  HyperProx keeps for itself are listed as system and cannot be changed here.
- **API tokens** for scripts: see [Security model](../security-model.md#security-model).
- **Notifications**: channels for lock alerts, update runs, updates waiting to be applied, certificate changes,
  Prometheus alerts and Home Assistant security actions, with severity filters, quiet hours and a test button. The
  page also saves the address you open HyperProx at, so messages carry a one-tap link. See
  [Notifications](../notifications.md).
- **Load balancing & quiet windows**: what a balancing plan evens out and when guests may be moved. See
  [Load balancing](load-balancing.md).
- **Naming & addresses**: see below. Once it is saved it is the only ID and address rule in use.
- **Container ID rule**: the older ID pattern in the Catalogue's settings. It is used only until Naming & addresses
  is saved, and its tile disappears after that.
- **Audit log**: the last 200 recorded actions (when, who, what, on what, and how it went), filterable by person or
  API token name. Read-only, for owners and admins. It never shows a password, token or key.
- **HyperProx updates**: this version, the update channel and installing a newer HyperProx (the Updates page).

## How long the vault stays unlocked

HyperProx locks itself after a stretch with no request from any signed-in session. The About panel shows the length
and where it came from. The owner changes it there, from 5 to 240 minutes; until a value is saved the install's
`VAULT_IDLE_LOCK_MINUTES` setting (default 30) applies. A change takes effect from the next activity.

## Naming & addresses

Where new guests go on your network and how they are numbered, so a new guest never lands on a network
nobody meant. Every wizard that creates a guest reads it: the Catalogue (the Arr Stack and Proxmox Backup
Server included), New website (static sites, WordPress and Ghost), and the AI assistant's deploys and website plans.

- **Guest network**: the subnet (for example `192.0.2.0/24`), the range HyperProx may hand out (for
  example `.200` to `.254`; keep it out of your router's DHCP pool), the gateway, DNS servers, the bridge
  and an optional VLAN tag. The range and the gateway must be inside the subnet.
- **ID scheme**: **Free ID** (Proxmox's next free ID), or **Node + address**: the ID is the node's index
  followed by the last two digits of the address, so index 3 and `.242` give 342. The node index is filled in
  from the number each node's name ends in, and you can change it; two nodes cannot share an index. With this
  scheme the range must sit inside one block of a hundred (like `.200` to `.254`), or two addresses would give
  the same ID.
- **DHCP**: **Never** (the default), **Allowed with a warning**, or **Allowed**.
- **Fill in from my guests** reads the guests you already have and fills the form in from the numbering
  most of them follow, with how many do ("12 of 14 guests already follow this"). Nothing is saved until you
  press Save.

The wizards pick the next address in the range whose ID (by the scheme) is free across the cluster, which no
guest config has (stopped guests too), which no running guest reports, which is not a node's address or the
gateway, and which nothing answers by ping or ARP from the node. You can still choose another ID or address:
an ID off the scheme is a warning; an address outside the range, or DHCP under **Never**, needs you to type
the address (or `DHCP`) to confirm, and the install writes it to the audit log. The plain **Create container** form
follows the same rules: it proposes the ID and net0 address, and the API refuses DHCP under **Never** or an address
outside the range unless you type it, and audits the exception. (A VM's address is set inside its own OS, so the
Create VM form is not checked.) Saved settings that no longer pass their checks stop every create until they are
saved again. Saving the settings is for
admins and asks you to confirm. With nothing saved, the wizards follow your guests'
numbering when most of them follow node + address, else a free address at the top of the node's own
network, and use DHCP only when nothing can be picked, with a warning.
