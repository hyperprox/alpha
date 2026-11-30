# Settings

- **Setup checklist**: the installer's questions, whether each is done on every node, and a button to
  do it now.
- **Credentials** for Proxmox, your first Nginx Proxy Manager, GoDaddy and Cloudflare, each with a **Test** button
  (other proxies are added on the Proxy page).
- **Secrets**: names of everything in the vault. Owners and admins can reveal a value, send it as an
  expiring one-view link (a Bitwarden Send), or generate and store a new password.
- **API tokens** for scripts: see [Security model](../security-model.md#security-model).
- **Single sign-on**: let people sign in with your identity provider (OIDC) or directory (LDAP) and map groups to roles. It never unlocks the vault. See [Single sign-on](sso.md).
- **Notifications**: channels for lock alerts, update runs, updates waiting to be applied, certificate changes, Prometheus alerts and Home Assistant security actions, with severity
  filters, quiet hours and a test button. See [docs/notifications.md](../notifications.md).
- **Naming & addresses**: see below.

## NGINX, Caddy and Envoy

Three proxies in the Catalogue (Reverse proxy), each with its own plug-in page.

| | Installs | Its admin or status interface | On the Proxy page |
|---|---|---|---|
| NGINX | 1.31.8 mainline from nginx.org's Debian repository | status page on the container's own 127.0.0.1:8081 | yes, as a managed NGINX |
| Caddy | 2.11.7 from Caddy's Debian repository, run with `--resume` | admin API on the container's own 127.0.0.1:2019 | yes, as a managed Caddy |
| Envoy | 1.40.2, the release binary checked against the checksum Envoy publishes | admin on the container's own 127.0.0.1:9901 | no: its routes stay in its own files |

Each goes into a new Debian 13 container, without Docker. A repository key is trusted only when its
fingerprint is the one HyperProx expects, and a download only when its checksum matches. None of the admin
interfaces can be reached from your network: HyperProx reaches them through the container, the same way it
runs every command in a guest, so a guest tagged `hyperprox-ignore` or on Remote access's "never look inside"
list is left alone. When the install answers, an NGINX or Caddy is added to the Proxy page by itself, so you
can publish apps through it straight away. HyperProx's hosts on NGINX live in
`/etc/nginx/conf.d/hyperprox-hosts.conf`; every change is checked with `nginx -t` first, and a change NGINX
refuses is put back as it was.

**The plug-ins connect by themselves.** A proxy the Catalogue installed (or one the Catalogue sees running, or a
container whose notes say the Catalogue made it) is connected after one read-only look inside. **Stop watching**
is remembered. Nothing is typed in: there is no address or login to give.

What each page shows, drawn as a route map (the names on the left, a wire through the proxy, every target with
a dot that says whether the container can reach it), gauges and bars:

- **NGINX**: connections and requests from its status page, every site and upstream, the `nginx -t` result,
  every certificate the configuration names with its remaining life, and the requests of the last five minutes
  by status (the error rate is the 5xx share).
- **Caddy**: its routes and where they forward, each upstream's requests and failures, every certificate it
  holds, and the names still waiting for one.
- **Envoy**: its clusters with every host's health, its listeners, and its requests and 5xx since it started.

Every problem shown has its fix when one exists: **Start** a stopped proxy, **Turn on the status page**,
**Test the configuration**, **Renew certificates** (NGINX with certbot), **Retry certificates** (Caddy),
**Undrain** a drained Envoy. Other actions sit beside them: **Reload** (NGINX checks its configuration first;
Caddy reloads through its API; Envoy picks its listener and cluster files up again, and says so when it
refuses one), **Drain** an Envoy (its health check answers failed, so a load balancer in front stops sending
it traffic) and, for an Envoy whose configuration is all in its startup file, **Restart** after a check.
Actions are for admins signed in to HyperProx (never an API token); each shows what it does and asks first, runs
only if a reading taken at that moment still offers it, and is recorded in the audit log. Anyone signed in can read
the pages; reading a proxy again on demand, and the list of proxies found but not connected, are for admins.
Envoy runs as its own user with only the right to bind its ports, and a read-only view of the system.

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
