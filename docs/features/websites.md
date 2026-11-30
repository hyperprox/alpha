# Websites

Websites have their own section in the rail (**Web → Websites**, at `/sites`), with four tabs: **Sites**
(each site with its kind, address, container, today's visitors and a 24-hour sparkline), **New website**,
**Add existing** and **Metrics** (every site at once: visitors and page views today, how many are up and
down, the worst error rate, certificates with under 14 days left, alerts firing, and a row per site that
opens its own Metrics tab). A site's own page is `/sites/<id>`. The three recipes behind New website:

- **Static site**: nginx serving `/var/www/site`, optionally pulled from a public https git repository (a
  branch and a folder in it), with `site-pull` to pull now and an optional timer every N minutes. Security
  headers, gzip, 30-day caching for assets and none for HTML. Health check: `/`.
- **WordPress**: nginx, PHP-FPM, MariaDB in the same container, WP-CLI and an optional Redis object cache,
  installed with your site title and admin user. The admin and database passwords are generated and saved
  in the vault before anything installs; they never appear on a command line. File editing is off, minor
  core releases update themselves, the salts are generated and XML-RPC is blocked. Health check:
  `/wp-login.php` must show the login form, which needs PHP and the database.
- **Ghost**: a blog and newsletter. The official `ghost` Docker image with MySQL 8 beside it, in Compose
  (`/opt/ghost`), both pinned to one release by tag and digest (Ghost 6.77.0, MySQL 8.4.13; an upgrade is a
  changed tag and digest, then `docker compose up -d`). Docker is used because Ghost supports only MySQL 8 in production, which Debian 13
  does not ship, and Ghost-CLI expects Ubuntu, a non-root user and prompts. Ghost listens on `127.0.0.1` only;
  until HyperProx has made the owner and read it back, the container's nginx serves only a 503 holding page and
  does not reach Ghost at all. Only then is the Ghost site turned on in nginx (checked with `nginx -t` and read
  back over port 80), and from then on nginx refuses every write to Ghost's setup endpoint in any form (any case,
  any API version, with or without a trailing slash), so nobody on the network can ever claim the site. Its `url` is the public `https://` name when the site is
  published, or the container's own address when it is on your network only. The wizard asks for the site
  title, an optional description and the owner's name and email; the owner password and both database
  passwords are generated and saved in the vault before anything installs. The database passwords are files
  only root can open, read by Ghost and MySQL as Docker secrets (never in a settings file or on a command
  line). After the install HyperProx finishes Ghost's first run itself, over the container's loopback: it
  creates the owner through Ghost's setup API (with the title and description) and reads it back, opens the site
  in nginx and reads that back (the site answers; `POST` and `PUT` to every form of the setup endpoint get 403), signs in
  once to make a "HyperProx" integration whose Admin API key goes into the same vault item (read back by
  fetching the title with it), and ends that session. If any step fails, Ghost and nginx are stopped and the
  job says why. **Mail** is optional: give an SMTP server (and its user and password, which goes straight into
  the vault, never into the plan) for staff invites, password resets, member sign-up and sign-in links and
  newsletters, and Ghost's new-device sign-in codes are turned on after setup. Without SMTP none of that mail
  is sent, sign-in codes stay off (so the owner cannot be locked out by a code that never arrives), and the
  owner signs in with the password from the vault. Health check: `/ghost/api/admin/site/` must answer
  Ghost's JSON with its version. Sizes: small 1 core, 1.5 GB, 8 GB; medium 2 cores, 2 GB, 10 GB; large 4
  cores, 4 GB, 30 GB.

All three log in nginx's combined format plus the request time and the proxy's `X-Forwarded-For`
(`log_format hyperprox_metrics`), which is what a site's **Metrics** tab reads (see below). Monitoring
with alerts is therefore automatic for all three. Not automatic yet: a backup job, a place under the update policy
and a plug-in panel.

Every Catalogue install is a short wizard:

1. **The app**: what it is, what it needs, and its first login.
2. **Resources**: cores, memory, swap and disk, filled in from the app's recommended size, with a warning
   below its minimum.
