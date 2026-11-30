# Proxmox Backup Server

Open **Plug-ins, Proxmox Backup Server** and press **Add a backup server** (admins; it asks you to
confirm, because a token is being stored). Give it a name and its address (`https://`, port 8007
if you leave the port out), then choose how HyperProx gets in. Each server you add gets its own tab.

**What it can do**
- Verify a datastore now.
- Check which cluster guests have no backup there.
- Delete snapshots or a whole backup group, prune a datastore and clean up its space (when you turn on backup management).
- Re-pin the server's certificate after its address changes.

**Sign in (recommended).** Enter a PBS admin login once: user, realm (`pam` for a Linux user such as
`root`, or `pbs`) and password. First press **Read certificate**: HyperProx shows the fingerprint the server
presents, you compare it with the one on the server's own dashboard (**Dashboard → Show Fingerprint**) and
confirm it (a certificate from a public certificate authority needs no comparing). Only then is the password
sent, through that pin. It makes its own user `hyperprox@pbs` if it is missing, and the API token
`hyperprox@pbs!readonly` with the Audit role on `/`, checks that the permission reads back, makes one
read with the new token, and keeps only that token in the vault. The password is used for that one
sign-in and then dropped: it is never stored, logged, written to the audit log or shown. Adding the same
server again makes a fresh token and replaces the stored one; it does not add a second entry. Sign-ins
are limited to 3 a minute, and each attempt is in the audit log with the user name and the result.

**Allow Verify now** (a checkbox in the same form, off by default) gives the token the DatastoreReader
role on each datastore, never on `/`. In PBS 4 that role is `Datastore.Audit`, `Datastore.Read` and
`Datastore.Verify`: the token can then start a verify, and anyone holding it could also read (restore)
backup contents on those datastores. It still cannot prune, forget, delete or garbage-collect anything.
Starting a verify still needs an admin and a confirmation.

**Paste a token (advanced).** If you would rather make the token yourself, in the backup server's shell:

```
proxmox-backup-manager user create hyperprox@pbs
proxmox-backup-manager acl update / Audit --auth-id hyperprox@pbs
proxmox-backup-manager user generate-token hyperprox@pbs readonly
proxmox-backup-manager acl update / Audit --auth-id 'hyperprox@pbs!readonly'
```

and paste the token id (`hyperprox@pbs!readonly`) and its secret. As with signing in, you confirm the
certificate first; **Check and add** then makes one real read with the token through that pin before
anything is saved: a token
that cannot read the server is never stored. The Audit role on `/` gives `Datastore.Audit` and
`Sys.Audit`: HyperProx can read everything the page shows and change nothing. **Verify now** also needs
`Datastore.Verify` on that datastore (the DatastoreReader role on `/datastore/<name>`); without it the
server refuses, and the page says so.

**The certificate.** A certificate that checks out against a public certificate authority stays checked
that way, so a renewal keeps working. Otherwise the certificate you confirmed is pinned, and any other one
is refused before a token or password is sent, with both fingerprints in the message. That includes adding
the same server again and changing its token: the pin stands, and a different certificate is never pinned
quietly in its place. If the server's certificate was replaced on purpose, use **Read the certificate
presented now** under **Settings**, compare the new fingerprint with the server's dashboard, tick it and
**Re-pin this certificate**. A new address is a new server: its certificate is confirmed afresh, and the
secret is pasted again in the same save.

The page opens with a header ring for the fullest datastore and counts of datastores, backup groups,
stale groups and failed tasks, then a band that says **Active** or **Needs attention** with the reasons.
Under it:

- **Datastores**: one card per datastore with a gauge of used of total, the free space, the
  deduplication factor (after the first garbage collection), the last and next GC, and the backup
  group and snapshot counts. Admins get **Verify now** on each card. Garbage collection is left to the
  server's own schedule; the card shows its last and next run.
