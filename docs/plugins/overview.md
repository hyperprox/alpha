# Plug-ins

| Plug-in | What it shows |
|---|---|
| Arr Stack | Sonarr, Radarr, Prowlarr and qBittorrent (and Lidarr for music, if you run it) as one pipeline (search, grabbed, downloading, import, library) with live counts; **Needs you** first (everything stuck, failed or blocked, each with one Fix button, or "All good ✓"); a compact **Downloading** list, one line per show, film or artist in the order the downloads really run; one sentence of summary that the plug-in's tile and header share; indexer status dots and health warnings; what is coming up, music releases included; **give up after X tries** on what never arrives, **see what's available** for any missing item, **find a better copy** of anything you have or of a download that is slow or stuck, a **VPN panel** for stacks behind Gluetun, a **Requests** tab for Seerr, **sorting new requests into your folders**, and a **Live TV** tab for Tunarr; the pipeline picture, folder sorting, the raw counts and every table are under **Advanced** |
| Unmanic | One ring per worker with its slots, a caught-up (or stalled) banner, and what is encoding now with its progress |
| MikroTik | A live map of internet, uplinks, router and subnets; CPU, memory, temperature and input-voltage rings; top talkers; port forwards; the log with errors highlighted. Also the per-device and per-interface tables (each device shows its port, or its Wi-Fi network and signal, and what your switch says it is), firewall, WireGuard and neighbours; feeds the bandwidth dials and offers an SSH console. A device using an address outside your own networks is flagged "Address outside your networks" with its hardware address, port, last seen, whether the address was made by software, and whether it is talking. An admin can press "Block addresses that are not yours": after a confirmation that names what will be added, the router gets one list of your networks and one rule at the top of its forward rules that drops traffic from any other address on your network link. Undo removes exactly those two things. An admin can also manage the router from the page: make a device's address permanent (a fixed DHCP address), add, edit, switch off and remove port forwards (listed in plain words, with an extra tick for risky ports such as Remote Desktop, SSH, file sharing or databases), and block the internet for one device, on a schedule if wanted. Every change shows its plan in words first, saves the router's settings, and puts a safety switch on the router that undoes the change by itself if HyperProx cannot confirm it within 90 seconds. HyperProx refuses a change that would cut it off from the router, and the page keeps a change history with an Undo button for each change. It needs a router login that can write, and the plug-in says so if yours can only read |
| Jellyfin | Who is watching and whether each stream is direct play or transcoding (and why), your libraries, what nobody watches and duplicate copies (removed through Radarr or Sonarr, never Jellyfin), and problem cards with fixes: stuck scan, server down, update with changelog. Connected for you when installed from the Catalogue. [More](jellyfin.md) |
| Plex | Read from Plex itself: what is streaming now with each title's cover (progress, direct play, direct stream or transcode), local and remote bandwidth gauges, who watches most, what is watched most, recent history and your libraries. Tautulli is optional and adds hours watched. Plus **Clear-out** (what nobody watches), **Library** (remove shows, seasons, episodes or films) and an optional message when something new is added (see its page in this folder) |
| Home Assistant | Your house as tiles by room, with quick actions, a light dial and a climate dial; plus unavailable entities, low batteries, pending updates and log errors, for each of your Home Assistant instances (see its page in this folder) |
| QNAP | Each NAS's drive bays with SMART health and temperature, volume rings, shares, temperature and load gauges, fans and firmware, with a quick SMART test, and restart and shut down behind the confirm step, for each of your NAS, a remote one included (see its page in this folder) |
| ASUS router | Stock Asuswrt or Merlin, without Home Assistant: model, firmware, uptime, CPU and RAM; internet status with live down and up rates; each Wi-Fi band with its network name, channel and clients; connected devices with connection, signal and time online; what needs attention; reboot behind the confirm step (see its page in this folder) |
| Proxmox Backup Server | Each backup server's datastores as gauges (used, deduplication, GC), every backup group as a tile that turns red when its newest snapshot is older than you allow, the prune, GC, verify and sync jobs, failed tasks of the last day, and which cluster guests have no backup there, with verify now behind a confirmation; read-only unless you turn on backup management, which adds deleting, pruning and clean-up (see its page in this folder) |
| HAProxy | Each HAProxy's backends and servers with their state, traffic and problems, each with a fix button, and a way to put a server back in service, drain it or change its weight (see its page in this folder) |
| NGINX, Caddy and Envoy | Each web proxy as a health ring with its version, active connections, share of failing requests, certificates and what needs attention, each problem with a confirmed fix such as reload, test the configuration, start or renew certificates (see its page in this folder) |
| Pi-hole and AdGuard Home | Each DNS blocker as a shield with the share of queries blocked, a 24-hour chart, the domains blocked most (an Allow button each), the busiest devices (hideable), each upstream DNS server with its state and answer time, how old the block lists are, and whether blocking is on; every problem has a fix button (see its page in this folder) |
| 3proxy | A forward proxy: open connections per protocol (HTTP and SOCKS5), traffic, refusals and who used it; restart, users and allowed networks (see its page in this folder) |
| K3s | Each Kubernetes cluster: nodes with CPU and memory rings, pods in trouble (crash loop, an image that cannot be pulled, pending and why, restarting) with their last log lines and a fix for each, workloads with ready against desired, warning events, ingresses and services with their addresses, namespaces, and whether a newer K3s is out. Restart, roll back, scale, delete a pod, cordon, uncordon and drain, each confirmed (see its page in this folder) |
| Package cache | How much of what your guests download comes from the cache, hour by hour, the cache disk, the busiest packages and repositories, which guests use it (by name), and the last clean-up; with Updates' **Use the package cache** switch and a fix button for every problem (see its page in this folder) |
| Immich | The library at a glance (photos, videos, how the storage splits), who uses how much, the server's version and whether a newer release exists, and every job queue as a bar. A paused queue or failed jobs are problems with a fix button each (resume, restart, clear failed jobs): admin only, confirmed first, audited before it runs and read back after. Connected by itself after a Catalogue install with a key that cannot read a photo |
| TurnKey appliances | The generic panel for every TurnKey appliance without a plug-in of its own: version, services (running or failed, each with a restart button), web links (the app, Webmin, the web shell, Adminer), TKLBAM backup status, waiting security updates and where its login is kept in the vault; every problem has a fix button (see the Catalogue page in the features folder) |
| Open WebUI | The models available, whether the Ollama behind it answers (a **Reconnect** button points it at the Ollama HyperProx knows, checked first), and whether open sign-up is off (a **Close sign-up** button). Admin only, confirmed first, audited before it runs and read back after. Connected by itself after a Catalogue install |
| Ollama | Your model server as a shelf of tiles (size, family, quantisation; a glowing ring and the GPU or CPU split on the models loaded now), a one-click speed test per model, who is using it, the models that fit your machine, and pull (with a progress bar), delete, unload restart and **Update to <version>**, each confirmed and audited; every problem has a fix (see its page in this folder) |
| LLDAP | Your directory as avatar tiles with group chips and group bars; add a person, delete one, change groups, make a group, add an email, email a reset link, each confirmed and audited; every problem has a fix, and **Use as HyperProx's sign-in** (the owner's act) makes the groups and fills in the directory settings |
| Authelia | Your sign-in portal: people (disable, enable, add to a group), the last day's sign-ins and failures, configuration health, and restart, each confirmed, audited and backed up; **Use as HyperProx's sign-in** adds an OpenID client and rolls back if Authelia rejects it |
| Authentik | Your identity provider: people (deactivate, groups, recovery link), applications and providers, sign-ins and failures, outposts; **Use as HyperProx's sign-in** makes the provider and application, with the secret going to the vault |
| MeshCentral | Finds npm installs in guests and adds them to Updates. It holds no MeshCentral login, so it does not list your devices |

