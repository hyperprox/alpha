# Pi-hole and AdGuard Home

Both are network-wide DNS ad and tracker blockers: your devices ask them for a name, and they answer "no such
place" for the names on their block lists. Install either from the **Catalogue** (category *DNS and network*).

**What it can do**
- Pause blocking for 5, 30 or 60 minutes, or turn it back on.
- Update the block lists now.
- Allow a domain that a block has broken.
- Switch to upstream servers that answer (the working ones, or Cloudflare, Quad9 or Google).
- Restart it.
- Put it first in the DNS list that new guests get.

**The install.** The container is made, the blocker installed and started, and its admin password generated and
kept in the vault; it is shown once on the result page and never written anywhere else. Pi-hole runs from its official
image, pinned by tag and digest. AdGuard Home runs from one release tarball, checked against the SHA-256 the project
publishes, as a systemd service, and its first-run page is only ever open on the container's own loopback, never on
your network. Both answer DNS (port 53) and show their web page on the container's own address only, not on every
interface. The upstream DNS servers are the ones you type, or, when you leave the box blank, the resolvers the
container was given, which are the ones your cluster already uses.

**Its web page.** By default the web page is reachable on your network only. In the install wizard's *Name & network* step you can
instead give it a public name: pick a domain, a name and a proxy, press **Check this name**, and the review lists the exact DNS
record, proxy host and certificate that will be made (the same code the Websites wizard uses). DNS itself (port 53) is never
published or proxied. The plug-in always talks to the blocker on its own address, not through the public name.

**Nothing else changes by itself.** The install does not touch any other machine's DNS. The result page has a box,
**Point your network at it**: set the DNS server your router hands out by DHCP to the blocker's address (a device
picks it up when it renews its lease), or set it on one device first to try it. Keep a second DNS server out of the
list, or devices use it and skip the blocking. **Use for HyperProx-installed guests** (admin, confirmed first) puts the
blocker first in the DNS list HyperProx gives the guests it creates from now on (Settings, Naming), with the old
servers behind it; guests that already exist are not changed, and one click undoes it. If you have no naming
settings saved yet, it says so instead of inventing them.

**The plug-ins.** Open **Plug-ins, Pi-hole** or **AdGuard Home**. HyperProx connects every blocker it finds on the
cluster by itself (a Catalogue install, or one its service scan sees), signing in once to prove the password before it
saves anything: a Catalogue install uses the generated password from the vault, and one you installed yourself needs
exactly one vault item whose login address is that very address (Pi-hole: its password; AdGuard Home: user name and
password). With none, the page says what is missing; with several, you pick one. A blocker can also be added by hand
(admin, confirmed first). The login goes only to the address it was saved for, and a blocker that refuses it
is not asked again until you save the login again.

| What you see | Where it comes from |
|---|---|
| Queries, share blocked, answer time, devices that asked | The blocker's own statistics |
| Top blocked domains, busiest devices | The same; per-device numbers are hidden from viewers, and an admin can switch them off for a blocker so HyperProx never asks for them |
| Upstream DNS servers with state and time | A test lookup HyperProx makes to each (Pi-hole) or the blocker's own upstream test (AdGuard Home), plus the time the blocker measured for real queries |
| Block lists: entries, age | The blocker; older than eight days is called overdue |

| Problem | Fix button | Who |
|---|---|---|
| Blocking is off or paused | Turn blocking back on | operator |
| (any time) | Pause blocking for 5, 30 or 60 minutes | operator |
| Block lists overdue | Update the block lists now | operator |
| One upstream server does not answer | Use only the ones that answer | admin, confirmed first |
| No upstream server answers | Switch to Cloudflare (or Quad9, Google) | admin, confirmed first |
| It does not answer a test lookup | Restart it (needs the guest it runs in; goes through the leave-alone guard) | admin, confirmed first |
| A site is broken by a block | Allow that domain (you type `Allow <domain>` to confirm) | admin, confirmed first |

Each action reads the blocker again afterwards and says it worked only when the blocker agrees. Every attempt,
refused ones too, is written to the audit log with who did it and what, never a password. API tokens cannot use the
admin actions or add a blocker.