- **Backup groups**: one tile per group (`vm/100`, `ct/101`, ...), by datastore and namespace, with
  the age of its newest snapshot, how many snapshots it has, the newest one's size and its verify
  state. A group with no new snapshot for longer than **Stale after** (26 hours unless you change it
  under Settings) glows red; one whose newest snapshot failed verification glows amber. **only stale**
  hides the rest.
- **Jobs**: every prune, GC, verify and sync job with its result, its last run and its next run.
- **Failed tasks**: the server's tasks that ended in an error in the last 24 hours (warnings are not
  counted).
- **Cluster cross-check** (press **Check**): for every cluster HyperProx manages that has this server as
  a `pbs` storage (found by the certificate fingerprint Proxmox keeps for it, or by its address and
  port), the guests with no backup group at all in that storage's datastore and namespace, and the
  guests the cluster says no backup job includes.
- **Details**: the same readings as plain tables.

**Health.** A server is **Active** when every datastore is under 85% full, no group is stale, and
nothing failed in the last 24 hours (no failed task, no failed prune, GC, verify or sync job, and no
group whose newest snapshot failed verification). Otherwise it **Needs attention**, with a few words
such as "2 guests not backed up in 26 h", "datastore 91% full" or "verify failed". The dashboard's
plug-in chip shows the same words.

**Verify now** is admin only, is confirmed on the page first, and API tokens can never use it. It
names a datastore the server reports, starts the verify on the server, and reads the task's status back,
so the page says whether it is running, finished or failed. Every attempt, refused or not, is in the
audit log.

**Read-only by default.** Unless you turn on backup management (below), no token HyperProx makes (here or
in the Catalogue recipe) has a role that could prune, forget, delete or garbage-collect: they get Audit on
`/`, DatastoreReader on a datastore when you allow verify, and, for Proxmox VE's backups, DatastoreBackup
on one datastore. Pruning by schedule is the server's own prune job.

**Backup management (opt-in).** **Let HyperProx manage backups (delete, prune, clean up)** is a checkbox
when you add a server by signing in, and a panel under **Settings** later; it is off by default. Turning it
on means anyone who gets into HyperProx as an admin could delete or prune
backups on the chosen datastores. HyperProx then makes a second token, `hyperprox@pbs!manage`, with the
DatastoreAdmin role on each chosen datastore (never on `/`), and keeps it in its own vault item, apart from
the read-only token. Every read still uses the read-only token; the manage token is used only by these
actions:

