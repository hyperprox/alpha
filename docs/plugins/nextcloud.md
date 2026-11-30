# Nextcloud

HyperProx connects each Nextcloud it finds by itself: one the service scan sees (`/status.php`) or one the
Catalogue installed. It looks inside the guest, read-only, the same way **Look for Nextcloud there** does
(below), and adds it with `occ` through the node's login, which needs no password. The health and setup checks
work straight away. For the optional web login it uses, in this order:

**What it can do**
- Check for a Nextcloud update and apply it.
- Update Talk's signalling server and your apps.
- Set the maintenance window, the phone region and the server id.
- Add missing database indices and run the mimetype repair.
- Set up mail, enforce two-factor sign-in, switch background jobs to cron and set up Client Push, with guided steps.
- Snooze a warning for 7 or 30 days.

1. A vault login whose saved web address is one HyperProx saw this Nextcloud at itself (the service scan, a
   Catalogue install), never the address the guest reports about itself. If it holds an app password, that is
   used, against that address only. An ordinary password is never sent anywhere; only its user name is used,
   to say which admin HyperProx makes its own app password for.
2. The admin the Catalogue made.
3. The admin group's only member.

HyperProx's own app password is kept in the vault and revoked in Nextcloud when you remove the instance.
Nothing is guessed: two vault logins for the address, or two possible containers, become one choice on the
page; with several admins and no vault login, the web login waits for you to add it. Removing an instance is remembered, so it is not added back by itself.

To add one the scan cannot see, open **Plug-ins, Nextcloud** and press **Add one by hand** (admins; it asks
you to confirm). Pick the container or VM it runs in and press **Look for Nextcloud there**: HyperProx looks inside the guest
(read-only) for a running container with Nextcloud's `occ` in it, its Docker Compose project, directory and
file, whether the image is built from a Dockerfile, the database container, Talk's signalling server and a
Client Push daemon; or, with no container, a plain install's `occ` and the user that owns it. Nothing is
saved until Nextcloud is found. The Compose file itself is never read back (it usually holds the database
password); only whether its service has a `build:` key.

HyperProx reaches Nextcloud the way the VPN page reaches a guest: the node's login, then `pct exec` (a
container) or the guest agent (a VM), the script on standard input. It runs `occ` there
(`docker exec -u www-data <container> php occ ...`, or `sudo -u www-data php <path>/occ ...` for a plain
install) from a fixed list of commands, each with checked arguments, options first and values after `--`;
nothing you type reaches a shell as anything but one quoted, checked word. A guest with the Proxmox tag
`hyperprox-ignore` is never entered. A cron or Client Push container built from the same image is never taken
for Nextcloud itself; when two containers could be it and nothing tells them apart, HyperProx says so and
does not guess.

**The web login (optional).** An admin user and an app password (Personal settings → Security → Create
new app password), or tick **Make the app password for me** and HyperProx makes one named `HyperProx` with
`occ user:auth-tokens:add`, only after every other check passed, and revokes it again if the add fails after that. It is tested with a real read before it is saved (a new address or user needs the password again in the same
save, so a stored one is never sent anywhere else), kept in the vault, and used
only for two read-only GETs: the serverinfo API (PHP limits, database size, storage, active users) and the
admin page's own setup checks, which know the browser's request. Without it the checks come from
`occ setupchecks`, and the two that only fire on the command line (no visitor address there:
brute-force throttle and forwarded-for headers) are folded under **Not problems here**.

The page opens with a health ring and counts of errors, warnings and notes, then:

- **Version**: the running version, the available one, how it is installed, and **Check and update**.
- **Setup checks**: every warning as a card, grouped Errors, Warnings, Notes, each with its action:
  - *one-click fixes*, each behind a confirm that says what changes: the maintenance window (suggested
    from the busy hours in Load balancing settings, else 01:00 UTC; pick another hour), the default phone region
    (a country list, the suggestion from Nextcloud's locale or the cluster's time zone), the server id,
    the missing database indices (with the missing columns and primary keys), the mimetype migrations
    (`occ maintenance:repair --include-expensive`, in the background with its output), turning AppAPI off
    when no External Apps are installed, app updates (`occ app:update --all`), and updating Talk's signalling
    server;
  - *guided steps*: mail (a form; the password goes to the vault and to `occ config:import` on standard
    input, never a command line, and a saved password is only reused for the same server, port and login;
    send a test mail from Nextcloud afterwards to clear the check), enforcing two-factor authentication (it
    shows the enforcement as it stands and keeps its groups, lists who has no second factor yet and which
    admins have none, takes groups to leave out, only counts TOTP and WebAuthn as something a user can set up
    at sign-in, refuses while any user could not be checked, and has **Stop enforcing 2FA for everyone** to undo it, which does
    not bring back an earlier group-only setting), Client
    Push, the log entries, and switching background jobs to cron;
  - *optional*: what the recording backend, SIP and the AppAPI deploy daemon would give you and what they
    need, with **Dismiss**.
  Every card can be snoozed for 7 or 30 days; snoozed ones are folded away and can be brought back.