3. **Placement**: every node with its CPU load, memory in use and memory already promised to its guests,
   and free space on each storage that can hold a container. HyperProx recommends a node and says why
   (for example, most memory left after the install, on shared storage, keeping the GPU node free). You
   can pick any node it has not ruled out; ruled-out nodes say why.
4. **Identity and network**: HyperProx fills in the container ID and a fixed address and says where they
   came from, for example "CT 3xx ↔ 192.0.2.2xx (your numbering)". They come from
   [Settings → Naming & addresses](settings.md#naming--addresses) when it is saved; otherwise from the numbering your
   guests already follow, if most of them do; otherwise from a free address at the top of the node's own
   network. Each candidate address is in no guest config (stopped guests included), no running guest
   reports it, it is not a node's address or the gateway, and nothing answers a ping or ARP from the node.
   You can change the ID, hostname, bridge, address, DNS and VLAN tag. DHCP is used only when no address
   can be picked safely, and then with a warning, since a bridge can carry more than one network. An
   address outside your range, or DHCP when your settings say never, needs you to type it to confirm,
   and is written to the audit log at install. If something about an address could not be checked, you
   are asked to confirm that too. The Arr Stack and Proxmox Backup Server use this same step.
5. **Review**: the exact plan, with the address it will have (never a silent DHCP: a DHCP plan says so
   and carries the warning). Installing it asks you to confirm.

The wizard's frame always fits the screen: the step strip and the Back / Install buttons stay in view and
only the middle scrolls, and on a phone it is a full-screen sheet.

Installs run with `pct exec` from the node, so they need one **node login** per node, entered at the
top of the Catalogue page. It is tested before it is stored, kept in the vault, and never borrowed from
the Terminal's shared guest login. An SSH key is better than a password. If an install fails, the
wizard offers to remove only the container it made. See [docs/catalogue-wizard.md](../catalogue-wizard.md).

## New website

**New website** (a tab of Websites) is the Catalogue's install wizard with a public name: pick the kind, then a domain
your DNS provider lists and a name in it (or the domain itself), and the proxy. HyperProx refuses a name
that already has an A, AAAA or CNAME record and shows the exact record it will create. Placement, ID and
address come from the same rules as the Catalogue ([Naming & addresses](settings.md#naming--addresses), the numbering your
guests follow, or the node's own network, with the same typed confirmation to go outside them), with small,
medium and large sizes. The review shows the
container, the DNS record, the proxy host, the certificate and the vault item; Install asks for your master
password. The run creates the container, installs the site, creates the proxy host and the record, waits
for the name to resolve, gets the certificate and checks the public `https://` address. If it fails, the
clean-up removes only what that run made: the container, the proxy host and the record (only while it still
points where the run set it). The certificate is left on the proxy.

Each site then has **Open site**, **Open WordPress admin** (a sign-in link that works once, for 60 seconds,
POSTed so no access log keeps it; admin only, a confirmation, audited), **Open Ghost admin** (its
`/ghost/` page; sign in with the owner email and the password from the vault), **Reveal password** (through
the vault), **Pull now** for a static site, **Health** for the container and the public address, and
**Metrics**. Each card also shows today's visitors and a sparkline of the last 24 hours. A Ghost site's card
also shows its Ghost version, published posts and members, read with the Admin API key from the vault (the
key never reaches the browser; kept for five minutes, **Refresh** reads again).

## Metrics: privacy-friendly analytics from the site's own log

Every 5 minutes HyperProx reads the new lines of each site's access log (nginx's, or LiteSpeed's) and turns them into counts.
Nothing is added to the site: no JavaScript, no tracking pixel, no cookies, and nothing is sent to anyone
else. The reading is one fixed, read-only script run in the container through the same `pct exec` path as
the rest of the Websites section, given only a checked log path (absolute, under `/var/log`, no `..`; for LiteSpeed also `/usr/local/lsws/logs/<file>`
and CyberPanel's `/home/<site>/logs/<name>.access_log`) and a position. It remembers the file's inode and offset,
so it carries on where it stopped, follows logrotate (the rest of `access.log.1`, then the new file) and LiteSpeed's
dated roll (`<log>.YYYY_MM_DD`), and starts again when a log is cut in place.

**What is counted, per hour:** requests; people, unconfirmed visitors and bots, each apart (see below); page
views by people (opening a page, not CSS, images or scripts); responses by class (2xx, 3xx, 4xx, 5xx); bytes
served; the top pages (paths only, the query string is dropped); the top referring sites (the host name only,
not the page, and not the site itself); broken links, the missing pages people asked for; browser, operating
system and kind of device of people (from a small built-in User-Agent reader); scanner probes by kind; and
the median and 95th-percentile response time when the log has `$request_time`.

**What counts as a person:** someone whose browser behaved like a browser. A visitor is a person when they
opened a page and, within two minutes, their browser fetched something the page needs from the site: an
image, a stylesheet, a script or a font (an answer of "not modified", from the browser's cache, counts too).
Someone who comes back to a page they loaded earlier that day and gets "not modified" also counts. Once
confirmed, they count as a person for the rest of the UTC day. Visitors who open pages but never fetch
anything else are shown apart as **unconfirmed**: most of them are scripts and scanners that pretend to be
a browser, though a person with images turned off would land here too. **Bots** are known by name
(crawlers, AI crawlers, uptime and certificate monitors, security scanners such as LeakIX, and HTTP tools
such as curl, python-requests, Node and Go clients), by a User-Agent no real browser sends (missing, too
short, years out of date, or one of the fakes scanners copy from each other; Chrome on Android's "Android
10; K" is real and is not one of them), and by behaviour: asking for `robots.txt`, a request that is not
HTTP, or a scanner's path makes the visitor a bot for that whole hour, page views and images included.

**HyperProx's own requests are never counted.** Its checks and detection say `HyperProx-…` in the
User-Agent, and the Metrics tab only shows how many there were ("HyperProx checks"). The name is public, so it
is believed only when the request also comes from one of HyperProx's own addresses: its own network interfaces,
the public address its requests to a site's public name leave from (read from the DNS provider's WAN lookup and
kept an hour), and any listed in `HYPERPROX_OWN_ADDRESSES` (comma-separated; for a HyperProx behind NAT, such as
in Docker, whose sites see the host's address). Even then it is believed only for ordinary requests and the few
paths HyperProx itself asks for. A request with HyperProx's name from any other address, or asking for a secret
file, an admin panel or anything else a scanner wants, is counted as a scanner.

**Scanner probes** are requests for things a website should not have or this one does not: secret files
(`.env`, `.git`, keys, backups), admin panels and consoles (`/phpmyadmin`, `/actuator`, WordPress's admin on
a site that is not WordPress), PHP files (`info.php`, and every `.php` on a static site), and APIs on a
static site. They are counted by kind on the **Security** card, not as broken links. If the site answered
one with anything other than a refusal, the card turns red and names the path (operators and up), because
that could be a file given away; an answer that is just the home page again (a catch-all) is shown apart.

**How visitors are counted without being known:** each request's address and User-Agent are hashed
(SHA-256) together with the site and a random key made for that day. People are counted once a day by that
hash. The key is deleted after two days, with the hashes, and nobody, HyperProx included, can then tell
whose hash it was; the same person on two days, or on two of your sites, cannot be linked. **Addresses are
never stored**, and no log line, address or salt is ever sent to the browser. Behind a proxy, the address
comes from the last public entry of `X-Forwarded-For`, believed only when the request came from a private
address (the proxy), so a visitor cannot choose it. When every request in the log comes from the proxy and
there is no visitor address to read, the Metrics tab says so: requests, page views, responses and pages are exact,
but **visitors are approximated**, because people using the same browser cannot be told apart.

**Kept for:** hourly counts 30 days, daily counts 13 months. Days are UTC days. Counts made before this way
of telling people apart (when everyone who was not a known bot counted as a person, and HyperProx's own checks
were counted too) are kept as they were and marked on the Metrics tab as **counted before the accuracy fix**;
they are not compared with newer ones for the trend or the traffic-spike alert.

**Also on the Metrics tab:** an uptime ring from HyperProx's own check of the public address every 5
minutes (with its latency), the certificate's days left (read from the public name every 6 hours), the
container's CPU, memory and disk now and its network over the last week (from Proxmox), and for WordPress,
read once an hour through WP-CLI with plug-ins and themes not loaded: the WordPress and PHP versions,
whether PHP-FPM runs, what has an update waiting, and the last PHP errors from the logs with addresses,
e-mail addresses and the site's folders taken out. HyperProx never updates WordPress from here.

**Who sees what:** every signed-in role can open the Metrics tab. A viewer sees totals only; operators and
up also see pages, referrers, missing pages, the paths of scanner probes, WordPress and which container it is. Changing anything is admin.

**Alerts** go through **Settings → Notifications** (the *resources* family, beside Prometheus's alerts), one
message when a problem starts and one when it clears: the site is **down** (2 failed checks in a row), **server
errors** above 5% of the requests in the hour so far, or the last hour while this one is quiet (from 20 requests), the **certificate** has under 14 days left,
and a **traffic spike** of 10 times the usual hour of people's requests (the week before, from 100 requests).
Bots and scanners never make a traffic spike: when they burst instead, the Metrics tab shows a **scanner burst**
note, and nothing is sent. Both need a day of hours counted the new way, so after this update they stay quiet for
about the first day. Each limit can be
changed or turned off per site on its **Alerts** tab. The Monitoring page shows a **Websites** panel and the
site alerts in its feed. Prometheus scrapes `hyperprox_site_*` gauges (up, check latency, people, unconfirmed visitors,
page views, requests by class, bot requests, scanner probes and probes answered, p95, certificate days), labelled by site name only, through the existing
`/api/plugins/metrics` endpoint and its token, and Grafana has a **Websites** dashboard.

## Add an existing site

For a website you built by hand in a container. The **Add existing** tab of Websites (admins only) opens on
a list of the websites HyperProx found, built without changing anything:

- every enabled host on every proxy instance, with its names, matched to the guest it forwards to by that
  guest's own network config (or, for a guest without a fixed address, the address it reports while
  running). Hosts that forward to the same guest and port are one site. A host that forwards to a node, a
  VM or an address that is not a guest is listed but cannot be added: only a container can;
- running containers that listen on port 80 or 443 with no proxy host, looked at for up to 25 seconds in
  all (the list says when time ran out; **Refresh** looks again);
- for each container, one read-only script: the listening ports, which of nginx, Apache, LiteSpeed or Caddy is
  installed, the lines of `nginx -T` (or Apache's site files, or LiteSpeed's configuration) that place a site and
  its log, and whether a `wp-config.php` (or any `.php` file) sits in a site's root. From those HyperProx picks the access log of the server block
  whose `server_name` matches the site (else the one it inherits, else nginx's default), reads whether its
  format has the request time and `X-Forwarded-For`, and calls the site **WordPress** (a `wp-config.php` in
  its root), **Static** (nginx serving a plain root), **Ghost** (nginx proxying to a Ghost: a running `ghost` image or a Ghost-CLI install; added as Ghost, with metrics like any other site) or **Other**. Only paths and yes/no facts leave the
  script's answer: no configuration text, header or log line is returned or kept.

**LiteSpeed and CyberPanel** sites are supported read-only, and HyperProx offers no changes for them. Discovery
reads OpenLiteSpeed's `httpd_config.conf` (the listeners and their domain → virtual host maps, each virtual host's
`vhRoot`, the server's access log and `useIpInProxyHeader`) and each `conf/vhosts/<vhost>/vhost.conf` (its
`docRoot`, `vhDomain`/`vhAliases`, `accesslog` with its `logFormat`, `errorlog` and lsphp), filtered in the
container to the lines that place a site, so keys, passwords and rewrite rules stay there. The proxy's name is
matched to its virtual host and log (CyberPanel's is `/home/<site>/logs/<site>.access_log`, in the combined format
wrapped in an extra pair of quotes, which is read as it is), and the site is **WordPress** (a `wp-config.php` in
its `docRoot`), **Static** (plain files) or **Other**, with the server shown as **LiteSpeed**. For WordPress, WP-CLI
runs with the site's own lsphp (`/usr/local/lsws/lsphpNN/bin/php`), since the container's `php` is often another
version. If LiteSpeed logs only the proxy's address ("Use Client IP in Header" is off), the site can still be
added; the tile, the check and the Metrics tab say that visitors are approximated, and that you can turn that
setting on yourself in LiteSpeed WebAdmin (Server Configuration → General) for exact visitors. HyperProx never
changes LiteSpeed, CyberPanel or their log format: the logging change below is nginx-only.

Each tile shows the name, the guest, the kind, whether the public address answers, and **Already added**
for a site HyperProx knows. Picking one fills in the container, address, log and kind, shown read-only
with **Edit** to change them, and runs **Check**: the log exists and can be read, the format of its last
lines, whether nginx and WP-CLI are there, and whether every request seems to come from the proxy with no
`X-Forwarded-For` (then visitors cannot be told apart). **Enter manually** gives the empty form instead.
The list is kept a minute. **Add site** asks you to confirm and records it like a site
HyperProx made, but HyperProx only reads from it: there is no Pull now or admin sign-in for it, and
**Stop tracking** (a confirmation, see below) removes only HyperProx's record and numbers. When the log has no
request time (or, behind a proxy, no `X-Forwarded-For`), the next screen offers that logging change
straight away.

A hand-built nginx usually logs in the combined format, with no response times. That offer (**Show the
logging change**) and the site's **Alerts** tab later (**Preview the change**) open the same preview: HyperProx reads nginx's configuration and shows the exact lines it would
change: a plain `access_log <log>;` becomes `access_log <log> hyperprox_metrics;`, and one `include` line after
`http {` brings in a new file with the format. A line with its own options or format is left alone and listed.
**Make this change** asks you to confirm, refuses if any file changed since the preview, backs each
file up beside itself (`.hyperprox-bak-<time>`), runs `nginx -t`, and reloads nginx only if the test passes;
otherwise every file is put back. Nothing in a site is ever changed without this.

## Deleting a website

**Delete** on a site's card (or on its own page) shows exactly what would be removed, one checkbox per thing,
and changes nothing until you confirm:

- **The site record**, with its metrics history and the collector's state. Always included.
- **Its DNS record**, at whichever provider serves the zone. Ticked only when HyperProx recorded making it
  when it published the site, and it still points where HyperProx pointed it. Otherwise it starts unticked,
  says why, and can only be ticked with the site's name typed out. Other records with the same name (a TXT,
  say) are listed and left alone.
- **Its proxy host**, and on Nginx Proxy Manager **its certificate** when no other proxy host, redirection,
  404 host or stream uses it. The same rules decide what is ticked and what needs the name typed. A host that also serves other names
  starts unticked. The certificate goes together with its host, or on its own once the host is already gone.
- **Its container**, only for a site HyperProx installed, and never ticked for you: it deletes the container and
  its disk, permanently, and you type the container's hostname to confirm. HyperProx refuses if the container's
  hostname or its install mark no longer match the site. It takes the container out of HA, stops it, deletes it with `purge` (never older disks that happen
  to carry its ID), takes its ID out of every backup job (a job that listed only it is deleted, so no dead ID
  fails the job on every node), and removes a backup-server NAS mount it made for it. That clean-up finds the
  node on your home cluster and signs in with its saved login only to a pinned host key, whichever cluster
  the page is showing.
- **Its vault item**: the logins the install generated (the admin and database passwords, and for Ghost its
  Admin API key and mail password).
  Ticked when the container is being deleted too (it follows the container's checkbox) or is already gone,
  unticked otherwise. An item that existed before the install is kept. If the container does not go, the
  vault item is kept as well.

Something already gone shows as **already gone** and is skipped, never an error. A site whose container was
deleted outside HyperProx shows **Container gone** on its card; deleting it removes what is left, plus its ID
from any backup job that still lists it. For an adopted site the only default is **Stop tracking**: its
container is never offered, and its DNS record or proxy host is removed only if you tick it and type the
site's name, because HyperProx did not make them.

The delete is admin-only, is confirmed on the page first, and refuses API tokens. The preview is yours, for that
site, works once and lasts ten minutes. Each item is written to the audit log before it is touched (if the
log cannot be written, the item is not touched) and after, re-read just before it changes (if it changed
since the preview it is left alone), and read back afterwards. If something fails, every item says what
happened and the site record stays, so **Preview again** offers only what is left.
