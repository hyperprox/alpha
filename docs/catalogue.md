# Catalogue

Installs a service you do not run yet into a new unprivileged container, checks that it answers, and
connects it to HyperProx: Nginx Proxy Manager, HAProxy, Ollama, Tautulli, Nextcloud, Jellyfin, Vaultwarden,
Gitea, Uptime Kuma, Homepage, Grafana, Proxmox Backup Server, the Arr Stack, Unmanic, Tdarr, Plex, the 3proxy
forward proxy, K3s, a package cache for Updates ([see its plug-in page](plugins/package-cache.md)), Home Assistant, Immich and Open WebUI (below), and three proxies: NGINX, Caddy and Envoy (see [NGINX, Caddy and Envoy](features/settings.md#nginx-caddy-and-envoy)). Websites are not listed here: they have their own section,
[Websites](features/websites.md#websites), and a banner on the Catalogue page links to it.

**Layout.** The list is compact rows grouped under their category: name, state, one line about it, what a fresh install is given (cores, memory, disk, port) and the Install button. Filter chips above it (All, Installed and each category) work with the search. Press a row for the full description, notes, first login and where it already runs.

**Search.** The Catalogue page has a search box that reads each app's name, category, summary and the words people use for it, so
"google photos" finds Immich, "chatgpt" finds Open WebUI and "smart home" finds Home Assistant. Every word you type has to match.

## Home Assistant, Immich and Open WebUI

Three apps that do their own first-run chores, so you land on a working page and not a setup form. Each shows what it needs
(cores, RAM, disk) before anything is made, keeps every generated password in the vault, can be given a public name with a
certificate (the same DNS record, proxy host and certificate the Websites wizard makes). When an install fails halfway, its clean-up
removes what that install made: the machine or container, its public name, the vault item and the plug-in connection.

- **Home Assistant** runs as Home Assistant OS in a virtual machine, the way Home Assistant recommends, because the add-on store
  and backups only exist there. HyperProx downloads the official image for the node's processor (a pinned release, checked
  against its published SHA-256 before it is used), makes a UEFI machine (2 cores, 4 GB RAM and a 32 GB disk by default, VirtIO
  disk and network, the guest agent on, starting with the node), imports the disk and starts it. Then it completes Home
  Assistant's first-run itself: the owner account with a generated password (in the vault), your home's name, the time zone of the
  node and your choice of units, a long-lived access token for HyperProx, and your Home Assistant plug-in connected with it.
  A fixed address is applied through Home Assistant's own network settings. You can pass a Zigbee or Z-Wave stick in: the wizard
  lists the USB devices plugged into the node you chose (a machine holding one cannot move to another node). HyperProx offers only
  devices the node can do without: a hub, a disk or memory stick (mass storage), a wireless controller, a network adapter and
  anything with a disk or a network interface behind it are shown greyed out with the reason, and everything is checked again
  when the install runs. A serial stick (Zigbee, Z-Wave) is allowed. Two identical devices are told apart by where they are
  plugged in (the bus-port, like 1-2.3). A public name needs Home Assistant to trust the proxy (`use_x_forwarded_for` and
  `trusted_proxies`): HyperProx adds the reverse proxy's own address (and only that, as a single-address entry) through the
  machine's guest agent, checks the configuration, restarts Home Assistant, and then makes the name; the name's own check goes
  through the proxy, which is the proof that Home Assistant accepts it. It never writes back a configuration the agent read only
  in part. On Proxmox 9 the guest agent calls need the VM.GuestAgent.FileRead and VM.GuestAgent.FileWrite privileges for
  HyperProx's token. If it cannot do this, it says exactly what to add and leaves the name for you.
- **Immich** is your own photo and video library, like Google Photos. It runs Immich's server, its machine-learning service, PostgreSQL
  with the vector extension Immich needs and Valkey, in Docker in one unprivileged container, at a pinned release. You choose where
  the photos live: a new disk, a folder on a NAS, or a folder that already exists on the node (a mounted share, CephFS or a CIFS share);
  HyperProx checks the folder from the node, and that the container's user can write there, before anything is made. Hardware
  acceleration is offered only for what the chosen node really has: Intel or AMD graphics (video conversion, and recognition on
  Intel) or an NVIDIA card (both), and the wizard shows what the node has. HyperProx makes the administrator account itself, makes an
  API key for itself that can read the numbers and look after the job queues and cannot open a photo (five permissions: server
  statistics, the update check, reading the queues, pausing and resuming them, and the one Immich asks for to clear failed jobs),
  and turns on hardware video
  conversion in Immich's settings. A public name gets no upload limit and ten-minute timeouts, so large videos from a phone go through.
- **Open WebUI** is a ChatGPT-style page for the models you run yourself. It runs in Docker in an unprivileged container at a pinned
  release. It is pointed at the Ollama HyperProx already knows (the one installed from the Catalogue or connected on the AI page), or
  one you name, checked to list its models before anything is made; with none, the install offers to install Ollama next, and the
  plug-in connects the two. The administrator is made on Open WebUI's first start from a generated password, which HyperProx then
  blanks in the install folder (it stays in the vault). Open sign-up is off and new accounts start as pending, so the administrator
  invites people. Open WebUI has no read-only API keys: a key is its owner's whole login. HyperProx's key is limited to the few
  paths its plug-in uses (the version, the Ollama connection and its models, and the administrator settings page, which can change
  Open WebUI's settings), using Open WebUI's own endpoint list; that list applies to every API key on that Open WebUI. A public name gets websockets, no response buffering and long
  timeouts, so answers appear as they are written.

The Immich and Open WebUI plug-ins are described under [Plug-ins](plugins/overview.md#plug-ins). The install wizard, the vault and the plug-in
connection follow the same rules as every other Catalogue install; a connection that already follows another Immich or Open WebUI
is left alone, and the new one's key is kept in the vault.

**Already running?** For admins, the Catalogue page looks for each app on your cluster before offering it.
It asks the places HyperProx already knows serve the web (every enabled proxy host's forward target, and
running containers listening on port 80 or 443, the same list as [Add an existing site](features/websites.md#add-an-existing-site))
one read-only question per app: Nextcloud's `/status.php`, Jellyfin's `/System/Info/Public`, Gitea's
`/api/v1/version`, Vaultwarden's `/api/config` (or `/alive`), Grafana's `/api/health`, Uptime Kuma's
`/api/entry-page`, Homepage's start page, Ollama's `/api/tags`, Immich's `/api/server/config`, Open WebUI's `/api/config`, Home Assistant's `/manifest.json`, Tautulli's sign-in page, Nginx Proxy
Manager's `/api/`, HAProxy's own "no server is available" page, Proxmox Backup Server's web page, Unmanic's worker list and Tdarr's start page, Caddy's and
Envoy's `Server` header, and the health answer only the Catalogue's NGINX gives. Each is a plain GET with no login, no cookies and no redirects followed, a 3-second
timeout and at most 64 KiB read; a proxy target is asked with the public name as its Host header, as the
proxy would, and an internal certificate is not checked. A recipe found this way says **Running on** the
guest and its public name (with the version when the app shows one) and offers **Open**; **Install another…**
then asks before it starts the wizard. The answer is kept five minutes (**Look again** asks now). A recipe whose
integration already has an address (Settings) still counts as **configured**, as before.


## LLDAP, Authelia and Authentik

Three sign-in providers, in the **Sign-in** group. Each installs like every other recipe: the same wizard, node placement and naming, a
generated administrator password and secrets that go into the vault before anything runs and are never shown in the notes, the preview
or the log, and a pinned release in Docker in an unprivileged container. When the install answers, HyperProx checks that the generated
sign-in works and connects the app's plug-in for you (one that already follows another install is left alone).

| App | Needs | What it is |
| --- | --- | --- |
| **LLDAP** | 1 core, 256 MB RAM, 2 GB disk | A small LDAP directory (SQLite) with a web page for users and groups. LDAP on port 3890, the page on 17170. |
| **Authelia** | 1 core, 256 MB RAM, 2 GB disk | A sign-in portal with two-factor, plus an OpenID Connect provider. File users, SQLite, mail written to a file. Configuration is in `/opt/authelia/config`. |
| **Authentik** | 2 cores, 2 GB RAM (4 GB recommended), 10 GB disk | A full identity provider (server, worker, PostgreSQL, Redis). The first start takes a few minutes. |

The wizard shows the requirements before you pick a node, warns when a size is below the minimum, and refuses a node that does not have
the free RAM you asked for, as it does for every recipe. Authelia **needs a domain and HTTPS in front of it**: the wizard asks for the
portal address (`https://auth.example.com`) and the cookie domain it sits under, and the "public name" option makes the DNS record, the
proxy host and the certificate. Authelia starts with access control at `deny` (only the portal itself is reachable) and OpenID Connect on,
with one unusable placeholder client the Authelia plug-in replaces later. Authentik is given a bootstrap API token, which stays in the
vault and in the install's private `.env`; the Authentik plug-in is connected with it.

The finished install offers **Use as HyperProx's sign-in**. It is only a link to the app's plug-in page, where the real button lives:
the owner turns it on there with the master password. Turning this on never unlocks the vault: the owner account still works as the
break-glass sign-in. Existing installs are recognised the way other apps are: LLDAP by its page title, Authelia by `/api/state` and
Authentik by `/api/v3/root/config/`.

## K3s (Kubernetes)

[K3s](https://k3s.io) is a small, complete Kubernetes. The **K3s** entry installs a K3s server; **K3s agent** adds a
worker to a server HyperProx already looks after. When the install finishes, the cluster is running, HyperProx has
its own two accounts in it, and the K3s plug-in page shows it. There is nothing to copy or paste.

- **Pinned, and checked.** K3s v1.37.1+k3s1 (the newest stable release that was at least two weeks old when it was
  picked). The K3s program and K3s's own install script are both downloaded from that release and checked against
  their SHA-256 before they run. Nothing "latest" is ever fetched.
- **An unprivileged container, not a privileged one.** HyperProx's installer makes containers. Most "K3s in a
  container" guides make it privileged, switch AppArmor off and open every device, which is root on the node in all but
  name; HyperProx does none of that. The container stays unprivileged; HyperProx turns on nesting and keyctl from the
  node (as for the Arr Stack) and reads them back, and K3s is told it runs inside a user namespace, so a pod cannot
  change the node's kernel settings. This was tested on Proxmox VE 9 with Debian 13: the node, DNS, the built-in
  ingress and load balancer, metrics and an app behind the ingress all worked, and came back after a restart.
- **What is built in.** Traefik answers on ports 80 and 443 for your ingresses, ServiceLB gives LoadBalancer services
  the nodes' own addresses, local-path gives volumes, and metrics-server gives CPU and memory. Turn Traefik or ServiceLB
  off in the wizard if you bring your own. Swap is off, as Kubernetes expects.
- **Logins stay in the vault.** The admin kubeconfig and the join token are read from inside the new container and
  kept only in the vault (**Plug-ins, K3s, Details** says which item); reveal them there. HyperProx uses the admin login
  once, to make its own two accounts in `kube-system`: `hyperprox-reader`, which can read what the page shows and the
  pod logs and nothing else (never secrets or config maps; HyperProx checks it cannot read secrets before it keeps
  anything), and `hyperprox-operator`, used only for the actions you confirm. Kubernetes permissions cannot be narrowed
  to exactly those actions, so it has the rights they need (changing workloads and their size, deleting and evicting
  pods, changing nodes), and three admission policies HyperProx adds to the cluster narrow it further: through that
  account a workload's pod template cannot change at all except its restart time (so what it runs and what it may do,
  privileges, host access, capabilities, service account, volumes, where it is scheduled, stay exactly as they are),
  and on a node nothing may change except whether it takes new pods. **Roll back**, which does change a template, is
  sent with the admin login instead, only after you confirm it. The kubeconfig
  kept in the vault is rebuilt from the checked parts (address, CA, client certificate); nothing else of what was read
  is kept.
- **A privileged pod is still root on this cluster.** It cannot reach the Proxmox node, but it does control the K3s
  container and the whole K3s cluster. Run privileged workloads only if you trust them.
- **The API stays on your network.** The Kubernetes API (port 6443) gets no public name and no port forward. Publish
  an app through its ingress instead.
- **More nodes.** The finished page offers **Add an agent on another node**. The wizard fills in the server, takes
  the join token from the vault, and recommends a Proxmox node that does not run this cluster yet, so one node going
  down does not take every worker with it. Agents and the server must reach each other on your network (pod traffic
  is routed over the LAN, with no tunnel).
- **Upgrades.** The K3s page says when a newer stable K3s is out. HyperProx does not upgrade it for you yet: drain a
  node, run K3s's install with the new version, uncordon it, one node at a time.
- **Not automatic yet:** a backup job for the container. K3s keeps its state in `/var/lib/rancher/k3s`; back the
  container up in Proxmox.

## Arr Stack

Sonarr, Radarr and the apps around them, in one container, set up and connected to each other for you. When the
install finishes, every app has a sign-in, knows where the library is, and talks to the others. There is no
checklist of settings to copy between six web pages.

**Pick the apps.** The first step of the wizard shows one card per app, with one line on what it does:

| App | What it does | Ticked to start with |
|---|---|---|
| Sonarr | Finds and downloads TV shows | yes |
| Radarr | Finds and downloads films | yes |
| Prowlarr | Keeps your list of indexers (the sites that list releases) and shares it with the others | yes |
| qBittorrent | Downloads torrents | yes |
| SABnzbd | Downloads from Usenet, if you have a Usenet provider | no |
| Bazarr | Fetches subtitles for what Sonarr and Radarr download | no |
| Lidarr | Finds and downloads music | no |
| Seerr (formerly Jellyseerr and Overseerr) | A page where family and friends ask for films and shows | no |
| FlareSolverr | Gets Prowlarr past the "checking your browser" page some indexers show | no |

Prowlarr stays ticked while Sonarr, Radarr or Lidarr is, because they find releases through it. Bazarr and Seerr
need Sonarr or Radarr, and FlareSolverr needs Prowlarr. A strip at the top adds up the CPU, RAM and disk the
picked apps need, and the size step starts from those numbers (you can still change them). The server checks every
one of these rules again, whatever sends the request.

**A VPN for qBittorrent (optional).** Under qBittorrent you can send it through a VPN, using Gluetun. qBittorrent
then shares Gluetun's network, so if the tunnel drops it has no network at all. The VPN covers qBittorrent only.
Pick your provider from the list, then WireGuard (the private key, and the address if your provider gives one) or
OpenVPN (its user name and password). The login goes into the vault when the plan is checked, in an item of its own for that plan. It is never kept
in the plan or written into the compose file. A plan nobody installs has its login deleted by the next plan with a
VPN that is checked half an hour or more later. At install it moves to the stack's own vault item and into
`/opt/arr/.env` inside the container (readable by root only), where Docker Compose reads it. Every value there
is in single quotes, so a `$` or a quote in a password reaches the VPN exactly as typed. Good torrent speeds need
port forwarding, so other people can connect to you. For Proton VPN, Private Internet Access, PrivateVPN and Perfect
Privacy, HyperProx turns it on and tells qBittorrent each new port. Other providers get a warning that many torrents
will be slow.

**The container.** It is unprivileged and runs Docker Compose in `/opt/arr`, made from the newest Debian template
the node has (or one it downloads first, as for every recipe). The Proxmox API creates it with nesting, as it does for every recipe. An API token cannot set keyctl, a
device or a folder from the node, so HyperProx then does that over the node's saved login: it stops the new
container, gives it keyctl (Docker wants it), the `/dev/net/tun` device when the VPN is on, and the library, then
starts it again and reads its settings back. Every image is pinned to one release, never `latest`, and every app
runs as the same user and group (1000:1000), so all the files in the library have one owner. Gluetun is the one
exception: it runs as root because it changes the network. All the images except Gluetun's (Docker Hub) come
straight from GitHub's registry (`ghcr.io`). They are downloaded one at a time and retried, because registries
turn away a burst of downloads at once. FlareSolverr
gets no port on the container's address at all: only Prowlarr uses it, inside Docker.

**Where the files go.** Everything lives under one `/data` folder, laid out the way the TRaSH guides suggest:
`/data/torrents`, `/data/usenet` and `/data/media/{tv,movies,music}`. Downloads and the library share one
filesystem, so a finished download moves into the library instantly, with no second copy. The library can be:

- **A new disk** on the storage you pick for the container. It is left out of Proxmox backups, because media is
  too big to back up every night.
- **A NAS, over NFS.** The export is mounted on the container's node only (never on every node) with
  `rw,vers=3,hard,timeo=600,retrans=2,_netdev,nofail`, then passed into the container. The fstab line ends with
  `# hyperprox-arr <id>`, so it can be removed again and container 101 never touches 1010's line. fstab is
  rewritten to a temporary file beside it (keeping its mode) and renamed into place; if fstab cannot be read,
  nothing is changed. An SMB/Windows share is refused: turn on NFS for that share.
  NFS storages your cluster already mounts are offered as one-click choices.
- **A folder that already exists on the node,** such as `/mnt/media`. The node resolves it first (following
  symlinks), and what it resolves to is checked: the root folder and anything under `/etc`, `/root`, `/boot`,
  `/dev`, `/proc`, `/sys`, `/run`, `/var` (so also `/var/lib/vz`, `/var/lib/ceph`, `/var/lib/pve-cluster`),
  `/usr`, `/bin`, `/sbin`, `/lib*`, `/tmp` or `/opt` is refused, as is another container's `/mnt/hyperprox-…`
  mount. This is checked when the plan is checked and again on the node just before the folder is handed in, and
  the container gets the resolved path, not a symlink.

For a NAS or a folder, the check before anything is made looks at it from the node (a read-only test mount for a
NAS). The apps write as uid 1000 inside the container, which is uid 101000 on the node and the NAS, so that user
must be allowed to write there. A container that uses a NAS mount or a node folder cannot be moved to another node.
You can also keep downloads on the container's own disk (useful when the NAS is slow). The wizard then warns that
downloads and the library are on different filesystems, so every finished download is copied, not moved, and takes
twice the space until the torrent is removed.

**What setup does.** Each step makes its change, then reads it back from the app itself. A step only counts as done
when the read-back agrees. The steps:

1. Waits up to five minutes for every app to answer.
2. Checks that the downloads and the library are on one filesystem and that the apps can write there.
3. Reads each app's API key from the file it writes on first start (Sonarr, Radarr, Prowlarr and Lidarr's
   `config.xml`, Bazarr's `config.yaml`, SABnzbd's `sabnzbd.ini`), proves the key opens the app, and saves it in the
   vault item `apps/arr-stack-<id>`.
4. Turns on sign-in everywhere, with one user name for every app (made up as `media-` plus six letters and digits,
   unless you choose one) and a generated password. Sonarr, Radarr, Prowlarr and Lidarr get forms sign-in, required
   for every address; Bazarr gets form sign-in. Each app is then asked something with no key and no cookie, and must
   turn the request away. Bazarr's API always wants its key, so for Bazarr the test is its page instead: with sign-in
   off it hands its API key to anyone who opens it, and signed out it must not. One restart is allowed for an app that needs it; if it is still open, the install fails.
5. qBittorrent: reads the one-time password it prints in its log on first start and replaces it, saves downloads to
   `/data/torrents`, adds the categories `tv`, `movies` and `music`, and binds it to the VPN when there is one.
   Only HyperProx's own address may read it without the password (so the Arr Stack plug-in can show downloads);
   a request from anywhere else is checked to be turned away.
6. SABnzbd: turns on sign-in, saves downloads to `/data/usenet`, adds the same categories, and lets the other apps
   call it by its name inside Docker. Its key and the new password are sent in the body of the request, never in
   an address, which logs keep.
7. Adds the library folders: `/data/media/tv` to Sonarr, `/data/media/movies` to Radarr, `/data/media/music` to Lidarr.
8. Adds qBittorrent and SABnzbd to each of those apps with its category. Each app tests the connection before it
   saves it, and it is tested again after.
9. Adds Sonarr, Radarr and Lidarr to Prowlarr, so every indexer you add there reaches them. FlareSolverr, if picked,
   is added as an indexer proxy for indexers tagged `flaresolverr`.
10. Connects Bazarr to Sonarr and Radarr.
11. Seerr (formerly Jellyseerr and Overseerr): only when HyperProx knows a media server to sign it in with: the Plex
    plug-in's server and token, or the Jellyfin plug-in's address, API key and an administrator's sign-in (all kept in
    the vault). Then Seerr starts, signs in with that account (which becomes its owner), turns on the libraries, adds
    Sonarr and Radarr, and finishes its own setup. If both Plex and Jellyfin are known, Seerr reads the one you pick in
    the picker, and Plex when you pick nothing. A Jellyfin whose administrator sign-in is not saved yet counts as not
    known, because a Jellyfin account can only be signed in with a password. Without a media server, Seerr is installed
    but not started, because a Seerr nobody has signed in to belongs to whoever opens it first. Connect Plex or
    Jellyfin in HyperProx, then press **Finish Seerr** on the Catalogue page. That does the same start and sign-in at
    once, and needs an admin and a confirmation. If it fails, Seerr is stopped again. The Catalogue's search finds the
    Arr Stack by typing jellyseerr, overseerr or requests.
12. Points HyperProx's Arr Stack plug-in at the new Sonarr, Radarr, Lidarr (if picked), Prowlarr and qBittorrent. If
    the plug-in already reads a stack, it is left as it is, except that a Lidarr you picked is added to it when the
    plug-in has no Lidarr address or key yet (an address or key already there is never replaced). The Plex plug-in has no Arr setting of its own: where it reaches
    Sonarr or Radarr, it does so through the Arr Stack plug-in, so it follows this step.

**If setup fails at any step,** every app is stopped (`docker compose stop`, or the whole container when that does
not work) before the install is marked failed, and the message says so: a half set up app may have no sign-in
yet. The message carries only what failed and the app's answer code, never the page the app sent back, and any
password, key or VPN login is blanked out of it.

The finished page shows the sign-in once and a button for each app. The password, the API keys and the VPN login
stay in the vault.

**Public names (optional, off to start with).** You can give apps a public name each, under one of your domains and
through one of your proxies. Each name is checked like a website's (no existing DNS record, a proxy that can get a
certificate) when the plan is checked and again just before install. Then HyperProx makes the proxy host, the DNS
record and the certificate, and checks the public address. qBittorrent, SABnzbd and FlareSolverr are never given a
public name: download clients stay on your own network. Every published app keeps its own sign-in.

**What is left for you,** because only you have it: your indexers (add them once in Prowlarr), your Usenet
provider's server and login in SABnzbd, and the subtitle languages you want in Bazarr.

**Already running?** A Sonarr, Radarr or Prowlarr behind a proxy host shows the Arr Stack as **Running on** that
guest. HyperProx reads its sign-in page (`/login`), whose title names the app, or its start page when sign-in is
off. One reached only on its own port, with no proxy host, is found by the Arr Stack plug-in's own discovery
instead. Once that plug-in has a Sonarr address, the Arr Stack counts as **configured**.

**Clean-up.** Removing a failed install also removes the public names it made and its NAS mount on the node (the
mount and its fstab line; the files on the NAS are not touched).

## Unmanic and Tdarr from the Catalogue

Two apps that convert your video library to a smaller format (for example HEVC) using a GPU, each with a second
entry for adding more machines. Both are installed with the same picker, the same library layout as the Arr Stack
and the same safety rules; they differ in how the work is shared.

| Entry | What it is |
|---|---|
| **Unmanic** | One container with Unmanic in it. Your library is mounted in it. |
| **Unmanic worker** | An extra Unmanic on another node that takes jobs from the first. |
| **Tdarr** | One container with the Tdarr server and one Tdarr node beside it. |
| **Tdarr node** | An extra Tdarr node on another node, for a server you already run. |

**Hardware.** HyperProx looks at the node you pick in step 3 (the same read-only look the Infrastructure page
uses) and shows what it has: Intel or AMD graphics (VAAPI), an NVIDIA card whose driver is already loaded on the
node, or nothing. The picker offers **Automatic** (Intel or AMD first, then NVIDIA, then the CPU), **Intel / AMD**,
**NVIDIA** and **CPU only**. A choice the node cannot honour is refused in the preview; it is never swapped for
another one quietly. Intel and AMD graphics are shared (the render device only) with Proxmox's own `dev` setting, together with the node's
render group number (read from the node, not assumed), so the app's user may open the device. NVIDIA is shared
the same way (the control node, the compute node and the first card only), and the container gets NVIDIA's user-space libraries at exactly the node's driver version (they must
match). NVIDIA's installer runs as root, so it is checked against a SHA-256 pinned in HyperProx first: only listed driver versions are accepted, and any other is refused in the preview with a plain sentence. HyperProx never installs or changes a driver on a node. On the CPU the preview warns that it is much
slower and that more than one worker only makes each one slower.

**The library.** The same three choices as the Arr Stack: a new disk, a NAS over NFS (mounted on the container's
node only, with the same fstab line that carries the container's id), or a folder that already exists on the node.
Inside the container the library is `/data/media`, the folder the Arr Stack fills, so both work on the same files at
the same paths. Unlike the Arr Stack, these apps replace files in place, so the container's user (uid 1000 inside,
101000 on the node and a NAS) must be able to write there. For a folder the preview writes one empty file there as
that user and removes it; the install tests a write again and stops with a plain message if it fails. Tdarr's
server and every node must see the library at exactly the same text path, which is why every Tdarr container
gets `/data/media`.

**Scratch space.** Unmanic's cache and Tdarr's `/temp` are on the container's own disk, never in your library: a
conversion writes its whole output there first. Size the disk in step 2 to at least twice your largest file. A
Tdarr server and its node share one `/temp`.

**Unmanic.** After the install HyperProx waits for Unmanic, points its first library at `/data/media` under the name
Media (scanned once a day if you leave that on) with **no plug-in enabled**, so nothing about your files changes
until you choose what to do in Unmanic, sets the worker count (two suits a GPU), and connects HyperProx's own Unmanic
plug-in: the first empty worker address in the plug-in is filled, a taken one is never replaced. Each change is read
back from Unmanic. Unmanic's free tier allows two libraries; this uses one.

**More Unmanic workers.** Unmanic calls them remote installations. Your main Unmanic sends a file to the worker, the
worker converts it on its own hardware and the result comes back, so a worker needs no library of its own but every
file crosses the network twice. On a 1 Gb network that can be the limit. HyperProx links both sides: the main one
sends tasks to the worker and the worker accepts them. The main Unmanic is changed once, to add that link; if the
main one already had it, it is left exactly as it was. Removing a worker later does not remove its link on the main Unmanic: delete it there, under Settings, Link remote installation.

**Tdarr.** The server (web page on port 8265, nodes connect on 8266) does no encoding itself. After the install
HyperProx waits for the server and for its node to register, and shows the server's address. HyperProx has no Tdarr
plug-in yet, so it only links to Tdarr: add your library folders (for example `/data/media/tv`) under Libraries
in Tdarr. When Tdarr's node list cannot be read, the step says so instead of failing.

**More Tdarr nodes.** Add a **Tdarr node** on another cluster node, with that node's own hardware detected. The
preview asks the server to answer, reads its version and runs the node of the same version (Tdarr refuses a node of
another version without saying why), and checks from the new node that the server's node port (8266) is reachable.
The node uses its container's own network so the server can call it back. Give it the same library source as the
server: the same NAS export, or a folder at the same place on that node.

**Safety.** Neither app has a sign-in here, so each is reachable by anyone on your network. HyperProx gives them no
public name and no port forward, and nothing is put in the vault because nothing is generated. A clean-up of a failed
install removes only what that install made: its container, its NAS mount line (matched exactly by the container's
id at the end of the line, so 101 never matches 1010) and, for an Unmanic worker, the one link it added to the main
Unmanic. A file or folder that existed before is never removed. Neither entry can be installed into an existing
container, because only the wizard sets up the node-side devices and mounts.

**Already running?** Unmanic is found by its worker list (`/unmanic/api/v2/workers/status`) and Tdarr by its start
page; the worker and node entries are not looked for, since they look like the app they join.

## Plex Media Server from the Catalogue

One container with Plex Media Server in it, from Plex's own apt repository (not Docker). It uses the same picker as
Unmanic and Tdarr, so the graphics choice, the library choice and the safety rules are the ones described above;
this is what differs.

**The build.** HyperProx installs one exact Plex build, the one the repository carried when it was last checked,
never "the latest". The repository's signing key is checked against a pinned SHA-256 before it is trusted. If Plex has
since removed that build from the repository, the same build is fetched from the repository's pool and checked
against a pinned SHA-256 of the package; if Plex no longer publishes it, the install stops and says HyperProx needs
updating. After the install, apt in the container updates Plex like any other package.

**Order.** HyperProx turns hardware transcoding on and adds the libraries before it claims the server, because a claimed server turns away requests that carry no token. If it is refused anyway, it asks again with the server's own token, read from the vault, once the plug-in is connected.

**No Docker settings.** Plex is a package, so its container is an ordinary unprivileged one with no nesting and no keyctl (checked: Plex runs in such a container).

**Claiming the server, in the flow.** Step 1 has **Sign in with Plex**: the 4-character code to enter at
plex.tv/link, the same sign-in the Plex plug-in's page uses. HyperProx keeps the account's token in memory only
(never stored, logged or sent to the page), asks plex.tv for a one-time claim code at the last moment (it lives about
four minutes), gives it to the new server's own address, and reads `/identity` back until it says claimed. The
sign-in is dropped when the install ends, after 25 minutes, or when HyperProx locks, and only the person who made it
can use it. Without signing in, the server is installed and left unclaimed on your network, and each skipped step
says why. If plex.tv or the server refuses the claim after the package is installed, the install still finishes and
that step says what happened, because the server works.

**The Plex plug-in connects by itself.** Once plex.tv lists the new server under the account, HyperProx saves its
address and the server's own token as the Plex plug-in's settings, through the normal settings save, so the token goes
in the vault. What is saved is the token plex.tv lists for that server; for a server you own, Plex may make that the same token as your account's own, so treat it like your Plex password (it is in the vault, never in a settings file, and an existing Sign in with Plex on the Plex page saves exactly the same thing). The Plex page (now streaming, Clear-out, Library) works at
once.

**Graphics.** Intel or AMD graphics: the node's render device is shared with the container, and a group with the node's
render group number is given to Plex's user. NVIDIA: only for a driver version HyperProx has a pinned installer
checksum for, and the container gets exactly the node's version of the user-space libraries; any other version is
refused in the preview, and the GPU page is the way for a card HyperProx cannot match. HyperProx switches Plex's
hardware transcoding setting on; Plex uses it only for an account with a Plex Pass.

**The library.** Inside the container it is `/data/media`, owned by uid 1000 like the Arr Stack's files. Plex only
reads it, so a read-only folder or share is accepted (the preview says it cannot make the `movies` and `tv` folders
there). When the library is writable the `movies` and `tv` folders are made, and a **Movies** and a **TV Shows**
library are added where those folders exist, read back from Plex's library list. A library of the same name or
folder that is already there is left alone.

**Public name.** None. Plex's own remote access needs port 32400 forwarded to the container on your router, or a
proxy host you add yourself.

## 3proxy from the Catalogue (a forward proxy)

A forward proxy lets the devices on your network go out to the web through one place. **3proxy 0.9.9.2** (under
**Forward proxy**) is a small proxy that speaks HTTP (port 3128) and SOCKS5 (port 1080) at once; either can be
turned off. It comes from the project's own Debian package, checked against the SHA-256 the project publishes,
installs in about a minute and runs as an unprivileged user.

**Locked down from the start.** An open proxy is found and abused within hours, so it starts shut:

- **Sign-in always.** Every request needs a user and password. The first user's password is generated, kept
  in the vault and shown once after the install (and any time through the vault). HyperProx never puts it in a
  log, a message or a command line.
- **Only your network may use it.** You pick the networks at install (default: the network the container is
  on). Each must lie wholly inside 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16 and be written as its network
  address (10.0.5.0/24, not 10.0.5.7/24).
- **Only on your network.** It listens only on the container's own address. HyperProx refuses to install it on
  a public address, and the install script checks again inside the container.
- **It cannot be turned on your own services.** Addresses on your network are refused unless you allow them;
  the proxy itself, loopback (by address or by name), link-local (cloud metadata) and multicast are always refused.
- **HTTPS tunnels go only to port 443**, SOCKS never connects to port 25 (mail), and at most 256 connections are
  open at once.

The install finishes by proving it: from the proxy itself, a request without a password must be refused, one
with the first user's password must work, a tunnel to another port must be refused, and the proxy must refuse
to reach itself, localhost and your network. A proxy that fails this is not handed over. Then its plug-in connects
it by itself (see [3proxy](plugins/3proxy.md#3proxy-forward-proxy) under Plug-ins). Do not forward a port to it from your router.

## Proxmox Backup Server from the Catalogue

**Proxmox Backup Server** installs into a new unprivileged Debian 13 container (2 cores, 2 GB of memory
and a 10 GB root disk suggested). The script fetches the Proxmox archive key over `https`, checks it
against its published SHA-256 before apt trusts it (it stops if the file differs), and installs
`proxmox-backup-server` from Proxmox's `pbs-no-subscription` repository for trixie. The package adds
Proxmox's enterprise repository, which refuses updates without a subscription; the install switches it off
(`Enabled: no`), so later updates in that container work.

A backup server on the same cluster it backs up is not an off-site copy: if the cluster is lost, its
backups go with it. So the wizard's first step asks where the backups live:

- **On a NAS** (recommended, and the default): an NFS export on a NAS or another machine, the only
  choice that survives losing the cluster. A NAS HyperProx already knows is listed (each NAS the QNAP
  plug-in reads, and each NFS server the cluster already uses as storage); pick one and its NFS exports
  are read from a node with `showmount`, or type the address and export. **NFS only, never SMB/CIFS**: PBS
  names every snapshot after its time, which contains `:`, and SMB cannot store that, so the datastore
  breaks. An SMB address or share is refused.
- **A disk on this cluster**: a new disk of the size you give, on the same storage as the container,
  mounted at `/mnt/datastore/<name>` and left out of the container's own backups. The review repeats
  that this is not an off-site copy.

For a NAS, the review (preview) mounts the export read-only on the chosen node for a moment and checks
that it can be reached, that it has at least the free space you asked for, and whether it already holds
a PBS datastore. An existing datastore is never wiped or re-initialised: tick **Re-attach the existing
datastore** to use it as it is, with its backups, or pick an empty export. An export with other files in
it is refused. On install, the export is mounted on **that node only**, at `/mnt/hyperprox-pbs/<id>`, by
one line in its `/etc/fstab` (`rw,vers=3,hard,timeo=600,retrans=2,_netdev,nofail`; `nofail` means a NAS
that is off when the node starts does not hang its boot), marked `# hyperprox-pbs <id>`, and passed into
the container at `/mnt/datastore/<name>`. The container is unprivileged, and an unprivileged container
cannot mount NFS itself, so the node mounts it. Removing a failed install takes the line, the mount and
the folder away again, and so does deleting that container later from HyperProx (a guest's **Delete**); the
NAS's files are never touched, and another container with the same ID is never changed. The fstab line is
matched exactly (CT 100's line never matches CT 1000's) and fstab is replaced in one step, never rewritten in
place. Because the mount is on one node, that container cannot be migrated to another node as it is; the
wizard says so.

**Permissions on the NAS.** PBS writes as the user `backup` (uid 34) inside the container. The container
is unprivileged, so on the node and on the NAS that user is uid 100034 (34 + 100000), group 100034. The
export must let uid 100034 create files and folders, or squash every user to one that can. PBS sets
0755 on the datastore folder and 0750 on `.chunks` itself, so the export must not rewrite modes. The
install tests a write as `backup` before it creates anything, and stops with this explanation if the
write fails.

The datastore is created with `proxmox-backup-manager datastore create`, with default jobs you can change
later in PBS: prune every day (keep the last 3, 7 daily, 4 weekly, 6 monthly), garbage collection every
Saturday, and a verify every Sunday. Then setup does the chores, each step reported and read back:

1. **Pin the server's certificate**: the fingerprint the server reports from inside the container must be
   the one port 8007 presents; it is pinned.
2. **Check :8007 answers and the datastore is readable**: a sign-in as `root@pam` with the generated
   password, and the datastore's status.
3. **Make the backup token for Proxmox VE**: a user `pve-backup@pbs` with a token `pve`, given
   `DatastoreBackup` on that datastore only.
4. **Make HyperProx's read-only token**: a user `hyperprox@pbs` with a token `readonly`, given `Audit`
   on `/`.
5. **Connect the PBS plug-in**: the server is added to the plug-in with the read-only token and the pin,
   and read through it.
6. **Add it as storage on the cluster**: only if you ticked it (off by default). Proxmox VE gets a `pbs`
   storage for the server with the backup token and the certificate fingerprint, so backup jobs can use
   it. Nothing is backed up to it until you add it to a backup job.

The `root@pam` password is generated, kept in the vault and shown to you once; both tokens are kept in
the same vault item (`apps/proxmox-backup-server-<id>`) and never shown on the page. A backup server the
PBS plug-in already reads shows as configured; one behind a proxy host is found by its web page.

## HAProxy from the Catalogue

A load balancer and reverse proxy, installed so that HyperProx can drive it and nothing on your network can change
it. Catalogue → Reverse proxy → HAProxy; a small container is plenty (1 core, 512 MB, 4 GB).

What the install does, in order:

1. Adds HAProxy's own Debian repository, checks its signing key against a pinned hash, and installs one exact
   HAProxy release from the 3.4 long-term support line. Later upgrades stay on that line; HAProxy never jumps to
   another branch by itself.
2. Writes a hardened starting configuration: modern TLS settings only, sensible timeouts, HTTP health-check
   defaults, a public frontend on port 80 that answers 503 until it has a rule, and the server name removed
   from answers.
3. Turns on the Runtime API as a local socket only (`/run/haproxy/admin.sock`), never as a network port. The
   stats page listens on the container's own loopback only. The built-in Prometheus exporter answers on port
   8405, for `/metrics` only, and only to HyperProx's own addresses. If HyperProx's address changes, it updates that list
   by itself (checked with `haproxy -c` first).
4. Installs HAProxy Technologies' Data Plane API, checked against the release's published hash, on the
   container's loopback, with a generated password. The password is saved in the vault before the install runs;
   the Data Plane keeps only its hash.
5. Checks that HAProxy answers on port 80, then adds it to the **Proxy page** as a Managed HAProxy (reached
   through its container), connects the **HAProxy plug-in** to it, and adds its metrics to Prometheus.

Every change HyperProx saves to it goes through the Data Plane API as one transaction: `haproxy -c` checks the
whole new configuration first, nothing reloads if it fails, and the previous configuration is put back if a
reload goes wrong.
