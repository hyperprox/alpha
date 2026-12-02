# Updates

HyperProx can bring a whole Proxmox cluster up to date — nodes, containers, VMs and,
where you allow it, Docker images and apps installed some other way (npm, for one) —
one step at a time, and stop the moment something
is not right. This page is for the operator: what a run does, the policy file, and
what happens when something fails. The design behind it is in
`docs/superpowers/specs/2026-10-06-updates-design.md`.

It works on every cluster HyperProx manages: the home cluster at **Updates**, and each remote server or
cluster at **Updates** on its own page (`/clusters/<id>/updates`, also linked from its Command center
panel). How a remote differs is in [Remote clusters](#remote-clusters) below. A read-only
[daily check](#the-daily-check) looks at every cluster and tells you when something new needs updating.

Everything about Updates is admin-only, reads included: the inventory lists every
pending package and kernel pin on every host. Live progress goes over its own socket,
`/ws/updates`, which only admins can open (the general `/ws` channel is viewer-level, and
these frames carry command output from hosts); a lock closes it. Every job start,
confirmation, resume, cancel and node reboot is written to the audit log.

HyperProx's own update is on the same page, in the **HyperProx** card at the top (home cluster only). It is about
the HyperProx application, not the container it runs in (that container is one of the guests and gets its
operating-system packages like any other): the installed version and channel, the newest version on that channel
(stable, beta, or the developer "track main" channel), the changelog between the two, **Update HyperProx**, which
installs a tagged release through the zero-downtime deploy path and shows its progress live, and **Roll back to
previous version**. It is not part of a run and is not governed by the policy file. How it works and its settings: "Updating HyperProx" in the
README; how releases are cut: `RELEASING.md`.

## Getting started

1. Copy `config/updates.example.yaml` to `config/updates.yaml` and edit it. The file is
   git-ignored. Its location can be changed with `UPDATES_POLICY_PATH`.
2. Open the Updates page and run a **dry run**. It reads what is pending and builds the
   plan; it executes nothing, not even `apt update`.
3. Do a real run with the schedule still off, on a day you are watching.
4. Only then set `schedule.enabled: true`.

Without a policy file the page still shows what is pending and dry runs work, but a real
run is refused. This is deliberate: the built-in defaults are the **safe** ones —
nodes get `apt-get upgrade` and are never rebooted, guests are never rebooted, and no
Docker image is pulled. (The design's example file uses `dist-upgrade` and
`reboot: auto` for nodes; you get those only by writing them into your policy.)

## What a run does

1. **Preflight** (read-only). The cluster is quorate and every node is online and readable;
   every node the policy names exists (a typo would otherwise fall back to
   `nodes.default`); whether the cluster runs Ceph is decided once, from
   `/etc/pve/ceph.conf`, and if it does, Ceph health raises nothing outside
   `ceph.accepted_warnings` — a health read that fails is a failure, never "no Ceph"; HA is settled and no node is in
   maintenance; every node's `/` has at least `min_root_free_mb` free; every node that
   requires package holds or a kernel pin has them. Any failure ends the job before
   anything changes.
2. **Refresh**. `apt update` on every node (through the Proxmox API) and inside every
   managed guest, then the inventory is read again and the plan is built. A **manual**
   run stops here at *awaiting confirmation* so you can read the plan; a **scheduled**
   run carries on.
3. **Guests**, `batch_size` at a time. For each: a snapshot where possible (containers
   with bind-mounted storage cannot be snapshotted; the step says so) →
   `apt-get upgrade` keeping your config files, then `autoremove` → for `docker: auto`,
   `docker compose pull` and `up -d`, then every container running and not unhealthy →
   approved app config changes, then app updates (see [Apps](#apps-installed-outside-apt-and-docker)) →
   the configured `check` URL, fetched from inside the guest → for VMs with
   `reboot: if-required`, a reboot when the guest asks for one. When a guest finishes
   cleanly, its older `hp-upd-*` snapshots are deleted and the newest is kept; snapshots
   with any other name are never touched, and a guest that failed keeps all of them. HA-managed guests are
   stopped and started only through `ha-manager`, never `qm`/`pct`.
4. **Ceph**, only when Ceph packages are pending. The same version is installed on every
   node that has it pending (exact `package=version`, and apt is not allowed to remove
   anything), then daemons restart node by node — all monitors, then all managers, then
   OSDs — and Ceph must be back to the accepted health before the next. Monitors are
   asked `ceph mon ok-to-stop` first. OSDs are restarted **one at a time**, never through
   `ceph-osd.target`, with `noout` set around them and a health gate after each (every
   PG active+clean, or no worse than before the step). See *Ceph restart and reboot
   safety* below. If nodes would install different Ceph versions, neither the Ceph nor
   the node phase is planned.
5. **Nodes, one at a time**, gates checked before each. `apt-get upgrade` or
   `apt-get dist-upgrade` as the node's policy says → Proxmox services active → holds and
   pin checked again. If a reboot is needed and the policy says `reboot: auto`: wait for
   viewers (below), check quorum, Ceph and HA again (the wait can be hours), run the
   Ceph safety check below for every OSD on the node, set `noout`,
   turn on HA maintenance for the node, wait for HA to move its guests, reboot, and wait
   up to 15 minutes for the node to be online **with a new boot id**, every OSD up and
   every PG active+clean, then maintenance off and `noout` cleared. With `reboot: manual`
   the node is marked *reboot pending*. Then old kernels are removed — the running one, a
   pinned one and one fallback are always kept — and the apt cache is cleaned.
6. **HyperProx's container, last.** Upgrading the operating-system packages of the container HyperProx runs in, and rebooting
   the node under it, would kill the API mid-step. Both run as a detached script on a node
   (the container's own node for the upgrade, another node for the reboot) that writes
   its result to `/var/lib/hyperprox-updates/`; HyperProx reads it when it is back.
   HyperProx's own container is `self.vmid`, or else the one container whose name matches
   this host's hostname. Its own images are updated by deploying HyperProx, not by a run.
7. **Report**: what changed, what was skipped and why, and which reboots are pending —
   in the job history, and as one notification (`updates.job.finished`; `updates.job.paused` when a
   run pauses) to the channels under Settings → Notifications that take Updates events.

One job runs at a time, enforced in the database, across all clusters: a job on a remote and a job at
home never run together. Asking for another while one is running, awaiting confirmation or paused
answers `409` with the id of the active job, and names its cluster when it is another one.

## Automatic reboots

The **Automatic reboots** card on the Updates page reboots, on its own, what needs a reboot after updates, so
nobody has to press Reboot. Home cluster only: a remote's nodes are never rebooted on their own.

**Settings** (per cluster, admin only; every change is confirmed on the page and written to the audit log with
before and after; an API token is refused): **nodes** on or off, **guests** on or off (both off for a new
install), the **window** (a start time, 1 to 12 hours long, on chosen days; default 03:00 to 06:00 every day),
the **time zone** it is read in (default the one HyperProx runs in, shown on the card), and **Only when nobody
is watching**. A window that runs past midnight belongs to the day it starts on. They are kept in
`data/updates-reboots.json` (`UPDATES_REBOOTS_PATH`), with no secrets.

**Your policy decides what may reboot on its own.** A node is rebooted automatically only when its policy says
`reboot: auto` (for that node, or in `nodes.default`); with `reboot: manual`, the built-in default, it is left for a
person and the card says so ("your policy says reboot by hand"). `auto_reboot: false` keeps a node out even with
`reboot: auto`. A guest needs `reboot: auto` (or `if-required`) in `guests`; with `reboot: never`, the default, it is
left for a person. HyperProx's own guest is never rebooted this way ("HyperProx itself — reboot it by hand or with a
HyperProx update"). The policy is read again when each machine's turn comes.

**What needs a reboot.** A node, when it says so (`/run/reboot-required`) or when the kernel it would boot is
not the one running: its pinned kernel if it pins one, otherwise the newest installed. A node a run left
*reboot pending* counts too. A guest, when it is managed by Updates, running, and has `/run/reboot-required`
(Debian and Ubuntu), read through the same path Updates already uses to look inside it. A node whose policy says
`auto_reboot: false` is never rebooted automatically and is listed on the card; excluded, `hyperprox-ignore` and
"never look inside" guests are never touched. While automatic reboots are on, such a node's row says *Waiting for
its automatic reboot at (the time)* instead of offering the Reboot button.

**When.** HyperProx looks every 30 seconds. In the window, at most once per local day (changing the start time mid-window does not give the day a second run), when it is unlocked, no Updates job is
active and the daily check is not reading, it reads the inventory again and, if anything needs a reboot, starts
one rolling reboot job. One job at a time still holds for every cluster. When you start an update run, its confirmation offers
**Reboot automatically in the next window**, off unless you tick it (it says when the run will probably need a
reboot). Ticked, the next window reboots, once, only the nodes and guests that run touched (a run that includes Ceph
counts every node), even with the switches off; the policy still decides, as above. The request is audited.

**How a rolling reboot runs.** It is an ordinary Updates job (in the history, live on `/ws/updates`, kept in the
database), with the nodes one at a time in policy order and HyperProx's own node last, then the guests.

1. **Preflight**: quorum, every node online, Ceph health within `ceph.accepted_warnings`, HA settled with no node
   in maintenance, and `noout` not already set. A failure ends the run before anything changes.
2. Before each machine the same gates run again, waiting up to 10 minutes for HA and Ceph to settle after the
   machine before. No reboot starts after the window's end; what is left waits for the next window.
3. **Each node**: the holds and kernel pin are read and must be what the policy requires (a node reboots into its
   pinned kernel; HyperProx never changes pins or holds). Viewers are waited for (below). The cluster must stay
   quorate with the node gone, counted in corosync's votes when they can be read (`corosync-quorumtool`; a QDevice
   counts), otherwise one vote per node, so a plain two-node cluster never reboots a node on its own. Quorum, every
   node online and this check are asked again right before the reboot command; a no clears HA maintenance, then
   `noout`, and nothing reboots. The Ceph safety check runs for
   every OSD on the node (see below). The guests running on it are recorded. `noout` is set and the node goes into
   HA maintenance so its HA guests move off, then it reboots and HyperProx waits for a new boot id, every OSD up and
   every placement group active+clean, then maintenance off and `noout` cleared. If an HA guest on it cannot move
   (a bind mount without `shared=1`, a passed-through device, GPU, PCI or USB, a disk on storage only that node
   reaches, or a strict HA rule that holds it to that node), the node gets **no** maintenance: HA restarts those
   guests in place when it is back (`noout` still guards Ceph). That needs HA's shutdown policy (Datacenter, Options)
   to be `freeze` or `conditional` (the default when none is set); with `failover` or `migrate`, or anything it cannot
   read or does not recognise, the run stops before changing anything and says so. Afterwards every guest that was running is checked back: HA guests come back by themselves, and a
   guest outside HA that was running is started again (unless it is left alone; that is reported).
4. **HyperProx's own node** goes through the handoff from another node, as the Reboot button does. What was running
   there is written into the job first. For an automatic reboot the handoff checks quorum the same way (votes left with the node gone) right before it reboots the node; for a Reboot a person presses it checks only that the cluster is quorate and every node online, as before.
   HyperProx goes away while its node reboots; when it is back and unlocked, the run carries on by itself: it
   collects the handoff's result, checks the guests back and finishes. If HyperProx stays locked for an hour, the run
   is stopped instead of holding the one-job lock, and the card offers Make safe if anything was left on.
5. **Each guest** that still asks for a reboot (asked again right then: a node reboot may already have restarted
   it): HA guests through `ha-manager`, never `pct`/`qm`; others with `pct reboot` or `qm reboot`.

**Only when nobody is watching.** With it on (or with `quiet.plex_streams_block_reboots` in the policy) and the Plex plug-in connected, each reboot waits while Plex reports
streams, asking again every 10 minutes; a Plex that does not answer counts as viewers. When the window ends first,
that reboot and the rest wait for the next window.

**When something goes wrong** the run **stops** (it never pauses half-done waiting for a person), leaves the
cluster as safe as it can, and sends one message saying what happened. A node that did not come back keeps `noout`
and HA maintenance on, as always. The card then shows what this run itself left on and **Make safe**: once the
node is online and the cluster quorate, it turns HA maintenance off for that node, and clears `noout` only when every
OSD is up and in. It is confirmed on the page and audited
before it runs. A HyperProx restart in the middle of any other step stops the run with that reason.

**Messages**: `updates.reboots.started` when a run begins (which nodes and guests, what was left out and why), and
`updates.reboots.finished` with each machine, kernel before and after, and roughly how long it was away, or
`updates.reboots.stopped`. **Reboot now (rolling)** on the Automatic reboots card (under **Advanced**) runs the same engine straight away, waiting for
viewers at most the window's length; optionally every node, not only those that need it.

## Choosing what to update

Under **Advanced**, **Pick individual packages** lists everything that can be updated as a tree: Ceph, each node (its packages one by
one, and a reboot row when a reboot is due), and under each node its guests (their packages, their
compose projects and their apps). Every row has its own count, its exact packages, images or versions,
and a box. Tick any mix and press **Update selected**, or press **Update this** on one row. **Update now**
on the top card, and **Update just this** on a guest's row, go the same way: the order first, then your confirmation. The select buttons tick all
guests, all compose projects, all nodes, or only the security updates.

Before anything starts you see the order it runs in. Guests come before their node, Ceph before the
nodes, and the nodes run one at a time in policy order, with HyperProx's container last. Then you confirm. The job does its preflight and `apt update`, shows the order once more, and waits
for **Confirm**. Starting, confirming and resuming a chosen run are each confirmed on the page, on every cluster, so an
API token can never do it.

What a chosen run will not do:

- **Reboot a node you did not tick.** A node upgrade never brings its reboot along. The reboot row is its
  own choice, and goes through HA maintenance (and `noout`) as a reboot always does.
- **Reboot a node whose holds or kernel pin are missing or cannot be read.** Its reboot row cannot be
  ticked, and a run that asks for it stops at preflight. Every reboot, the Reboot button's included, reads
  the holds and pin again before it sets any flag, and refuses if they are not what the policy requires.
- **Move a kernel on a node that holds or pins one.** One package at a time runs
  `apt-get install --only-upgrade`, with `--no-remove`, after apt's own simulation, each package pinned to
  the version the simulation showed. Packages that were installed automatically stay marked that way. It is refused, with
  nothing installed, when the package is held, when the policy requires it held, when it is a Ceph
  package, or when the node holds or pins its kernel and the package is a kernel, header or kernel
  metapackage. It is also refused when the simulation would remove a package, install a new one or move
  any of those. A whole node that holds or pins its kernel gets `apt-get upgrade`, never `dist-upgrade`,
  whatever its policy says, and no old kernels are cleaned off it. It is not offered as a whole while any
  kernel package (`proxmox-kernel-helper` included) is pending there, and the run refuses if apt's
  simulation would move one. The installed kernels are compared before and after.
- **Touch a node whose holds and pin cannot be read**, or one whose required holds or pin are missing.
  It is refused in the plan with the reason. The rest of the selection still runs.
- **Touch an excluded guest, or one tagged `hyperprox-ignore`.** HyperProx does not look inside it at all,
  and checks both again right before each guest item runs.
- **Act where a backup is running.** An item whose guest or node is being backed up is skipped, and says
  so; choose it again once the backup has finished. The Ceph item pauses the run instead, and goes on
  when you press Resume.

Each item stands on its own. If one fails, the rest of that item stops, and so does anything that waits
for it: a node's reboot waits for its guests and its own update. Unrelated items carry on, and the gates
(quorum, Ceph, HA) are still checked before each node step. A Ceph step or a reboot that fails still
pauses the run, as it always has, and a node that does not come back stops it. Progress, the result and the log are shown item by item, live and in
the history.

Compose projects are read where the policy turns docker on for a guest, or in every running guest when
you press **Find compose projects in every guest** (that runs `docker compose ls` and reads image digests
from the registries). Each project is its own row, by the name Docker gives it, and is updated with that
name and every config file it was started with (`-p` and each `-f`), so two projects in one directory
stay apart. A project found this way is updated only when you tick it. A guest whose policy says
`docker: none` by its VMID is never looked at. Ticking an app approves its update for that one run.

A failed old-kernel cleanup counts as untidy, not unsafe: it does not hold back a reboot that waits for it.

## Remote clusters

A remote server or cluster (added in the Command center) is updated from its own Updates page, which is
amber, with REMOTE and its name on every card, on the plan and in every confirmation. Every request from
that page carries the cluster, and HyperProx keeps a separate runner, policy, inventory and job list for
each cluster, so what you read and what you change are always the same machine. A job planned for one
cluster does not exist for any other: confirming, resuming, cancelling or rolling it back through another
cluster answers "No job". A job is also tied to how HyperProx reached the cluster when it was planned
(its address, certificate and token, kept only as a one-way key); if any of those changed since, the job
is refused and you start a new one.

**What is the same as at home.** Preflight (free space, required holds and kernel pin, Ceph health when
Ceph runs there), `apt update`, the plan, a manual run stopping at *awaiting confirmation*, guests first
with a snapshot where possible, then nodes one at a time, the report and the notifications (which name
the remote and link to its page). Choosing what to update works the same way: the tree, the order shown
before you confirm, one failed item leaving the others alone, and compose projects, read where the
remote's section turns docker on or in every running guest when you press **Find compose projects in
every guest**. That runs through the remote's own logins and script guard; excluded guests, guests with
`docker: none` and guests tagged `hyperprox-ignore` are never looked at, and a chosen project is
re-listed with `docker compose ls` when it runs and updated by its name and every config file (`-p`, `-f`).

**What is different, and why.**

- **The preview is apt's own simulation.** For each node the inventory runs `apt-get -s` (simulate:
  nothing is installed and no lock is taken) for exactly the upgrade a run would do, and shows the
  packages with their versions, anything that would be **removed**, whether a **kernel**, **firmware**
  or **core Proxmox VE** package changes, which packages are **held** (shown as held, never offered),
  and whether a **reboot will be needed** afterwards. Security fixes are marked. Guests are read the same
  way as at home.
- **Nodes get `apt-get dist-upgrade` by default.** That is the upgrade Proxmox recommends for a Proxmox VE
  node (`apt full-upgrade`). apt never installs or removes a held package this way, and a kernel pin
  (`proxmox-boot-tool kernel pin`) stays: a new kernel is installed but the pinned one keeps booting.
  HyperProx never runs `apt-mark unhold`, `proxmox-boot-tool kernel unpin` or
  `--allow-change-held-packages`, on any cluster. A policy section can set a node to `upgrade` and
  require holds and a pin, exactly as at home.
- **A node seen with held packages or a pinned kernel gets `apt-get upgrade`** (on every cluster, home
  included), even when its default is `dist-upgrade`, because `upgrade` never adds or removes a package.
  The preview, the plan and the step say so in words ("pve1 has held packages (...), so it gets apt-get
  upgrade, not dist-upgrade"). Only `upgrade: dist-upgrade` set for that node **by name** in its policy
  overrides this. A node whose holds and pin cannot be read gets `upgrade` too.
- **Never an automatic reboot.** A node whose upgrade needs a reboot is marked *reboot pending*. The
  **Reboot** button is a separate action: it first shows which running guests will stop (and which of
  them will not start again on their own, because they are not set to start at boot), the running kernel
  and the one that will boot, then asks you to confirm. On a one-node server there is no other
  node to move guests to, so they stop until the server is back. HyperProx waits up to 15 minutes for a
  new boot id, then reports the running kernel and which guests came back; a guest set to start at boot
  that is not running fails the step. On a remote with more than one node, HyperProx does not reboot nodes
  (it has no HA support there yet): reboot by hand after moving the guests.
- **A one-node server has no quorum and no HA.** Those gates are skipped and the preflight says so in
  words ("standalone server: no quorum or HA to check (skipped)"). Every other gate runs.
- **Everything is read back.** After a node upgrade, every package is checked at the version the
  simulation promised, holds and the kernel pin are checked unchanged, and the Proxmox API must answer;
  any difference fails the step with a plain sentence ("openssl is not at the expected version", "no
  longer on hold: ..."). The reason, which also reaches the pause message, the audit log and
  notifications, names packages only; versions and anything an error said (addresses included) are in the
  step's output. After a guest upgrade, apt is asked again what it would still upgrade; anything left
  (other than held or kept-back packages) fails the guest.
- **A guest that cannot be snapshotted** (bind-mounted storage, which is usual for a media container) is
  not updated unless you tick **Update without a snapshot** for it. The tick shows the newest backup
  HyperProx can see on that cluster (from its backup tasks, the same ones the Command center reads), and
  says whether that backup was of this guest or a job that may include it. The tick travels with the run
  like an app approval and is written to the audit log.
- **A confirmation for every change.** Starting a run, confirming it, resuming, rolling back and
  rebooting on a remote are each confirmed on the page first. An API
  token can never do that, so a token cannot change anything on a remote through Updates. A dry run,
  reading and cancelling do not ask. (At home these actions are admin-only and audited, as before.)
- **Node logins are the remote's own**, saved under **Edit server, Nodes and logins**, and used only once
  an admin has confirmed the node's host key. Each node is reached on the address saved for it, never the
  one the node reports. Every script HyperProx sends passes the remote script guard, which refuses
  anything naming the cluster filesystem, corosync or `/etc/pve` (the services check after an upgrade
  therefore leaves `pve-cluster` out, and the Proxmox API answering stands in for it).
- **Not on a remote:** scheduled runs (a run starts only when you start it), app updates from plug-ins
  (they use plug-in settings and proxy hosts kept for the home cluster), HyperProx's own update (it updates
  this HyperProx, which never runs on a remote, so its panel is not on a remote's page), Docker pulls in a
  whole-cluster run unless the cluster's section turns them on (a compose project you tick is
  pulled), the Plex viewer wait (the home Plex knows nothing of a remote's viewers), and the Ceph phase. If a node upgrade would change Ceph packages and
  Ceph runs on that cluster, the step refuses; on a server without Ceph, the Ceph client libraries Proxmox
  installs move with the node like any other package.

The remote's policy is its own section of the same file; see `clusters.<id or name>` below. A section
keyed by the cluster's id wins over one keyed by its name. Renaming a server so that a name-keyed section
would start applying to it is refused, and the Updates page lists which section applies to each cluster.
A remote with no section gets the built-in remote defaults described above, even with no policy file at
all. A policy file that exists but does not load stops runs on every cluster, since the broken part may
be the section meant for that remote.

Adding the home cluster again as a remote is refused ("This is your home cluster; it is already managed
as Home"): the same address as the home cluster or one of its nodes, the same certificate, the same
cluster name, the same set of node names, or a lone node with the home node's name and address.

## The simple page and Install updates automatically

The Updates page opens on one card per cluster: a status line, three numbers (machines behind, machines with
security fixes, next automatic install), the **Held by policy** and **Reboots needed** notes when they apply, and one
**Update now** button, with the machines of a run listed while it goes. A machine is a node or a guest; the security
number counts machines, and the security-package count under it counts packages. Below are **Nodes** and
**Guests** (one row each; a node's row opens to its pending packages, first few and a count, and its Reboot, which
still asks first; a guest's row opens to its packages, apps and compose projects, with **Update just this**) and one
**Schedule** card: the daily check, the automatic install, the reboot window and HyperProx's own update, with
**Edit schedule…** (the install switch and the reboot window) and **Check now**. Everything else (Everything or Guests only, Dry run,
the policy file, choosing individual packages, the last check per cluster, the full history,
Automatic reboots with Reboot now (rolling), and finding compose projects) is under **Advanced**, closed on every visit.
**Update now** checks first when the last check is more than an
hour old or partial, then shows the real plan in one question (how many machines, snapshots first where possible and which
guests cannot have one, anything left out, reboots in the reboot window or left for you by hand) and runs it. The
question is bound to that plan's hash: when the run re-reads the plan after refreshing and it is the same, it goes
ahead on that one confirmation; when a machine or step was added, or something is refused or no longer refused, it
stops at "Go ahead" with a plain line. A reboot asked for with the run is queued only once the run starts, so a plan
that is cancelled or expires leaves none waiting. The Advanced path (Update selected, Dry run) is unchanged. **Install updates automatically** (home cluster, off by default, admin, confirmed
and audited) turns on the scheduled run every morning at 08:00 in the cluster's time zone (the Automatic reboots window's), after the busiest hours of the day; choose a reboot window that opens after installs have finished. It is kept in `data/updates-auto.json` and overrides the
policy's `schedule:` while on. `GET`/`PUT /api/updates/auto-install`.

## The daily check

Once a day (default 06:30, local time) and whenever you press **Check now** on the Updates page,
HyperProx checks every cluster, home and each remote, for updates. It is **read-only**: it refreshes
package lists (`apt update`, which installs nothing) on the nodes and in the guests a run would update,
and asks apt to simulate the upgrade; nothing is installed, removed, held, unheld, snapshotted or
restarted. It goes through the same path as a run (each cluster's own connection, pinned remote logins,
the script guard, each cluster's policy, so a home node set to `upgrade` is simulated with `upgrade`),
one machine at a time with a short pause between machines and between clusters.

A cluster is skipped, and the result says why, when it does not answer, while a backup task is running on
it, and while an Updates job is active anywhere. A check that falls while HyperProx is locked is skipped
and logged (the credentials are in the vault). Only one check runs at a time.

**The check gives way.** Before every machine it asks again whether an Updates job has started; if one
has, it stops there and reports the rest as "not checked". Starting a run by hand, or pressing Go ahead or Resume, stops a running check
at the next machine (the run starts once it has). One cluster gets at most 20 minutes; what was not read
by then is listed as not checked and the cluster is marked partial. While a check is reading, a scheduled
run waits for its next time, and Confirm, Resume, Roll back and Reboot answer that the check is running.
**Check now** is admin-only, cannot be started with an API token, and runs at most once every 15 minutes
(it runs `apt update` on every node and guest).

**A check that could not run is owed.** One skipped because HyperProx was locked (after a restart the vault
stays locked until someone signs in), or stopped early because an Updates run was started, runs again by
itself: a short while after unlock, or once that run is over, never while locked and never while a job is
running. An Updates job that merely ends, is cancelled or is waiting for someone's OK (`awaiting-confirm`)
does not stop or skip a check; only a run that is actually running does. An owed re-run holds off while a plan waits for Go ahead. A plan nobody confirms within 24 hours is
cancelled (nothing was changed, audited, the lock released).

**When the policy file is wrong or missing.** A policy file that exists but was rejected turns the check
off (the Daily check card says why) and a Check now reads nothing: the broken file may be the one that
excludes a guest. With no policy file at all, the check reads the nodes only; no guest is refreshed or
looked inside until `config/updates.yaml` exists.

The result is kept in `data/updates-check.json` (names and counts, no secrets) so the **Daily check**
card on the Updates page and the **Updates** line on each Command center panel show it without reading
any machine when the page opens. Each cluster shows when it was checked, how many machines have updates,
how many packages, how many security fixes, and anything that could not be read. Held packages are
counted as *held or kept back, not offered*, never as updates to apply.

Reading every machine takes minutes, so the page never waits for it: the last read of the machines is kept in
`data/updates-inventory-<cluster>.json` and shown at once, stamped with when it was read, while a new read runs behind
it. Some updates are rolled out in stages by the distribution (Ubuntu "phasing"): apt lists them but defers them on a
machine until its turn. The plan says so and a run leaves them for later; a real hold is reported as a hold.

**The message.** When a check finds something **new** since the last message (a package on a machine that
was not reported before; a newer version of a package already reported is not new), one
`updates.available` notification goes to the channels under **Settings →
Notifications** that take Updates events. The same list is not sent again; while it stays unapplied, a
reminder goes at most every `check.reminder_days` (default 7). The message is grouped by cluster, with
"(home)" or "(remote)" after each name, security fixes first (package names only), then each node and
guest with its package count and "kernel update" or "reboot needed" where that applies, held packages as
a count, and clusters that could not be checked. It carries a link to the Updates page when
`HYPERPROX_PUBLIC_URL` is set. It never contains versions, addresses, tokens or command output, and
anything in a name that looks like an address is replaced with `[address]`. It is a **warning** when
security fixes, a kernel or a reboot are involved, and **info** otherwise: a channel on the default
"warnings and critical" setting gets the first kind; set it to "everything" to get every one.

## Ceph restart and reboot safety

Before every OSD restart step and every node reboot, HyperProx reads every pool's
`size` and `min_size`, the CRUSH tree and the PG map, and asks `ceph osd ok-to-stop`
about the node's OSDs. The step does not run when:

- any OSD on the node holds placement groups of a pool with `size=1` (that share of the
  pool has no other copy and would go offline);
- any placement group would be left with fewer than `min_size` copies (its I/O would stop);
- `ceph osd ok-to-stop` does not answer with a clear yes.

Survivors are counted from each placement group's *acting* set: an OSD that is only in the
`up` set is still backfilling and holds no complete copy. Erasure-coded pools are labelled
as such, and a PG left with fewer than `k` shards counts as offline.

**Which OSDs are on the node** comes from three sources that must agree: the CRUSH tree
(the host bucket with the node's name, plus any host bucket holding an OSD that reports
this host, such as a per-device-class bucket), the `hostname` in `ceph osd metadata`, and
the `ceph-osd@` units on the node. If they disagree, if the unit listing fails, or if the
node has OSD units that name no OSD, the layout counts as unreadable. A node counts as
having no OSDs only when all three say so. The layout is also unreadable when the PG map
is not `pg_ready` or a pool has fewer PG rows than its `pg_num` (a freshly restarted
manager can serve a partial map).

Such a step is marked **skipped for safety** with what would go offline — the pool, its
share of placement groups and roughly how many GB — and the report and notification say
so instead of reporting success. A skipped reboot leaves the packages installed and the
node *reboot pending*, for a person to reboot by hand in a maintenance window. If the
layout cannot be read, the step refuses and the job pauses.

**The check is deliberately strict.** It treats every OSD on the node as down at the same
time, for an OSD restart as well as a reboot, even though OSDs are then restarted one by
one. With a CRUSH rule whose failure domain is the OSD rather than the host, a node that
could have been restarted one OSD at a time may be skipped. That is the intended trade:
a skipped restart costs a manual step, a wrong restart can cost data availability.

The same check runs when the plan is built: the plan preview and a dry run show, for each
Ceph restart and node reboot, whether it would run or be skipped for safety and why. It
runs again when the step executes, because the cluster may have changed in between, and
for a reboot once more right before `systemctl reboot`, after HA has moved the guests off.
For HyperProx's own node the handoff script runs that last check itself, against the OSD
set the API checked; a no there is a safety skip with the reboot left pending.

Between OSD restarts the health gate compares by identity, not by count: the restarted OSD
must be up and in with none of its PGs degraded or undersized, every PG must be active,
and no OSD may be down or out, and no PG at risk (`degraded`, `undersized`,
`backfill_toofull`, `recovery_toofull` and the like), that was not already so before the
step. The only OSD map flag that may appear during the step is the `noout` it set; any
other (`pause`, `nodown`…) fails it, whatever `accepted_warnings` says.

If an OSD does not come back, or its restart fails, the step stops and **`noout` is left
set**, so Ceph never marks the OSD out and starts moving data because a restart failed.
A critical notification says that `noout` is still set and why. Only a step in which every
OSD came back clears it.

Outside a step `noout` is never HyperProx's, so a `noout` found at the start of a run, on
Resume, or after HyperProx restarted mid-job was left behind (or set by hand). It is
reported by name, with a critical notification, and nothing restarts or reboots while it
is set. Listing `OSDMAP_FLAGS` in `ceph.accepted_warnings` does not hide it.

**Package scripts.** Node package upgrades and the Ceph install run with a temporary
`/usr/sbin/policy-rc.d` that refuses every start and restart of a Ceph unit, so a
package's `postinst` cannot restart OSDs behind the runner's back or start an OSD a person
stopped on purpose. Any `policy-rc.d` that was already there still decides everything else
and is put back afterwards, also when apt fails. `NEEDRESTART_SUSPEND=1` keeps needrestart
from restarting services after a library upgrade.

## The policy file

| Key | Default | Meaning |
|---|---|---|
| `schedule.enabled` | `false` | Run on the schedule. Needs a policy file that loads. |
| `schedule.cron` | `0 8 * * 3` | Five fields, local time: minute hour day month weekday. `*`, numbers, `a-b`, `*/n`, `a-b/n`, lists. No names (`WED`). |
| `schedule.window_hours` | `4` | How long a reboot may wait for viewers, counted from when the run started executing. |
| `quiet.plex_streams_block_reboots` | `true` | A reboot waits while the Plex plug-in reports active streams. Without the plug-in configured the check passes. |
| `ceph.accepted_warnings` | none | Ceph health codes that do not stop a run. |
| `nodes.default` | `{ upgrade: upgrade, reboot: manual }` | Applies to every node. |
| `nodes.<name>.upgrade` | | `upgrade` (never adds or removes packages) or `dist-upgrade`. A node set to `upgrade` cannot be given anything else. A node that sets `require_holds` or `require_pin` but not `upgrade` gets `upgrade`, never the default's `dist-upgrade`. |
| `nodes.<name>.reboot` | | `auto` or `manual`. |
| `nodes.<name>.order` | | `first` or `last`. Otherwise alphabetical. |
| `nodes.<name>.require_holds` | | Packages that must be on hold (`apt-mark showhold`). |
| `nodes.<name>.require_pin` | | The kernel `proxmox-boot-tool kernel list` must show as pinned. |
| `nodes.<name>.reboot: auto` | | Also lets Automatic reboots reboot the node in the window. `manual` (the default) leaves it for a person. |
| `guests.<vmid>.reboot: auto` | | Lets Automatic reboots reboot the guest when it asks for one (`if-required` does too). `never` (the default) leaves it for a person. |
| `nodes.<name>.auto_reboot` | `true` | `false`: Automatic reboots never reboot this node; it is listed on the card. A person's Reboot still can. Home only. |
| `guests.default` | `{ apt: true, docker: none, reboot: never }` | Applies to every guest. |
| `guests.exclude` | none | VMIDs HyperProx must never touch. |
| `guests.<vmid>.apt` | | Run apt in this guest. |
| `guests.<vmid>.docker` | | `none`, `auto` (pull and restart), or `manual` (report newer images, never pull). |
| `guests.<vmid>.compose_dirs` | | Compose project directories inside the guest; `docker: auto` needs at least one. |
| `guests.<vmid>.reboot` | | `never`, `if-required` (a VM is rebooted right after its update when it asks) or `auto` (Automatic reboots only). |
| `guests.<vmid>.check` | | A URL fetched from inside the guest after updating. |
| `batch_size` | `3` | Guests updated at once. |
| `min_root_free_mb` | `1024` | Preflight minimum free space on each node's `/`. |
| `self.node_order` | `last` | HyperProx's node goes last. |
| `self.vmid` | detected | HyperProx's own container. |
| `check.enabled` | `true` | Run the daily read-only check on every cluster. |
| `check.cron` | `30 6 * * *` | When, in the same five-field form as `schedule.cron`. |
| `check.reminder_days` | `7` | While the same updates stay unapplied, remind at most this often. |
| `clusters.<id or name>` | built-in remote defaults | One remote cluster's own policy, keyed by its id (`c` and ten hex digits, shown in its page address) or its exact name. Takes `nodes`, `guests`, `ceph.accepted_warnings`, `batch_size` and `min_root_free_mb` with the same meaning as above, except that a remote node accepts only `reboot: manual`. No `schedule`, `self`, `quiet`, `apps` or `notify` (unknown keys fail the load). The home cluster is the top level of the file, never a section. Nothing at the top level applies to a remote, whatever its node names. |
| `notify.webhook_url` | none | **Moved.** Read only until the first Owner sign-in of the notifications release, which turns it into the channel "Updates reports" under Settings → Notifications; ignored after that, removed from the parser in a later release. |
| `apps.enabled` | `true` | Look for apps that plug-in providers know (read-only). `false`: no app is looked for, listed or updated. |
| `apps.default` | `manual` | Mode for every app not named below: `manual` (only when approved for a run), `auto` (every run, scheduled ones included) or `off` (listed, never updated). |
| `apps.<app id>` | | Mode for one app, by its provider id, e.g. `apps.meshcentral: auto`. An id no installed plug-in provides is named in the plan's warnings. |
| `guests.<vmid>.apps` | `true` | `false`: do not look for apps in this guest. |

Unknown keys fail the load with the path of the bad key (`nodes.gpu-node.requre_pin:
unknown key`), so a typo cannot quietly switch off a safeguard. A policy that fails to
load is reported on the page and treated like no policy at all.

Not managed, and listed so their absence is visible: excluded guests, stopped guests,
Windows VMs, VMs without the QEMU guest agent, and guests without `apt`.

## The package cache

With the package cache (apt-cacher-ng) from the Catalogue, each package is downloaded from the internet once for
all your guests. Its plug-in page holds **Use the package cache**, one setting per cluster:

- **Automatic** (the default on the home cluster): on while a cache is connected and answering.
- **On**: always, while a cache is connected; each guest still falls back to going direct by itself.
- **Off** (the default on a remote cluster): HyperProx's setting is taken out of each guest the next time Updates runs there.

Just before apt runs in a guest, Updates writes `/etc/apt/apt.conf.d/01hyperprox-cache`, which names
`/usr/local/lib/hyperprox/apt-cache-detect` as apt's `Acquire::http::Proxy-Auto-Detect`. For the Debian and Ubuntu
archives only, the script asks the cache for its own page with a three-second limit and prints its address only when
the cache answers as itself (status 200, 401 or 406); otherwise it prints `DIRECT` and apt fetches straight from the
internet. HTTPS and other sources are always direct. A guest with its own apt proxy (in any apt config file, in either
form, or `http_proxy` in `/etc/environment`) is left alone, and HyperProx's own setting is taken out of it. A dead
cache never stops an update; a sick one (disk 97% full, a failed self-check, or not on the address HyperProx recorded)
is skipped in automatic mode once HyperProx notices, and its setting is taken out until it is healthy again. Whatever goes wrong with this step is one line in the step's log, and apt runs as it would have.

Proxmox nodes are not touched unless **Proxmox nodes too** is on. Then the same two files are written on a node
before its upgrade, and taken out again when it is turned off. Nothing else changes: no repository file, no hold.

**Repair guests' setting** writes it again on every guest Updates looks after and checks each can reach the cache;
**Remove from all guests** takes it out of all of them at once. Both are refused while an Updates job runs.

## Apps installed outside apt and docker

apt and docker only see what they installed. An app installed with `npm install` into a
directory and run by a systemd unit — MeshCentral is the usual example — looks current to
both while it sits a year behind, security releases included. Plug-ins can contribute an
**app-update provider** that finds such an app in a guest and updates it; the Updates
feature treats it as a third kind of update, with the same run order, snapshot, gates,
policy excludes, dry run and one-job-at-a-time lock as apt and docker. Bundled today:
**MeshCentral**, **Ollama** and (read-only) **Tunarr**.

**What the Updates page shows.** An **Apps** panel lists every install a provider found:
guest, app, installed → latest version, a red **security update** badge when the update is
one, the mode (`auto`, `manual`, `off`), and a **pre-flight** badge when something would
go wrong. *Details* shows how it is installed and run (directory, owner, systemd unit), the
release notes for every version since the installed one, any pre-flight issue with the
exact config change offered for it, and how to undo the update. An update waiting for
approval also appears in the plan's warnings, marked **SECURITY UPDATE** when it is one.

**Approving.** In the default `manual` mode an app update is planned only when you tick
*approve* for it. The approval names one install, in one guest, to one version
(`app:<vmid>:<app>:<install>@<version>`); it travels with the run you start, is written to
the audit log, and is shown in the plan (`approved`). If the version or install has changed
by the time the plan is built, it matches nothing and the plan says so. Scheduled runs carry
no approvals: they apply `auto` apps only. Dry runs take approvals too and execute nothing.

**Security flag.** An update is a security update when an advisory affects the installed
version and not the latest (npm's advisory database, and the project's GitHub security
advisories where the provider names the repository), or when the release notes in between
say so (security, vulnerability, CVE, exploit and the like). The line that decided it is
shown with the badge.

**Pre-flight and config changes.** A provider checks, read-only, what would go wrong before
anything changes. A *blocking* issue keeps the update out of the plan — even in `auto`
mode — until it is resolved. When the provider can resolve it, it offers the exact config
change, word for word, with its own approval (`fix:...`): approve that too and it runs as a
separate **App config change** step before the update, after checking the file is still the
one you approved (otherwise it refuses and asks again). It is written as the file's owner,
never as root into a directory the app's user can write, and the previous file is kept
beside it as `<name>.hp-bak-XXXXXX`. Config is never changed as a side effect of an update, and never
without that approval.

**How an npm app is updated** (the shared npm-app helper, `lib/app-updates/npm-app.ts`):

1. the guest's snapshot is taken (the guest phase's usual first step);
2. its systemd unit is **stopped**, and the step waits until it is — an app that restarts
   itself while npm is still installing crashes on the first request that needs a
   half-installed module;
3. `npm install <package>@<exact version>` runs **as the user that owns the install** and is
   waited for; the pin style in `package.json` is kept;
4. `npm ls` must resolve cleanly at that version (missing or invalid modules fail it);
5. the unit is started;
6. the provider's **verify** runs — a real functional check, not a health endpoint.

Only installs that a **system unit file** declares are updated, by their real (symlink-free)
path, with the node binary that unit's `ExecStart` names. A process alone never makes an
install updatable — any user can start one, and a cron job runs inside `cron.service` —
so one started by hand, from cron or by a user service is listed with the reason. npm
runs as the install's owner, and HyperProx refuses when that is not the user the unit runs
as. node and npm are resolved once and run by their real paths; as root, only when they and
every directory above them are root-owned and writable by nobody else. The approval id
covers the install's real path, unit, owner and node binary, so if any of them changes
before the run, the approval matches nothing.

**When it fails.** The step fails with the provider's reason and its rollback, naming the
snapshot; **nothing is rolled back on its own**, and a service that failed mid-install is
left stopped rather than started half-installed. The job pauses like any guest failure.
On the failed step, **Roll back** restores the guest to the snapshot this run took and starts
it again — only on your request, only while the job is paused, and never for an HA-managed
guest (the step says how to do it through `ha-manager`). The step is then marked rolled
back, and Resume carries on with the rest of the run without updating that guest again.
Rolling back undoes everything the run did to the guest, apt packages included.

**MeshCentral specifics.** Found by its systemd unit and process command line
(`node …/node_modules/meshcentral`), `meshcentral-data/config.json` and `package.json`.
Config keys are read case-insensitively, as MeshCentral does; `config.json` is read from
`--datapath` when the unit passes one. Its files are read as the unit's user, never through
a link. From 1.2.1 MeshCentral refuses
browser sessions whose Origin hostname is not the certificate name, the domain's `dns` or in
`allowedOrigin`; behind a reverse proxy on another hostname every sign-in then fails with
"Invalid origin in HTTP request" while `/health.ashx` still says "ok". So the pre-flight
replays that check for the public hostnames and, if one would be refused, offers
`domains[""].allowedOrigin` with the public hostnames and the certificate name (once the
list exists, MeshCentral checks only the list), keeping every entry already there. A
hostname served by a named domain (its `dns`) is judged by that domain and gets no
automatic fix. Verify then: the installed version is the
planned one; the unit is active on one pid with no npm still running behind it; the login
page loads through the **public URL**; `control.ashx` opens as a websocket with that
URL's Origin and does not answer `invalidorigin`; the service is still up on the same pid
afterwards; and `mesherrors.txt` gained nothing since the update started. The public URL is
the plug-in's `public_url` setting, or else the proxy hosts HyperProx manages that forward to
the guest's MeshCentral port (matched against the addresses the guest reports for itself, so
set `public_url` where that matters). The page check follows redirects on the same host only.

## Updating one app

Every app HyperProx can update has a button that updates just that app, to the version shown, and nothing else in
its guest. The same button and the same steps appear in three places:

- on a plug-in's problem card: the Ollama card's *Ollama 0.40.19 is available* now has **Update to 0.40.19**;
- on the Updates page, in a guest's row, beside each app that is behind: **Update just this app**;
- in the Catalogue, in the detail drawer of an app that is installed and behind: **Update to <version>**.

**What the button shows first.** The plan for that one app, read again from the guest just then: from and to
versions, a **security update** badge when it is one, the steps in order, whether a snapshot of the guest is taken
first, and how to undo it. A guest that cannot be snapshotted (bind-mounted storage) is said so in the dialog and in
the confirmation, and the job then says how to undo the update by hand. A blocking pre-flight finding keeps the
**Update** button off, with the exact config change offered where there is one. An app the policy sets to `off`, one
already at the newest version, and HyperProx's own guest are refused with the reason.

**Starting it.** The button is the confirmation: it shows what will happen and the one button starts the Updates job for
that one app (`POST /api/updates/jobs` with the app's target id, bound to the plan's hash, so a plan that changed
asks again). Admin only; confirmed in the page and never by an API token; written to the audit log; one job at a time,
so it is refused while another update job is running, and says so. If a plug-in is in the middle of a long job in that guest (a Nextcloud update, say), the guest is left alone and the step says why.

**While it runs.** The dialog follows the job live: the steps (snapshot, update, check) and the output of each.

**When it succeeds.** The version and the app's own health check are verified, and the dialog says so.

**When it fails.** The job pauses (it does not finish looking as if nothing happened), the dialog shows the reason,
and **nothing is rolled back on its own**. If a snapshot was taken, **Roll back to the snapshot** is offered and asks
again before it puts the whole guest back, which drops anything changed in it since. Otherwise it says how to undo it
by hand. **Leave it as it is** ends the job.

**Which apps update with one click**

| App | How it is updated | Verified by |
|---|---|---|
| MeshCentral | `npm install` the exact version as the install's owner, unit stopped first | files on disk, steady service, no crash log, a sign-in probe through its public address |
| Ollama | the vendor's install script, downloaded and checked first, pinned to the exact version, service stopped around it; models and settings are kept | the program, the service and its API all report the new version, and every model that was installed still lists |

Not one click yet: **Tunarr** (listed on the Updates page, but it runs in Docker, so its image is updated by the
guest's Docker update, below) and every other Catalogue app. Docker apps are already covered by the compose project's
own step; apps installed from a package are covered by the guest's apt update. What is missing for the rest is a
definition of how to read their version and verify them. A definition says three things: how to read the installed
version, how to find the newest, and how to upgrade it (the install method: apt package, vendor script, a GitHub
release binary with its checksum verified, or compose pull and up; `lib/app-updates/upgrade-spec.ts`), plus how to
check afterwards. Adding an app means adding that definition to its plug-in.

## Updates inside every plug-in

Each plug-in whose software HyperProx can update, or at least read the version of, has an **Updates** card at the top of its page (admins only). It lists every program with the installed version, the newest version, **Up to date** or **Update available**, and when the guests were last read. **Check now** reads them again.

| Plug-in | Programs | How they update |
|---|---|---|
| Arr Stack | Sonarr, Radarr, Prowlarr, Lidarr, qBittorrent, gluetun, Seerr, FlareSolverr | One compose service at a time: pull the image, recreate that service, check it. The old image and its digest are kept. |
| Plex | Plex Media Server | The one package, pinned, from the Plex repository or the vendor .deb with its checksum. Warns if anyone is streaming. |
| Immich | Immich (server and machine learning together) | The version written in the compose file or `.env`, then both services recreated. |
| Nextcloud | Nextcloud | Database dump first, then rebuild or pull and recreate. One major version at a time. |
| Open WebUI | Open WebUI | The compose service, as for Arr Stack. |
| Unmanic | Unmanic | Shows the version and notes. Workers started with `docker run` cannot be recreated safely, so the card says to update them in the guest. |
| Ollama, MeshCentral | as before | The vendor installer, or npm. |
| Home Assistant, QNAP, MikroTik RouterOS, ASUS | the version and the changelog | **Show only.** There is no one-click update from HyperProx: router and NAS firmware are too risky to update over the network they run, and Home Assistant has an updater of its own that backs up first. The row says so and links to where you update it. |

### What changed

Every update shows its changelog before you confirm: the notes of each version between the installed one and the newest, newest first, grouped by version. Lines that mention a **breaking** change, a **migration** or a **deprecation** are picked out at the top and their version is opened and marked. A new major version is flagged too. If the notes cannot be read, the dialog says **No changelog available** and still links to the full notes. Notes come from the project's GitHub releases (for container images, the project the image is built from), plex.tv for Plex, upgrade.mikrotik.com for RouterOS and Home Assistant's own release notes. They are kept for an hour, and the last good copy is shown if the source is down.

### Update all in this plug-in

When two or more programs of one plug-in have an update waiting, **Update all** runs them one at a time, in the order shown, with one confirmation. It stops at the first failure; the ones after it are not touched. A snapshot is taken first of each guest that can have one, and a failed step offers the roll back as it does for a single app.

### Update when idle (Plex)

If people are streaming, the dialog says how many and offers **Update anyway** or **Update when idle**. Waiting for idle needs the window to stay open: HyperProx looks again every minute and starts the update when nobody is watching, and gives up after six hours. The update never touches the NVIDIA driver: it refuses to run if the package manager would change anything but Plex, and the check afterwards compares the guest's NVIDIA packages before and after.

The same gates apply as to every update: admin only, never an API token, a confirmation in the page, audited, one job at a time, and refused while a check is running. The plug-in's **What needs you** section shows "N updates available" with the button beside it.

## When something fails

| What | What HyperProx does |
|---|---|
| Preflight fails | The job fails. Nothing was changed. |
| A gate fails between steps (quorum, Ceph, HA) | The job **pauses** with the reason. Nothing runs until you press Resume; a health failure is never retried on its own. |
| A guest fails (apt, unhealthy container, failed check) | That guest's remaining steps are skipped and the step names its snapshot. Other guests carry on. The Ceph and node phases do not start: the job pauses. Resume retries the failed guest. |
| A node upgrade fails, or holds/pin are missing before or after it | The job pauses. Holds and pins are never repaired automatically. |
| Viewers are watching when a reboot is due | Re-checked every 5 minutes until `window_hours`; then that reboot is skipped, the node is marked *reboot pending*, and the run continues. If the Plex source does not answer, that counts as viewers. |
| HA cannot move every guest off a node | Maintenance and `noout` are cleared (the node never went down), the node is not rebooted, and the job pauses. |
| A node stays up but its boot id never changes, or refuses the reboot | It did not reboot: both flags are cleared and the job pauses. |
| A flag cannot be cleared | The job pauses and names the flag that is LEFT ON. |
| A Ceph restart or reboot would take data offline (size=1 pool, below min_size, or `ok-to-stop` says no) | Nothing is restarted or rebooted: the step is **skipped for safety** with the pool, its share and roughly how many GB; a reboot is left *pending*. The run carries on and the report says so. |
| The Ceph pool layout cannot be read before a restart or reboot | The step refuses and the job pauses. Nothing was restarted. |
| An OSD does not come back after its restart, or the restart fails | The job pauses with **`noout` LEFT SET** and a critical notification. Bring the OSD back, `ceph osd unset noout`, then Resume or Cancel. |
| A node does not come back within 15 minutes | The job **fails** and leaves `noout` and HA maintenance **on**, so data does not move and guests do not bounce. Clear them by hand once the node is healthy: `ha-manager crm-command node-maintenance disable <node>` and `ceph osd unset noout`. |
| Old kernel removal would take more than the old kernels with it | Nothing is removed; the step fails and the run continues. |
| HyperProx restarts mid-job | On start, the job is paused ("HyperProx restarted mid-job") — never resumed on its own. A step that was running is marked failed ("interrupted by a HyperProx restart"), so an interrupted guest still holds back the node phase; Resume retries it (every step is safe to run twice). A self-handoff keeps running on its node; its result is collected rather than the step being restarted. |
| Resume or Confirm pressed twice, or Confirm racing Cancel | Status changes are conditional in the database: exactly one wins, the other gets a 409. |
| Cancel | Stops after the step in progress. A job that is paused or awaiting confirmation is cancelled at once. |
| An app update or its check fails | The step fails with the reason, the snapshot and how to undo it; nothing is rolled back on its own, and a service stopped for a failed install stays stopped. The job pauses. **Roll back** on the step restores the snapshot (not for HA guests). |
| An app's pre-flight finds a blocking issue | The update is not planned; the plan says why. If it was planned and the issue appears by execution time, the step fails before anything changes. |
| An approved config change no longer matches the file | Nothing is written; the step fails and asks for a fresh approval. |

A scheduled run that falls while HyperProx is locked is skipped and logged: the Proxmox
token and node logins live in the vault, so a locked HyperProx has nothing to run with.
Missed runs are not caught up later.

## Credentials

Node and guest commands go through the node logins already stored in the vault: at home the ones the
Terminal uses, on a remote that server's own logins (**Edit server, Nodes and logins**), used only with a
host key an admin confirmed (`lib/node-exec.ts`). The Proxmox API is reached with each cluster's own
token, also in the vault. Updates adds no credential. It does widen what those logins are
used for, from deploying guests to upgrading hosts, which is why the feature is
admin-only and audited. The self-handoff reboot relies on Proxmox cluster nodes reaching
each other as root over SSH, which a standard cluster already does.

App-update providers run their scripts in guests through the same path (as root, the script
on stdin), and read release metadata from the npm registry and the GitHub API anonymously.
They never see a credential: settings reach them through `option()`, which returns no secret.
