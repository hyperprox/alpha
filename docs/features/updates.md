# Updates

Shows pending packages and kernel pins on every node and guest, and runs a full update round: preflight
checks, guests in batches with a snapshot first, Ceph packages levelled across nodes, then nodes one at
a time with HA maintenance mode and `noout` around any reboot. It stops at the first failure.

Ceph is handled with care. OSDs restart one at a time, each checked healthy before the next. Before
restarting an OSD or rebooting a node, HyperProx asks Ceph whether it is safe to stop and checks every
pool's copies: if a pool has only one copy on that node, or a restart would leave too few copies, the
step is skipped for safety and says what would have gone offline. The plan shows this decision before
you run it, and it is checked again right before a reboot. If a restart fails, `noout` stays set and
you get an urgent notification, so Ceph never starts moving data because of it. A node update never upgrades Ceph by itself: HyperProx tries the update first without installing anything, and if any Ceph package would change, it stops and leaves Ceph to its own careful step. Rules
such as "this node only gets `apt upgrade`" or "check these package holds" go in
`config/updates.yaml` (copy `config/updates.example.yaml`). Without a policy file you get dry runs only.
Plug-ins can add app updates for software installed outside apt and Docker; MeshCentral and Ollama are bundled, and each app that is behind has an **Update just this app** button (on the Updates page, on a plug-in's problem card and in the Catalogue's detail drawer) that snapshots its guest, asks once, shows the job live, checks the version and health afterwards, and offers a one-click roll back to the snapshot if the check fails. Tunarr, when it runs in Docker, is also listed there: the Updates page shows when it is behind the newest release, and says that its image is updated by the guest's normal Docker update (HyperProx does not update Tunarr in any other way).

