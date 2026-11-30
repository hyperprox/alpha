# Package cache (apt-cacher-ng)

When Updates updates many guests, the package cache makes each Debian or Ubuntu package come from the internet
once, not once per guest. Install it from the Catalogue (Apps, Package cache). It goes into its own unprivileged
container with apt-cacher-ng from Debian 13's own archive, and keeps the packages on a disk of its own, sized at
install (50 GB unless you pick another size) and left out of backups, as everything on it can be downloaded again.
It listens only on its own address on your network, on port 3142, and only the networks you pick may use it: the
container's own network unless you say otherwise, private networks only, never wider than their private range
(10/8, 172.16/12 and 192.168/16), and written as the network, not an address in it. HyperProx refuses to
install it on a public address. Its statistics page can stay on your network or be taken off it; its actions (like
the clean-up) always need a password HyperProx makes and keeps in the vault. The install ends with a check run in the
container (it listens only where it should, refuses other networks, fetches a Debian index through itself, passes
HTTPS through, and keeps its actions behind the password), and the plug-in then connects by itself.

**What it can do**
- Start the cache again, and run its clean-up.
- Grow its disk, with a preview first.
- Choose whether Updates uses it: automatically, always or never.
- Repair the setting on every guest, or remove it from all of them.
- Change which networks may use the cache, and whether Proxmox nodes use it too.

**What it caches.** The plain-HTTP Debian and Ubuntu archives that a stock guest uses: `deb.debian.org`, Debian's
security updates, `archive.ubuntu.com` and their mirrors. HTTPS repositories (Docker, NodeSource and the like) cannot
be cached; guests keep fetching those directly. Any other plain-HTTP repository goes direct too: the cache serves only
the archives it knows. Anything sent to it for an HTTPS site gets a tunnel only to a host name on port 443, never to an
address written as numbers; a name that resolves to an address on your network is not refused by apt-cacher-ng itself,
but only your allowed networks can ask. It needs a fixed address (not DHCP), and Updates uses it only while that address
matches the container's Proxmox config.

**Updates uses it by itself.** Updates' **Use the package cache** setting is on the plug-in page, per cluster:
**Automatic** (the default on the home cluster: on while a cache is connected and answering), **On** or **Off** (the
default on a remote cluster). Just before apt runs in a guest, Updates adds one apt setting of its own,
`/etc/apt/apt.conf.d/01hyperprox-cache`, with a small script that names the cache only when it answers within three
seconds and otherwise tells apt to go direct, and only for the Debian and Ubuntu archives it serves. A dead cache never
stops an update, and a sick one (its disk full, or failing its check) is skipped once HyperProx notices.
A guest that already has its own apt proxy is left alone. Turning the setting off takes HyperProx's setting out of
each guest the next time Updates runs there, and **Remove from all guests** does it at once. Proxmox nodes are left
alone unless you also tick **Proxmox nodes too**: then the same single setting is added on a node, and no repository
file is changed and no package is held or released. Every command goes through the same door as Updates itself, so a
guest you told HyperProx to leave alone is never entered.

**The page** shows how much came from the cache (by bytes and by requests) as a flow from the internet through the
cache to your guests, hour by hour over the last 6 hours to 30 days, the cache disk, the busiest packages (by name),
traffic per repository, which guests use it (by guest name; addresses are added up inside the container and never
shown), and when the daily clean-up last ran. Every problem has a button: start it again, run the clean-up, grow
its disk (through the same guest settings change as elsewhere in HyperProx, with a preview first), and **Repair guests'
setting**, which writes the setting again everywhere and checks each guest can reach the cache. Everything is admin
only; changing who may use it, the Updates setting and the actions on every guest also ask you to confirm,
and API tokens cannot change anything here. Every action is written to the audit log first, and nothing is done when
it cannot be.