Each plug-in page opens with a summary header and a bar to jump between plug-ins (each with a health
dot), then the plug-in's own picture of what is happening. Every table it has always had is still there,
folded into **Details** at the bottom, filterable (on the Arr Stack page they are on its **Advanced** tab). The pages follow your light or dark theme, work on a
phone, and stop animating when your system asks for reduced motion. Names on the router page come from
the router (DHCP leases, ARP comments) and, where it has none, from HyperProx's own list of which cluster
guest has which address. On the Arr Stack page, an import blocked because the filenames carry no season
and episode offers **Map by filename**, the same rescue as before.


**Plug-ins connect what they find by themselves.** Every few minutes, and right after HyperProx is
unlocked, it looks at what the service scan and the Catalogue found and connects it, with no button to
press:

- **No key needed** (Unmanic workers, qBittorrent): an empty address setting is filled with the address
  found.
- **A key needed** (an Arr app's API key, a Plex token, Tautulli's key): HyperProx looks in its vault for
  a login whose saved web address is that same server. With exactly one, it uses that key, for that
  server only. With none, the plug-in waits for you. With two or more, the plug-ins page asks you to pick
  one. A web password is never used as an API key: the vault item must say it is a key (a field named like
  "API key" or "token", or an item named that way). A key you saved without its address is left alone.
  Only services found on a guest are connected, and one service seen by name and by IP counts once.