**The HyperProx card.** At the very top of the home cluster's page, before the cluster card, a **HyperProx** card is about the HyperProx application itself, not the container it runs in (that container is one of your guests and its operating-system packages are updated with the others). It shows the installed version and channel, the newest version on that channel (stable releases, beta releases including pre-releases, or the developer "track main" channel), what changed between the two from the changelog, and two buttons. **Update HyperProx** builds the release on the side, switches to it with one restart, checks that the API, the web app and the sign-in page answer, and puts the old build back by itself if they do not; progress is shown live and survives the restart. **Roll back to previous version** switches back to the build `deploy.sh` kept from before the last update (nothing is rebuilt, the database is not touched, and it is refused when the version you run added a database migration the older one lacks). Both are admin-only, confirmed on the page, refused for API tokens, audited, and refused while an Updates run, a plug-in job or a file copy is going. Stable and beta install tagged releases and check the tag's commit at the remote again right before installing; only the developer channel follows `main`. **Settings** holds the channel, how often to check, notifications, signed-release checking and an automatic install for the channel you follow (off by default, inside a quiet window, 03:00 to 05:00 unless you change it). See [Updating HyperProx](../install.md#updating-hyperprox).

The page opens with one card per cluster: one line saying how things stand, three numbers (machines behind, machines with security fixes, and when the next automatic install is), a **Held by policy** note and a **Reboots needed** note when they apply, and one **Update now** button. Update now checks first when the last check is old or partial, says what it is doing while it reads the machines and works out the order, shows exactly what it will do in one question, then runs it in the safe order; if the plan changes before it starts, it asks again. While it runs, the live output sits right under the progress steps (press a machine's name to see only its output), and the run is one table with a row per machine and a column per stage, failures first and finished machines folded. A Ceph warning that clears by itself after a reboot (a monitor clock catching up, say) is re-checked every 30 seconds for up to five minutes before the run pauses. Below it are your **Nodes** (one row each; open a row to see what is pending and, quietly, its reboot, which still asks first), your **Guests** (one slim line each, grouped under their node with a summary on top; open a row to see its packages and apps and press **Update just this**), and one **Schedule** card that says when HyperProx checks, installs, reboots and updates itself. **Edit schedule…** holds the **Install updates automatically** switch (every morning at 08:00, off until you turn it on) and the reboot window; **Check now** reads the machines again on demand. Everything else (Everything or Guests only, Dry run, the policy file, choosing individual packages, the full history, rolling reboots and finding compose projects) is under **Advanced**, closed every time you open the page. A daily check that was skipped while HyperProx was locked runs by itself after you sign in, and a plan you never confirm is cancelled after a day.

**Package cache.** With the package cache from the Catalogue, each package is downloaded once for all your guests:
Updates points each guest's apt at it just before apt runs, with a fallback to going direct whenever the cache does
not answer. Nodes are left alone unless you include them. See [Package cache](../plugins/package-cache.md#package-cache-apt-cacher-ng).

**Choose what to update.** Every node, package, guest, compose project and app is a row in a tree,
each with its own count and preview. Tick any mix, or press **Update this** on one row. The page shows the
order when you confirm, and runs each item on its own, so one failure
stops only what depends on it. A node reboot is never part of an update unless you tick its row. A node
that holds or pins its kernel never gets a kernel, a header package or `dist-upgrade` this way. See
[docs/updates.md](../updates.md#choosing-what-to-update).

**On a remote server or cluster** (its own Updates page, amber, with its name on every card): the
preview is apt's own simulation of the node upgrade (`dist-upgrade` by default, as Proxmox recommends),
showing versions, removals, kernel, firmware and Proxmox VE changes, held packages (never offered) and
whether a reboot will follow. Applying asks you to confirm, and every package is read back
afterwards. A remote node is never rebooted on its own: **Reboot** is a separate action that first shows
which guests will stop. A guest that cannot be snapshotted is updated only when you tick "update without
a snapshot", which shows its newest backup. Choosing what to update and **Find compose projects in every
guest** work there too, through that server's own node logins. The HyperProx card (its own update) and plug-in app
updates are only on the home cluster's page. A remote's rules go in its own `clusters:` section of the
same policy file; without one, safe defaults apply.

**Automatic reboots.** The point is not to press Reboot after a kernel update. Turn on **Automatic
reboots** under **Edit schedule…** on the Updates page (off for a new install), for nodes, guests or both, and pick a window
(03:00 to 06:00 every day by default, in the cluster's time zone). In the window, every node that needs a
reboot (a new kernel, or the node asks for one) is rebooted one at a time, HyperProx's own node last, through
the same safe path as the Reboot button: every node online, quorum kept with the node gone, Ceph healthy and
every placement group clean, `noout` set and HA maintenance on so HA guests move first. A node whose guests
cannot move (a bind mount, a passed-through GPU, a strict HA rule) is rebooted without maintenance and HA
starts them again on it. Guests that were running are checked back afterwards. With **Only when nobody is
watching**, it waits while Plex has streams. Your policy decides what may reboot on its own: only nodes and guests set to
`reboot: auto` (the default is by hand), and the card lists the rest with the reason. A pinned kernel stays pinned,
HyperProx's own guest is never rebooted this way, and guests left alone are never touched. The first problem stops the run
safely and sends one message, with **Make safe** on the card to clear what was left on; otherwise you get one
message when it starts and a summary when it ends (kernel before and after, how long each node was away).
**Reboot now (rolling)** runs the same thing straight away. When you start an update run, you can tick **Reboot
automatically in the next window** (off unless you do) to have that run's own machines rebooted then. Remote clusters are not
rebooted on their own.

**Daily check.** Once a day, and on **Check now**, HyperProx checks every cluster read-only (it refreshes
package lists and asks apt to simulate; nothing is installed) and sends one message to the channels that
take Updates events when it finds something new: per cluster, security fixes first, then package counts
and kernel or reboot flags. The same list is not repeated, except as a weekly reminder. Each Command
center panel shows the last check's count. The check stops for an Updates job, gives each cluster at most
20 minutes, and reads nothing while the policy file is rejected.

A node seen with held packages or a pinned kernel always gets `apt-get upgrade`, never `dist-upgrade`,
unless its policy names it for `dist-upgrade` by name, on every cluster.

**Policy editor.** **Policy** (under Guests, and from every "Excluded by policy" link in the Skipped list) opens a drawer
that edits `config/updates.yaml` for you:

- **Guests:** an Included / Excluded switch with a reason note, **Update while stopped** and **Never start**.
- **Nodes:** upgrade only or full, the package holds a node must keep (add or remove), and the kernel pin it requires.
  A node that names holds or a pin is *protected*: removing a hold, removing or changing the pin, turning protection off or
  giving it `dist-upgrade` asks you to type the node's name first, with a warning.
- **Health warnings:** the Ceph warnings a run does not stop for. `OSDMAP_FLAGS` can never be accepted.
- **Schedule:** on or off, when, and how long the window is.

Every change is confirmed on the page, admin-only, never done by an API token, audited, and checked by the same loader a run
uses before anything is written. The old file is copied to `updates.yaml.bak-<time>` (the newest 20 are kept), the new one is
written atomically with its comments intact, and the drawer shows who edited it and when. If the file changed since you opened
the drawer, the change is refused and you reload. The home cluster only; a remote cluster's policy is still its file.

**Skipped guests.** Each skipped guest says why and what to do: *Excluded by policy* (Edit), *Stopped* (**Update while
stopped?**, or start it yourself and Check again), *Stopped, never start* (Edit) and *Not updated by HyperProx (Windows)*.
With **Update while stopped** on, a full run snapshots the guest, starts it (through HA when HA manages it), refreshes and
upgrades it, then shuts it down again; one that cannot be shut down is reported as a failure. A guest marked **Never start** is
never started, whatever else is set. In the file these are `update_while_stopped`, `never_start` and `note` under the guest's
id, and `protected: true` under a node.

Admin-only. See [docs/updates.md](../updates.md).

## Updates inside plug-ins

Every plug-in with software HyperProx can update has an Updates card, each update shows a changelog with breaking changes highlighted, and **Update all** runs a plug-in's waiting updates one at a time. Firmware (QNAP, RouterOS, ASUS) and Home Assistant are shown with their changelog and a link, never updated from here. See [Updates inside every plug-in](../updates.md#updates-inside-every-plug-in).
