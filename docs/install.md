# Installation

## Option 1: bootstrap.sh (recommended)

`bootstrap.sh` sets up everything from one command on a Proxmox node, as root.

First it looks at every node and lists what it found, one line per node, for example:

```
    Found 2 nodes:
      • node-a: NVIDIA GeForce GTX 1070 Ti (dedicated) · health monitoring ✓
      • node-b: Intel UHD Graphics 630 (built in)
```

Then it asks, in this order:

1. **Your container.** Which ID it should have (Enter takes the one offered: the next free ID, or one that fits
   your numbering), and how it gets its address: DHCP, or a static address and its gateway. A taken ID, or an
   address another guest uses or that answers a ping, is refused and asked again.
2. **What to switch on.** A few yes/no questions, only the ones that apply to your hardware (see
   [Monitoring, power, GPUs and more](features/monitoring.md#monitoring-power-gpus-and-more)). It never asks about something that is
   already there: if health monitoring already runs on every node, it says so and moves on, and if it runs on
   some, it names the nodes the question is about.
3. **Node login.** Whether HyperProx may log in to your nodes over SSH (Enter says yes). The Catalogue,
   Updates, VPN and Terminal all work on your nodes that way, so without it the first Catalogue install is refused
   with "has no node login stored". Say yes and the installer makes a key just for HyperProx (named
   `hyperprox-ct<ID>`), adds its public half to root's `authorized_keys` (a Proxmox cluster shares that file, so
   one entry covers every node), proves it works on each node, and hands the private half to the setup wizard,
   which holds it in memory until you create the owner account and then keeps it in the vault. It is never
   written in the container. To revoke it later, delete the line ending `hyperprox-ct<ID>` from
   `/root/.ssh/authorized_keys` on any node. If the install fails, the installer removes the line again.
   Say no and add a login later under Settings → Setup checklist.
4. **Remote access.** How you want to reach HyperProx when you are away from home:
   - **Tailscale**: installed in HyperProx's own container. It shows a sign-in link and a QR code; you sign in
     with your Tailscale account in a browser or on your phone. Nothing to open on your router, and no key to
     paste. The container keeps its own DNS settings (Tailscale's DNS is not switched on in it).
   - **WireGuard**: a small container of its own runs the server. It asks for the tunnel network (the one
     offered does not overlap your network or the cluster's) and the address phones connect to. Forward the
     UDP port it names on your router to that container. A phone added later reaches HyperProx through it;
     tick "Reach my whole home network" when you add it to reach everything else at home too.
   - **Not now** (the default): add either later on the VPN page.

   Either way it shows up on HyperProx's VPN page after your first sign-in, as an entry HyperProx manages.
   For WireGuard, that is where you add your phone: its key is made in your browser and kept in the vault, and
   a QR code is shown to scan. The installer never makes a phone's key.

Then it shows one table of everything it will create (container ID, address, size, storage, template,
monitoring, VPN, tokens, and the work on each node) and asks before it goes ahead. Nothing is created before
you answer.

The questions work under `curl ... | bash`: they are read from your terminal, not from the pipe. On a terminal
it draws a banner, numbered steps, boxed questions, spinners with a seconds count for every long wait (the
last lines of a failed step's output are shown, never hidden), and a card at the end with the address to open.
Piped into a log, with `NO_COLOR` set, on a basic console or a window narrower than 72 columns, it prints plain
lines (`[step 4/10] …`, `[ ok ] … (6s)`) with no colour codes, so a log stays easy to search.

Then it does the work:

- It creates a **privileged** container from the newest Debian 13 template built for your node's CPU
  (amd64 or arm64; a template for another CPU is never used, even if it is the only one downloaded), with
  `nesting=1` and `keyctl=1` (Docker needs them), the TUN device for Tailscale, and start on boot. The root
  disk goes on block storage (Ceph RBD, ZFS or LVM) with room for it, the one with most free space first,
  and only on a file share if there is nothing else.
- If your guests are numbered by node and address (guest 342 on node 3 at `x.y.z.242`), it offers an ID
  and a static address that fit, and checks that the ID is free, that no guest uses the address and that
  nothing answers a ping on it. Otherwise it offers the next free ID and DHCP. With `-y` or no terminal it
  takes what it offers without asking.
- It makes the API token `root@pam!hyperprox` (privilege separation off, so it has root's rights) and,
  if you want Proxmox's own metrics, a read-only `root@pam!hyperprox-exporter` (`PVEAuditor` on `/`). The
  exporter token is always named after the main one (`--token-name hp2` makes `hp2` and `hp2-exporter`), the
  same name the setup wizard and `hyperprox pve-exporter` use, so there is never a second one.
  A token named `hyperprox` that already exists is left alone, and the setup wizard makes its own.
- It carries out your answers on each node, one node at a time, over the cluster's own SSH trust, then
  checks them over the network from the node you ran it on: each exporter answers, and power reads above
  zero.
- It installs HyperProx in the container, then prints the address (and the Tailscale address, if you chose
  it), where it saved the root password (`/root/hyperprox-<ID>.txt` on the node, root only), and what was done, skipped or failed
  on your nodes, with the reason for each.
- Remote access never changes a Proxmox node: Tailscale goes into HyperProx's container, WireGuard into its
  own. WireGuard needs the `wireguard` kernel module loaded on the node; if it is not, the installer says so
  and skips it rather than load it.

`-y` (or `HYPERPROX_YES=1`) takes every default, except that it does not install monitoring software on your nodes unless you add `--host-monitoring`. Without a terminal and without `-y`, it shows the
defaults and stops before creating anything. `--dry-run` looks and asks, shows the plan, and changes nothing.

If the install stops part-way, because you pressed Ctrl+C or something failed, it removes what this run
created: the container, the tokens it made, a template it downloaded, and built-in graphics or AMD GPU
settings it turned on. Monitoring software it added to a node is left there (it does no harm) and named,
and so is the power-counter rule, with the file to delete to undo it.
Anything that was there before it started is never touched: a container is removed only if it carries
this run's mark in its description. A container cut off while Proxmox was still creating it is not removed;
the commands to remove it are shown instead. `--keep-on-failure` keeps what was made after a
failure, so you can look inside the container.

Pass options through `bash -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/hyperprox/hyperprox/main/bootstrap.sh | bash -s -- --ip 192.0.2.50/24 --gateway 192.0.2.1 -y
```

| Option | Default | Meaning |
|---|---|---|
| `--vmid N` | asked; fits your numbering, or next free | Container ID |
| `--hostname NAME` | `hyperprox` | Container hostname |
| `--cores N` | `4` | CPU cores |
| `--memory MB` | `8192` | Memory |
| `--disk GB` | `100` | Root disk |
| `--storage NAME` | block storage with room | Storage for the root disk |
| `--bridge NAME` | `vmbr0` | Network bridge |
| `--ip CIDR` | asked; fits your numbering, or `dhcp` | Static address, for example `192.0.2.50/24` |
| `--gateway IP` | | Gateway, required with `--ip` |
| `--dns IP[,IP]` | the node's own | The container's DNS servers (IPv4 or IPv6, up to three). When the node's resolver is one a container cannot reach (Tailscale's 100.100.100.100 or anything in 100.64.0.0/10, a local 127.x or `::1` stub), the container gets 1.1.1.1 and the summary says so. With `HPX_API_URL` (https only) and `HPX_API_TOKEN` (a read-only viewer token) pointing at an existing HyperProx, the DNS saved in its Naming & addresses is used instead; its certificate is checked, or pinned with `HPX_API_PINNEDPUBKEY=sha256//...` for a self-signed one |
| `--token-name NAME` | `hyperprox` | Name of the Proxmox API token made for HyperProx (the exporter token is `NAME-exporter`); asked at a terminal when that name is taken |
| `--template-storage NAME` | a storage that already holds a Debian 13 template | Where the container template is kept or downloaded; else a file share that is not CephFS with the most free space |
| `--ref REF` | `main` | Install a release tag, branch or commit |
| `--password PASS` | generated | Container root password |
| `--skip-exporter` | | Answer no to watching node health |
| `--skip-rapl` | | Answer no to power monitoring |
| `--skip-gpu-exporter` | | Answer no to GPU monitoring |
| `--host-monitoring` | | With `-y` or no terminal, answer yes to node health, power and GPU monitoring (without it they are not installed on your nodes) |
| `--no-charts` | | Answer no to Prometheus and Grafana |
| `--no-pve-metrics` | | Answer no to reading Proxmox's own metrics |
| `--ai`, `--no-ai` | | Answer yes or no to a local AI assistant |
| `--igpu`, `--no-igpu` | | Answer yes or no to letting containers use the nodes' built-in graphics |
| `--node-login`, `--no-node-login` | asked; yes with `-y` | Answer yes or no to giving HyperProx its own SSH key on your nodes (see above) |
| `--vpn KIND` | asked; `none` with `-y` | Remote access: `tailscale`, `wireguard` or `none` |
| `--tailscale-authkey file:PATH` | | Join Tailscale without a browser sign-in, for unattended installs, with the auth key in that file. Or set `TS_AUTHKEY` in the environment. A key typed on the command line is refused (it would show in the process list). Never printed or written to a log |
| `--wg-subnet CIDR` | a free one, such as `10.99.0.1/24` | WireGuard tunnel network |
| `--wg-endpoint HOST` | the VPN container's LAN address | Public address or DNS name phones connect to (change it later on the VPN page) |
| `--dry-run` | | Look and ask, then show what would be done; change nothing |
| `--keep-on-failure` | | After a failure, keep what was made so you can look inside |
| `-y`, `--yes` | | Take every default and do not ask (or set `HYPERPROX_YES=1`) |

## Option 2: install.sh on a machine you already have

Use this for your own container, a VM or bare metal. Supported systems are Debian 11, 12 or 13 and
Ubuntu 22.04 or 24.04. It needs at least 2 cores, 4 GB of memory (8 GB with charts and a local AI) and
32 GB of disk (100 GB is comfortable: charts keep up to a quarter of the free disk, at most 40 GB).

In a Proxmox container:

- It must be **privileged** (Unprivileged: No) with the features **nesting** and **keyctl** on. Docker cannot
  run in an unprivileged container here, so that is not supported. The `pct create` line below sets all three.
- Give it its address in Proxmox (the container's network, `net0`), not inside the container: Proxmox rewrites
  the container's network settings at every start. If it uses DHCP, the installer shows the exact
  `pct set <ID> --net0 …` line that keeps its current address, to run on the node.

First install the two things the steps below use, then clone and run, as root. The install takes several
minutes; run it inside `tmux` or `screen` (`apt install -y tmux`, then `tmux`), so a dropped SSH session does
not stop it half-way (if it does stop, run it again: see below):

```bash
apt update && apt install -y git curl
git clone https://github.com/hyperprox/hyperprox.git /opt/hyperprox
bash /opt/hyperprox/install.sh
```

**A version, a branch or a mirror.** `install.sh --ref=<tag|branch|commit>` (or `HYPERPROX_REF=...`) installs
that instead of `main`: a branch is checked out as that branch, a tag or commit puts `main` at it.
`HYPERPROX_REPO_URL=<git URL>` clones a mirror or fork instead of GitHub, but only when `/opt/hyperprox` is not a
clone yet: an existing clone keeps fetching from its own origin, and the installer says so. To install a mirror
or fork the way above, clone it yourself first: `git clone -b <branch> <mirror URL> /opt/hyperprox`, then run
`bash /opt/hyperprox/install.sh`. The installer writes both into `.env`
as `HYPERPROX_UPDATE_REPO` and `HYPERPROX_UPDATE_BRANCH`, so the in-app updater follows the same source: a
branch install is offered that branch's new commits on the alpha channel, a mirror install updates from the
mirror. A re-run that names neither keeps what `.env` already says.

The installer sets everything up in `/opt/hyperprox`: it installs what HyperProx runs on (Docker,
Node.js 20 and pnpm 10), builds HyperProx, creates its built-in vault and starts its services, then checks
that every container really runs (a container that keeps restarting fails the install, with its last log
lines). It asks first if you run it directly on a Proxmox node rather than in a container. Inside a
container it turns AppArmor off for that container, because Docker cannot run there with it on.

The Catalogue (installing apps into new containers), Updates, VPN, Devices and the Terminal work on your
nodes over SSH, so they need a node login: add one in the setup wizard, or later from any of those pages.

Your credentials (Proxmox, node logins, proxies, DNS, app logins and everything else you add) are kept
in the vault, never in a file. The installer also writes `/opt/hyperprox/.env`, readable only by root. It
holds only the start-up keys HyperProx's own services need before anyone signs in: the database and cache
passwords, the vault's admin key, Grafana's encryption key and the key Prometheus uses to read plug-in
metrics.

Two more keys are there only for a short while. The setup key is removed from `.env` when the owner account is
created (at the owner's first sign-in), and stays removed. Grafana's
first admin password moves into the vault when you create the owner account. Until then there is no
vault to hold anything, so the access key HyperProx makes for itself in Proxmox waits in `.env` and also
moves into the vault at that first sign-in. Anything you type during setup, such as a node login or a DNS
key, is held in memory only until then. [docs/security.md](security.md) lists every key and why.

If you create the container yourself, it must be privileged with nesting and keyctl, or Docker fails
with an overlay error:

```bash
pct create <ctid> <template-storage>:vztmpl/<debian-template>.tar.zst \
  --hostname hyperprox --cores 4 --memory 8192 --rootfs <storage>:100 \
  --net0 name=eth0,bridge=vmbr0,ip=192.0.2.50/24,gw=192.0.2.1 --nameserver 1.1.1.1 \
  --unprivileged 0 --features keyctl=1,nesting=1 --onboot 1 --start 1
```

Use your own free address and gateway in `ip=…/24,gw=…`: a fixed address set in Proxmox is the one that stays
(with `ip=dhcp` the installer shows the `pct set` line that pins the address it got). Give `--nameserver` a DNS
server the container can reach: without it the container copies the node's resolver, which may be one it cannot
reach (Tailscale's, or a local stub).

No API token is needed for this path: the setup wizard makes one from your Proxmox login. If you would rather
not sign in there, paste an existing token under **Advanced** in the wizard instead. Re-running
`install.sh` is safe, also after an install that was interrupted: it first finishes any package installs left
half-done (`dpkg --configure -a`), and it keeps an existing `.env`, certificates and data.

## HTTPS

HyperProx is served by its own nginx on `https://<container-ip>/`, and port 80 redirects there. The
API, frontend, setup wizard, Prometheus and Grafana listen on loopback only. nginx also serves
WebSockets and Grafana (at `/grafana/`) on the same origin, and lets a request through to Grafana only
with a valid HyperProx session while HyperProx is unlocked.

The installer makes a self-signed certificate, so the browser warns until you either accept it or
replace it. To use your own, put the full chain in `/opt/hyperprox/certs/cert.pem` and the key in
`/opt/hyperprox/certs/key.pem`, then run `docker restart hyperprox-nginx`. The Certificates page can
also issue and install a real certificate for HyperProx itself (see [Certificates](features/certificates.md#certificates)). When you open HyperProx by its address, an owner or admin sees a Dashboard card that opens the Certificates page; **Not now** hides it on that browser.

To trust the self-signed certificate instead, copy it to your computer
(`scp root@<container-ip>:/opt/hyperprox/certs/cert.pem .` works on Windows, macOS and Linux) and:

| System | Command |
|---|---|
| Windows (admin PowerShell) | `certutil -addstore -f Root cert.pem` |
| macOS | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain cert.pem` |
| Debian or Ubuntu | `sudo cp cert.pem /usr/local/share/ca-certificates/hyperprox.crt && sudo update-ca-certificates` |
| Firefox (any system) | Settings → Privacy & Security → Certificates → Import |

**Behind another reverse proxy.** If a proxy such as Nginx Proxy Manager terminates TLS in front of
HyperProx, point it at `http://<container-ip>:80` and tell nginx to trust it. nginx believes
`X-Forwarded-Proto: https` only from loopback and the addresses you list:

```bash
echo '192.0.2.10 1;' > /opt/hyperprox/data/nginx/trusted-proxies/proxies.conf   # your proxy's address or CIDR
docker restart hyperprox-nginx
```

HSTS is not sent. With a real domain and certificate you can add a `Strict-Transport-Security`
header to the `:443` server in `config/nginx/conf.d/hyperprox.conf`.

## First-run setup

The installer prints a wizard link with a setup key: `https://<container-ip>/setup#k=<key>`. Keep it
private. If you lose it before setup is done, run `hyperprox setup-link` on the
HyperProx machine to print the link again. The same key is needed to create the owner account, so it stays until the owner's first
sign-in removes it from `.env`; nothing writes it back after that. The wizard saves its progress, so reloading it resumes at the step you reached.

1. **Connect your Proxmox.** Sign in with your Proxmox web login (two-factor codes are supported).
   HyperProx uses it once to create its own API token, `hyperprox-<hostname>-<install id>`, and a
   read-only one for the PVE exporter (`<that token>-exporter`, `PVEAuditor` on `/`), and never stores
   the password. You can paste an existing token under **Advanced** instead. If bootstrap already
   configured a token, this step is skipped.
2. **Cluster detected.** Nodes, version, quorum, running guests and Ceph, and a line on what each node
   has: its GPUs, built in or dedicated.
3. **Services.** Finds Nginx Proxy Manager, Ollama and Proxmox Backup Server already on your network,
   and asks whether you want charts and dashboards (Prometheus and Grafana). To run Nginx Proxy Manager,
   install it from the [Catalogue](catalogue.md#catalogue) after setup. **Found is not connected:** the wizard asks for
   no logins, so a Nginx Proxy Manager or Proxmox Backup Server it found is listed at the end as *found at
   host:port, not connected yet*, with a button that opens the place to add its login (the Proxy tab of Settings, or the
   Proxmox Backup Server plug-in's page). Until then Proxy, Certificates and the plug-in show it as not set up. Ollama needs
   no login, so it is connected.
4. **Options.** The same yes/no questions as `bootstrap.sh`, only those that apply (see
   [Monitoring, power, GPUs and more](features/monitoring.md#monitoring-power-gpus-and-more)). If you say yes to anything on
   your nodes, it asks once for the login you use to SSH to them (usually root), tests it on every node,
   then does the work one node at a time and shows what it did. If you ran `bootstrap.sh`, this step shows
   what it already did instead.
5. **Done.** The wizard starts your chosen services, writes Prometheus's list of nodes and GPUs, checks
   in Prometheus that each answer worked, restarts HyperProx, and exits for good. It ends with a list of
   what was done, skipped or failed, and why.

After you create the owner account, HyperProx verifies your nodes' SSH host keys by itself (against what the
installer read on the node it ran on: the cluster's own record and that node's key files), so there are no
fingerprints to compare; Settings → Setup checklist shows each node as verified. If a node cannot be proven that
way it stays *not pinned*, and the checklist says what to do.

Then open `https://<container-ip>/login` and **create the owner account**: the setup key (filled in when you
come from the wizard's last button), an email, a master password and an authenticator app (two-factor is
required for the owner). Without the setup key nobody can claim the owner account, even someone who reaches
the sign-in page first. HyperProx has no password of its own;
you sign in with this vault account from now on.

> There is no recovery for a lost owner master password or two-factor device. Store both safely.

## When an install only half works

Run the diagnostics script and read what it finds. It changes nothing, and it blanks passwords, tokens and keys:

```bash
curl -fsSL https://raw.githubusercontent.com/hyperprox/hyperprox/main/scripts/diagnose.sh | sudo bash
```

It checks the services and containers, the local health endpoints, DNS and HTTPS to everything the install
downloads from (GitHub, Docker Hub, npm, NodeSource, Debian), whether HTTPS is being intercepted by a corporate
proxy or firewall, proxy settings, Proxmox reachability, the firewall, and the install log. The report is saved
to `/tmp/hyperprox-diagnose-<time>.txt`; read it before you share it.

## Removing HyperProx's Proxmox tokens

Proxmox does not delete a token's permissions when the token is deleted: the ACL lines stay behind, and the
node logs `ignore invalid acl token` from then on. HyperProx's installers and the setup wizard remove the ACL
lines first whenever they delete a token. To remove HyperProx's tokens yourself, on any node, do the same:

```bash
pveum acl list                                         # find the lines for root@pam!hyperprox...
pveum acl delete / --tokens 'root@pam!hyperprox-exporter' --roles PVEAuditor
pveum user token remove root@pam hyperprox-exporter
pveum acl delete / --tokens 'root@pam!hyperprox' --roles Administrator   # only if the installer gave it one
pveum user token remove root@pam hyperprox
```

Use your own names if you chose one (`--token-name`), or the wizard's `hyperprox-<hostname>-<install id>`
and its `-exporter`. `pveum user token list root@pam` lists them.

## Updating HyperProx

**From the app.** The **HyperProx** card at the top of Updates is about the HyperProx application itself: the
version you run (also in Settings and at the foot of the sidebar), the newest version on your channel, and what
changed between the two. It is separate from the container HyperProx runs in: that container's operating-system
packages are updated with the other guests further down the page. A small **Update available** chip appears in the
top bar when there is a newer version. HyperProx checks every 6 hours, and when you press **Check now**.

- **Channel.** *Stable* (the default for a full release) offers the newest full GitHub Release that is newer than your
  version and contains the commit you run (never an older one, whatever its tag says). *Beta* (the default while your
  version is a pre-release such as `0.9.0-beta`) offers the same, with pre-releases included. *Developer: track main*
  follows every commit on `main` (or on the branch the install came from, `HYPERPROX_UPDATE_BRANCH`) and only ever
  offers a commit newer than yours; it installs unreleased, unsigned code and is for people who build HyperProx.
  Stable and beta install **tagged releases**, never whatever `main` is. Before you install you see the version, its
  date, **what's new** (the plain-English
  [CHANGELOG.md](../CHANGELOG.md) entries of the version on offer that you do not have yet, with "Before you update"
  first; "No notes for this update yet" and the number of changes when there are none), and flags for breaking
  changes, database migrations, and a keyholder change (which locks HyperProx once, so you sign in again). The
  notes are read from the offered version itself, and commit messages are never shown. After an update, the page
  shows what's new in the version you are running once, until you dismiss it. The top-bar chip's tooltip names
  the new entries too.
- **Install.** **Update HyperProx**: admins only, confirmed on the page; an API token can never do it. It lists
  what will happen and anything that stops it, including an Updates run, a plug-in job or a file copy still going
  (restarting would cut it short). The update runs in a process of its own, so it carries on
  while HyperProx restarts, and the page picks the progress up again when it comes back:
  1. check the disk space; refuse if the install has local changes, another update or a `deploy.sh` is running,
     or HyperProx is locked;
  2. back up the database to `/root/hyperprox-backups/hyperprox-pre-update-<version>-<commit>.sql` (a 0700
     directory of its own; the newest 3 are kept) and note the current commit;
  3. fetch the new version from the configured upstream only, check it is the commit you were shown, that it
     is on the release tag (a tag made under another name is refused) or on `main`, that it contains the commit
     you run, that its version is the one offered, and its signature when the tag is signed; look it over in a
     staging copy, then check it out. A version that does not contain yours (local commits, or upstream rewrote its
     history) is never offered, so an update never moves you to an older commit;
  4. run `deploy.sh` from the new version: dependencies, build, migrations, restart (you stay signed in);
  5. check that the API runs the new commit, the web app answers, and the sign-in page loads through nginx.

  If anything after the checkout fails, it rolls back by itself: the previous commit is checked out, rebuilt and
  restarted. Migrations only go forward, so if the database's record of applied migrations changed, it is
  restored from the backup as well, and the page says so (anything written in between is lost). If that restore
  fails, the API is left stopped on purpose and the page gives the exact commands to recover by hand. Every update is audited at the
  start and at the end, and the end result goes to your notification channels.
- **Roll back to previous version.** The same card has a button for going back. `deploy.sh` keeps the last few
  builds, so a rollback rebuilds nothing: it backs up the database, checks out the commit of the build that was
  live before, and switches to that build with one restart and the same health gate, putting the current build
  back by itself if the older one does not come up. It never restores or changes the database, so it is refused
  when the version you run added a database migration the older one does not have (migrations only go forward);
  in that case update forward instead. It has the same guards, confirmation, audit and notification as an update,
  and an update that was rolled back is not installed again automatically.
- **Settings** (Updates → HyperProx → Settings): channel, how often to check, a notification when an update is
  out (off by default), **Require signed releases** (off by default; always on when trusted keys are configured),
  and **Automatic install** (off by default; releases of the channel you follow, stable or beta, never `main`,
  inside the maintenance window you set (03:00 to 05:00 by default), only with trusted keys configured, never from
  the mirror, and never retried for a version that did not succeed).
- **Where updates come from** is set in `.env`, not in the app: `HYPERPROX_UPDATE_REPO` (default
  `https://github.com/hyperprox/hyperprox.git`; `install.sh` writes the repository it installed from),
  `HYPERPROX_UPDATE_BRANCH` (the branch the developer "track main" channel follows; `install.sh` writes the branch it installed,
  else `main`), `HYPERPROX_UPDATE_MIRROR` (a GitLab mirror, tried when GitHub does
  not answer or its hourly limit for requests without a token is used up), and `HYPERPROX_UPDATE_TRUSTED_KEYS`
  (an SSH `allowed_signers` file or a GPG key file, for signed releases). The self-update needs an install made
  by `install.sh` (a git checkout); it only ever updates HyperProx itself.

How releases are made: [RELEASING.md](../RELEASING.md). To install a particular version in the first place:
`bootstrap.sh --ref v0.3.0` (or `install.sh --ref=v0.3.0`).

**By hand**, as before:

```bash
cd /opt/hyperprox && git pull && bash deploy.sh
```

Only one `deploy.sh` (or in-app update) runs at a time; a second one stops at once and says why.
`deploy.sh` brings per-install settings up to date (`bin/hyperprox-config`, the same step the
installer runs), checks the nginx config, installs dependencies and builds everything **before** it
applies database migrations, so a failed build leaves the database and the running HyperProx as they
were. It then restarts the API and frontend, reloads nginx, checks that `/grafana/` is gated (if it is
not, it stops Grafana and fails), and applies any changed Prometheus and Grafana container settings.
Sessions survive it because the keyholder keeps the unlocked state. If it says the install has no vault
yet, re-run `install.sh` first.