- **Delete snapshots**: tap a group, tick the snapshots, **Delete selected…**.
- **Delete a whole group** (all of one guest's backups here): **Delete whole group…** in the same sheet.
- **Prune now…** on a datastore card: by the datastore's prune job's keep settings (or the datastore's
  own). The preview is PBS's own dry-run for each group, so it lists exactly which snapshots go.
- **Clean up now** on a datastore card: garbage collection, which frees the space of deleted snapshots.

Each is admin only, is confirmed on the page first, is refused for API tokens, is audited per
snapshot, and is read back afterwards (nothing removed is still listed, and every protected snapshot is
still there). The three that delete go through a preview the server holds: it is yours, works once and
expires after 10 minutes, and it shows what goes and what stays. A **protected** snapshot is never deleted;
the preview lists it as kept. Removing a guest's last remaining snapshot needs a second tick in the
preview. Nothing is removed from a group while a backup of it is running (checked at the preview and again
when you confirm). A prune is dry-run again when you confirm, and if the result changed (a new backup
arrived), nothing is removed and you are asked to look again.

Turning management on or off takes a PBS admin sign-in under **Settings** (to change which datastores, turn it
off and on again)
(the password is used once and never stored): turning it off deletes the manage token and its permissions
on the server, and then the vault item. A server with management on cannot be removed from HyperProx until
it is turned off, so no delete token is left behind on the server. For a server that cannot be reached
any more, **Forget this server** (admin, confirmed first) removes only HyperProx's copy and names the
tokens that may remain on that server (the manage token first), to delete there by hand if it comes back.
If turning management on fails halfway and its token cannot be deleted again, the page says so and names it.

Previews, deletes and clean-ups are limited per session (10 previews, 3 deletes and 3 clean-ups a minute),
and every refused attempt, by the gate or by HyperProx, is in the audit log.

Viewers see the readings but not the server's address, token id or pin. The page reads the server again
every two minutes while it is open (a reading is kept 30 seconds), and a server that cannot be read says
why.

## Backups of your guests (coverage, jobs, restore, restore tests)

Under the datastores, **Backups of your guests** reads each cluster HyperProx manages that uses this server as a
storage. Operators see it; every change is admin only, confirmed on the page, refused for API tokens and audited.
All of it goes through the cluster's own Proxmox API with HyperProx's own Proxmox credentials: the backup server's
read-only token is not widened, and no job file is ever edited by hand. If HyperProx's Proxmox token lacks a privilege,
the page says which one and shows the exact `pveum` command to give it; HyperProx never grants it.

**Coverage.** One row per guest: which jobs include it, the newest backup (age, how many are kept, verify state), the
last job result, and, for a guest no job backs up, the reason (a job that is turned off, a job limited to another node, an
exclude list, or simply no job). "Only not backed up" filters the list.

**Jobs.** **Add to job** (choose the job), **Remove** and **New backup job** (schedule, where to back up to, mode,
compression, retention, notifications). Select several guests to add them together. Only a job that lists guests by number
can be changed this way; a job for all guests or a pool is changed in Proxmox. A change is read back from Proxmox.

**Safety rules, built in**
- The backup server's own guest cannot go into a job that writes to that same server (backing a server up into itself
  stalls every other backup). Use a job that writes to a different storage.
- A stopped guest is warned about: with no dirty bitmap, it is read in full on every run.
- A container with a bind mount cannot use snapshot mode; use suspend or stop mode (a job of its own).
- A job that lists a guest that no longer exists fails on every node. A problem card lists these, with a button that takes
  them out of every job (a job left empty is deleted).

**Restore.** Open a guest's backups and pick one.
- **As a new guest:** a new number and, for a container, a new address from your Naming settings (or the next free
  number if none are saved), the node and storage you choose, new MAC addresses, and by default every network link down
  until you reconnect it. A VM keeps its address inside the guest.
- **Over the original:** type the guest's name; HA is stopped through HA (and set back afterwards), the guest is stopped,
  the current state is kept first (a new backup to this server is the default; a Proxmox snapshot is offered where
  possible, and may be removed by the restore itself), then restored and brought back. It is refused for the backup server
  itself, while a backup of the guest runs, or while it is locked.
- **Browse files (beta):** lists a backup's files through Proxmox's file-restore. A download depends on Proxmox's
  file-restore helper and may time out on some systems; the page then offers to restore the whole guest as new instead.

Each restore is a tracked job with its steps and live output.

**Test this backup (and a schedule).** Restores a backup to a throwaway guest with its network disconnected, checks it
starts and stays up (a VM with a guest agent must answer it), and removes the throwaway. HyperProx only ever removes a guest
that carries its own test tag and this run's mark. An optional schedule (off by default) tests the guest tested longest ago,
every N days at an hour you choose.

**Clearing and pruning** (needs backup management, above). Unprotect a snapshot (its own confirmation, because a protected
one is never deleted); delete all backups of a guest by typing its number; prune now with a preview of what is kept and
removed and how much it may free (less after deduplication); edit a prune job's keep settings (or make one); and delete
orphaned backups, the groups whose guest no longer exists in any cluster HyperProx manages. Space returns after garbage
collection.

**Guest lists.** Infrastructure and each cluster's Guests tab show a Backup chip per guest and the same add and remove
action, with the same safety rules.

*Status:* the restore over the original, the restore test and the HA stop and start are covered by automated tests but have
not yet been run against a live cluster; browsing and restoring as a new guest were checked on one.