- **Talk**: the signalling server's version and image and the features Talk says it lacks, calls running,
  and Client Push in three parts (app, daemon, address).
- **System**: PHP, the database, users, files, apps, background-job mode and last run, the maintenance window.
- **Log**: recent warnings and errors (admins).

**Client Push** is set up in four steps: install the app (one click); run its daemon (HyperProx shows the
Compose service to add, built from your app's own image; it does not edit your Compose file); route `/push/`
to it (when the site is a host in HyperProx's proxy on Nginx Proxy Manager, HyperProx previews adding the
location to its Advanced configuration and applies it when you confirm; otherwise it shows the exact nginx
block); then **Test and save**, which runs `occ notify_push:setup` against your Nextcloud's own address at
`/push`.

**Updating Nextcloud** (Docker Compose only; a plain install or a container without Compose gets the exact
steps instead). **Check and update** first shows the check: who has been active in the last 10 minutes
(every user's sessions; HyperProx's own app password, known by its token id, is not counted), Talk calls running, a
backup of the guest running, room for the dump and the new image (the database's size plus a 3 GiB margin),
and a pending upgrade or maintenance mode left on. A user id HyperProx cannot check counts as someone online. Any of
them stops it, with the reason. It shows where the database dump goes (`hyperprox-backups` in the Compose
directory), every step, how to roll back, and whether Proxmox can snapshot the guest: a container with bind
mounts cannot be snapshotted, so the dump and the kept image are the rollback. **Back up and update** is
confirmed on the page. The update then runs as one script started inside the guest (`systemd-run`, or
`nohup setsid` where the guest has no systemd), so a closed page or a restart of HyperProx does not stop it:
it writes its progress and log under `hyperprox-backups/jobs/<job>` and HyperProx reads them, again after a
restart too. Each step is on the page:

1. `config.php` copied into the backup directory, before maintenance mode, so the copy does not carry it back;
2. maintenance mode on;
3. the database dumped inside the Compose project (`pg_dump -Fc`, read back with `pg_restore --list`; or
   `mysqldump`, checked with `gzip -t`);
4. the image in use tagged `<image>:hyperprox-pre-<version>`, so the old code stays on disk;
5. the new image: `docker compose build --pull` when the service is built from a Dockerfile (a plain pull
   would change nothing), else `docker compose pull`. The image's own `NEXTCLOUD_VERSION` must be newer and
   at most one major version ahead, or it stops here and turns maintenance mode off again;
6. `docker compose up -d --no-deps <service>`: the image upgrades Nextcloud when it starts;
7. `occ status` until it reports the new version (`occ upgrade` once, after 10 minutes, only when the image is
   not still upgrading: no `occ upgrade` running and its lock on `nextcloud-init-sync.lock` free; maintenance mode off if it
   was left on);
8. `occ db:add-missing-indices`, `db:add-missing-columns` and `db:add-missing-primary-keys`.

Every failure says whether maintenance mode is still on, and the rollback steps end by turning it off. A
dump that does not read back stops the update before anything else is touched, and the wait for the new
version ends after 40 minutes whatever happens (maintenance mode that will not turn off included). When the
script says it is done, HyperProx reads `occ status` itself: the new version with maintenance mode off is
**done**; anything else is **finished with problems**, with both answers shown. The job is saved in
HyperProx's database before it starts (if it cannot be saved, the update does not start), and HyperProx
tells a finished job from a running one by its systemd unit, or by a process that really runs that job's
script (a reused process id does not count).
Nothing is deleted at any step: old dumps and old images stay until you remove them.

While an update (or any other long Nextcloud job) runs, `deploy.sh` and the in-app updater refuse to restart
HyperProx, and name the job. This works for any plug-in: long work registers in `/run/hyperprox-busy` while
it runs. For a job HyperProx can no longer reach, **Stop watching this job** on the job (admins, master
password, audited) ends HyperProx's record and clears the marker; it does not touch the guest, where the update
may still be running, and the page says so. `HYPERPROX_IGNORE_BUSY=1 deploy.sh` overrides it from the shell.

**Updating Talk's signalling server** pulls its image and recreates only that container when the image
changed (the previous one is tagged `hyperprox-pre-<version>`), refused while a call is running.

Every action is an admin's and a signed-in person's (API tokens are refused), is written to the audit log
before it runs (if the entry cannot be written, nothing runs), and runs one at a time per Nextcloud. The
update, the signalling update, the database work, mail, two-factor enforcement and app updates are also
confirmed on the page. Viewers see the health and the checks, but not the log, user names, paths, container or
image names, or the confirm texts, and cannot ask for a fresh read. The page reads Nextcloud again every two minutes while it is open (a reading is kept 30 seconds).

## Updates

The **Updates** card shows the Nextcloud version, the newest release of the same major version and its changelog. **Update** writes a database dump next to the compose file first, refuses if the new image would skip a major version, then recreates the app. Nextcloud's own apps are updated inside Nextcloud.