- **Never** a guest tagged `hyperprox-ignore`, a guest on Remote access's "never look inside" list, or an
  address in a subnet listed in `HYPERPROX_AUTOCONNECT_EXCLUDE_SUBNETS` (CIDRs separated by commas or
  semicolons; one entry that cannot be read stops auto-connect altogether); never while either list cannot be
  read; never a setting you filled in yourself. A vault login with no port in its address counts only for
  that scheme's default port.
- **Something you disconnect or clear stays that way.** HyperProx remembers it and shows **Connect again**
  instead of adding it back.

**Disconnecting a plug-in.** A plug-in you set up in its settings (Arr Stack, Unmanic, Plex, MikroTik,
MeshCentral) has **Disconnect** at the bottom of its settings. It forgets every setting and the keys in the
vault, after asking you to confirm; nothing changes on the device itself. The plug-in then
shows as not set up, leaves the dashboard and is no longer read for metrics, and auto-connect does not add
the same address back by itself (**Connect again** does). A plug-in with its own list (Homepage, Nextcloud,
Proxmox Backup Server, QNAP, ASUS, Home Assistant) removes each dashboard, instance or device on its own
page, which also undoes what HyperProx set up there.

**Removed guests.** When a container or VM is removed from Proxmox, HyperProx notices and says so on the
dashboard, the Plug-ins page and the page of each plug-in that was connected to it: which guest, when it was
removed, and what HyperProx still keeps for it. A guest counts as removed only when every node is online and
none lists it on three reads over at least ten minutes, Proxmox answers that its config does not exist, and
never while it is being migrated or restored, so a slow or failed read never starts a clean-up. If several
guests vanish at once, HyperProx asks Proxmox about each: those it says are gone are counted as usual, and
any it will not answer for are named in one alert asking you to check its Proxmox token's permissions. **Clean up** (admin, confirmed first) reads the cluster again first and stops if
it cannot confirm the guest is gone; if another guest has taken its ID, only the old guest's own records go.
It then removes, in one go:

- HyperProx's own records: a connected Homepage or Nextcloud, the Catalogue install record and the login it
  made, the Sites entry, plug-in addresses and keys that pointed at it (only when a fresh scan shows no guest
  uses that address now), the Terminal's saved address, its Remote access and WireGuard entries, a scheduled balancing move, and what auto-connect
  remembered about it. Their vault items go with them.
- The cluster's config, shown line by line first: its HA entry, and its ID in each backup job (Proxmox
  otherwise reports the whole job as failed on every node). Only that ID leaves each job; a job that would
  back up nothing is deleted only if you tick it.
- Separately, and unticked: the proxy host and DNS record its install made. Leave them to keep the name for
  a new install. HyperProx only offers names its own records say it made, never ones guessed from an address.

A backup job that names a guest which no longer exists also sends one alert to your notification channels,
for any guest, including one HyperProx never knew about. Deleting a guest from HyperProx runs the same
clean-up straight away, with the same choice for its proxy host and DNS name.

Each connection is in the audit log as the system, with how it was found and, when one was used, the
vault item's name and id (never its value). **Scan for services** runs a scan now, connects what it can,
and lists only what still needs something; **Use this** fills in an address by hand. A plug-in declares the settings it needs and HyperProx makes its HTTP calls for it, so
the plug-in never reads a credential. The page also lists plug-ins that do not exist yet, each with a
button that opens a pre-filled GitHub issue in your browser.

## Updates

Plug-ins whose software HyperProx can update, or read the version of, show an **Updates** card: Arr Stack, Plex, Jellyfin, Immich, Nextcloud, Open WebUI, Unmanic, Ollama and MeshCentral can be updated from there; Home Assistant, QNAP, MikroTik RouterOS and ASUS firmware are shown with their changelog and a link, and never updated from HyperProx. See [Updates inside every plug-in](../updates.md#updates-inside-every-plug-in).
