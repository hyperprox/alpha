# AI assistant

## AI Assistant

Open the **Assistant** tab of the AI side panel (it moved there from the AI page, so it stays open on every page), then type a question ("how many containers are running?") or a request ("deploy Gitea at
git.example.com"). Questions are answered from live summaries of the cluster, DNS, proxy, certificates
and plug-ins, and common ones are answered without calling a model. Requests become a plan built from
the real cluster (nodes, free memory, storage, DNS zones, free IDs) and checked before you see it; the
assistant asks for anything it is missing. After you confirm, it creates the container, installs the
service, adds the proxy host and DNS record, waits for DNS and requests the certificate through
Nginx Proxy Manager (using `LETSENCRYPT_EMAIL` from `.env`, or the NPM account email).

The assistant can install Nextcloud, Jellyfin, Gitea, Uptime Kuma and Homepage. Installing needs a
node login (see Catalogue); without one, it does everything else and shows the commands to run. When
[Naming & addresses](settings.md#naming--addresses) is saved, a deploy you give no address gets the next free ID and
address from it; DHCP when it says never, or an address outside the range, is refused with the address that
fits (the wizards are where you can confirm an exception).

**More than one cluster.** The assistant answers about the cluster picked at the top of its page (the
home cluster unless you pick a remote, or open the page with `?cluster=<id>`). A question can name
another cluster ("how is Remote server doing?", "restart plex on the remote") or all of them ("what
GPUs does each cluster have?"). Each cluster's facts are read through that cluster's own connection and
labelled with its name, and an answer that is not about the home cluster alone starts with a line
saying which clusters it is about. For each cluster it knows the nodes, guests, storage, HA and Ceph,
the last backup run, the GPUs (whether load is measured, and whether the video line was checked with
vainfo or estimated from the model name), monitoring, Send files copy jobs and the hardware scan. DNS,
proxy hosts, certificates, plug-ins, updates and deploying a service belong to the home cluster; asked
about them on a remote, it says so. A cluster name it does not know, or "the remote" when you have
more than one, gets a question back listing your clusters.

**What else it reads.** Each source is read-only and labelled with the NAS, house or site it is about:

- **QNAP**: each NAS's health, disks with SMART and their last test, volumes and how full they are,
  temperatures and fans, firmware and whether an update is available, and the alerts the QNAP plug-in
  raises. A NAS beside a remote cluster is labelled with that cluster. A disk's serial number is given only
  for a disk with a SMART warning; host names, addresses and MACs never.
- **Proxmox Backup Server**: each backup server's health and its reasons, each datastore's use,
  deduplication and last GC, the stale backup groups, the prune, GC, verify and sync jobs with their last
  and next run, and the failed tasks of the last day. Never an address or a token.
- **Network storage** on every cluster: each NFS or CIFS server the nodes mount, named by its Proxmox storage
  ids (never its address), with shares, volumes and how full it is.
- **Alerts**: what Prometheus has firing and pending now, in each rule's plain words, including the hardware
  ones (graphics card not responding, graphics card or processor hot, fan stuck at full speed), and whether
  each was sent to notifications or is on the not-forwarded list. When Prometheus does not answer, it says so.
- **Notifications** (admins only): each channel, on or off, what it receives (severity and kinds of event),
  quiet hours, whether it is private, and its last delivery result as a code. Never a URL, chat id or token.
- **Home Assistant**: every house, its devices by room and their state. Locks, alarm panels, garage doors and
  other security devices are given as their state word only (locked, unlocked, armed, disarmed, open,
  closed).
- **Websites** (admins only): each site HyperProx made, its kind, public address, container and node, whether
  the public address and the container answer, its certificate's expiry, and what the six-point standard
  covers for it today and what is not automatic yet.
- **Site metrics**: visitors, page views, error rate, p95 response time, top pages and referrers, and uptime
  per site, for today, this week or this month. Nothing collects these yet, so the assistant says the figures
  are not collected; the source plugs into the site-metrics module when it is added.
- **Plug-in pages**: for Plex, the Arr Stack, Unmanic, MikroTik, MeshCentral and Nextcloud, the figures their
  pages show (now playing, the download pipeline, encoding workers, the router's traffic, each Nextcloud's
  version, update and warning counts), in words.
- **Plex Clear-out and Library**: read only. How far back Plex's history goes, how much of each library has
  never been played, what the never-watched and idle lists add up to and their largest items, what the keep
  rules held back, how big the library is and how much of it Sonarr and Radarr manage. It cannot remove
  anything.

Using the assistant needs the admin role, and its sources also follow each page's own viewer rules (no
serial numbers or security device states for a viewer, and notification channels, websites and
certificates for admins only), so an answer never shows more than the same page would.

Common questions about these are answered by code: "is my NAS healthy", "which disk is failing", "what
alerts are firing", "why is the fan loud on node2", "is my website up", "when does my certificate expire",
"which lights are on in the living room", "how many visitors did blog.example.com get this week".

**New website, pull now, SMART test.** "Create a WordPress website at blog.example.com" asks for whatever
is missing, one question at a time (static site, WordPress or Ghost, the public name or LAN only, the site title,
for WordPress the admin email, and for Ghost the owner's email and name; Ghost's mail is set in the wizard), then plans it with the New website wizard's own code: the name is
checked against your DNS provider and proxy, the node, storage, bridge, ID and fixed address are the wizard's
recommendation (from [Naming & addresses](settings.md#naming--addresses), each address pinged from the node first), and
the plan is held for you for 10 minutes. The assistant installs nothing: **Review in
New website** opens that plan in the wizard, and Install there asks you to confirm, as it does by
hand. "Pull docs.example.com now" prepares the Websites section's Pull now for a static site (admin), and "run a
quick SMART test on disk 3 of nas1" prepares the QNAP page's quick SMART test (operator); each is a confirm
card, and an API token can never apply one. Restarting or shutting down a NAS, signing in to WordPress admin
and switching Home Assistant devices (security ones above all) are not offered: asked, the assistant says
they are done by hand, on their own pages. A request with a deploy verb and "static site" ("deploy a static
site at docs.example.com") still goes through the deploy planner above.

**Actions on any cluster.** The assistant can prepare: start, stop, shut down, restart, snapshot,
back up now or delete a guest; install or remove monitoring on a remote; and start a Send files copy.
It reads the request with code, not the model, and asks for anything missing or not exact (which
guest, which backup storage, which node, which folder), offering the real choices; it never picks a
guest whose name only partly matches. Preparing only reads (a copy
runs its dry run, monitoring scans the nodes); nothing changes until you confirm the card, which names
the cluster (amber, marked REMOTE, for a remote). The server then runs its own copy of the plan through
the same code as the Command center's buttons and reads the result back. A plan works only on the
cluster it was made for: confirmed for another cluster, after that server's address, port, certificate
or API token changed, or after the guest's settings changed, it does nothing. Your role and the confirmation
check are exactly what the same action needs by hand (deleting a guest and installing or removing
monitoring ask you to confirm; deleting also asks for the guest's name, typed, or its ID for a VM
with no name), the audit log records who did what on which cluster, including every refusal, and while
HyperProx is locked it does nothing. Editing a guest's
settings is not offered by the assistant: use the guest's Settings tab. Using the assistant needs the
admin role.

**What reaches the AI provider.** For a general question, the short summaries the assistant picks can
be sent to the AI provider you configured, which may be a cloud service: guest, node and storage names
of every cluster asked about, backup results, DNS zone and proxy host names, certificate names and
plug-in summaries, and for the sources above: NAS models, disk models and states (with a failing disk's
serial number for operators and above), alert titles and their plain lines, notification channel names and
results, Home Assistant room and device names with their states, website names and public addresses, and
site figures. Status, GPU, monitoring, copy and hardware-scan answers are worked out by code, and
those summaries are not sent. API tokens, passwords, certificate fingerprints, the remote servers' addresses and the
copy folders HyperProx stores are never sent. A reason Proxmox gives for a failed backup, and what a plug-in
reports, are passed on as they were written.

## AI side panel

The AI sits in a panel on the right of every page, so you can ask without leaving what you are doing. It is not on the sign-in page.

- **Always there.** Drag its left edge (or press the left and right arrow keys on it) to change the width, between 300 and 640 px and never more than half the window. The arrow at the top folds it to a thin rail. Open or folded, and the width, are remembered for each person in that browser. The conversation stays while you move between pages and is kept for the browser session; **Clear** empties it.
- **On a phone** (768 px wide or less) it is a round button in the corner that opens a full-height sheet. The conversation is the same one.
- **It knows where you are.** Each question carries the name of the page. On Arr Stack's Downloading tab, **Ask about this** on a row sends that download to the panel, so "why is this stuck?" is about that item. Only admins see the button. Other pages do not have it yet.
- **Ask tab.** This is the operator (see AI operator below). Every answer shows which tier gave it and the playbooks it used. **Tier** lets you force one tier instead of Automatic. The month's estimated spend against your cap is at the top. If Opus needs your OK, the approval is in the conversation, with exactly what would be sent. If a model cannot be reached, the answer says so and offers a button such as **Ask Haiku instead**. Nothing is sent to another model until you press it.
- **Slow answers.** A local model can take a minute or two. The panel shows that it is working, with the seconds counting, and the rest of the page stays usable meanwhile. HyperProx waits for the whole answer; it does not show it word by word.
- **Proposed fixes.** When you point the panel at one Arr Stack download, the answer can suggest fixes as cards: look for another copy, retry the import, or move it to the top. The operator only suggests them. A card does nothing until you press its button, and then it runs the same action as the ⋯ menu on that row, with the same admin role, confirmation and audit entry. Looking for another copy shows what it would remove first, and then asks you to confirm.
- **Assistant tab.** The AI assistant, described in the next section, moved here from the AI page. **AI** keeps the models and providers, and **AI → Operator** keeps only the operator's settings.

The Ask tab needs the admin role. Without it the panel says so and the box is switched off.

## AI operator (tiers)

**AI → Operator** holds the operator's settings. You ask it questions in the AI side panel, which sends each question to the cheapest model that can answer it, and moves
up only when it has to. There are four tiers, cheapest first: a **local model** (any server that speaks the OpenAI
chat format, so nothing leaves your network), then **Haiku**, **Sonnet** and **Opus** from Anthropic. In this first
version it answers questions and drafts; it does not change anything on your cluster.

- **Where a question starts.** A request to build something (a script, a service) starts on Sonnet. Anything else,
  such as a fault, starts on the local model. Start a question with "ask Sonnet:" (or Haiku, Opus, local) to pick the
  tier yourself.
- **Scoring.** If the local model is a llama.cpp server (`llama-server`) and it is up, it first scores the four tiers
  for the question in one short call (no text is generated, just the odds of A to D). When its top choice is at least
  60% sure (adjustable), the question starts on that tier instead of the rule above. A question that matches a playbook
  keeps the playbook's start. If the local model is offline, not a llama.cpp server or unsure, the rule above applies
  unchanged, and a failed score never moves a question up. A score of Opus still asks you first.
- **When it moves up.** Every answer says how sure the model is. A low-confidence answer goes to the next tier that
  is switched on and set up, and a tier that is off is never called. So does the same problem coming back within two
  hours, and a fix that you report did not work. One question tries at most four tiers. A model that cannot be reached (wrong key, offline, server error) never moves the question up: you get a plain error and nothing is sent to another model. Every answer is labelled
  with the tier and model that gave it and the tiers tried before it.
- **Opus asks first.** By default Opus never runs on its own: you see why, and exactly what would be sent, and
  approve it once. The approval works for that question only and expires after five minutes. You can turn this off under **Safety**.
- **Spend.** Each call is recorded with its tokens and an estimated cost from a built-in price table (you can
  override the prices through the settings API). A monthly cap in dollars (0 means none) is counted per calendar month
  (UTC). Once it is used up, or a call would go over it, the cloud tiers are skipped and only the local model is used.
  The local model costs nothing. These are estimates; your provider's invoice is the real figure.
- **Privacy.** Before anything goes to Anthropic, IP addresses, domain names and the host part of web links are replaced with
  placeholders such as `addr-1` and `host-1`, and put back in the reply you see. Switch this off under **Safety**
  (that asks you to confirm). A list of keep-it-local topics keeps any question that mentions one of them on the
  local model, whatever tier you ask for.
- **Keys.** The Haiku, Sonnet and Opus tiers use the Anthropic key from **AI Assistant → Providers**. The local
  model's key, if it needs one, is pasted on the Operator page and goes straight into the vault; the page only ever
  shows "stored" or "not stored". Its address and the model names are ordinary settings in the database, not secrets.
  If HyperProx is locked, the operator does nothing and says so. Changing settings and asking need an admin sign-in; an
  API token cannot change them or ask. Viewers can read the tiers, the spend and the switches, but not the local server's address or the keep-it-local words.

## AI operator (handbook)

**AI → Handbook** is what the operator reads before it answers: **playbooks** (written-down fixes) and **house rules**.
Nothing is trained; the operator looks things up each time.

- **A playbook** has a title, tags, symptoms (what you would notice), a severity (low, medium or high), an area, and
  five written parts: **Checks**, **Cause**, **Fix**, **Safety** and a **Test scenario**. Only **approved** playbooks are
  given to the operator. Add, edit, approve, withdraw, export and delete them on the page, which is laid out for a phone
  first. Deleting asks first.
- **House rules** are one free-text note plus a list of rules, one per line. They go with every question, and where a
  rule and a playbook disagree the rule wins. The rules that touch the question come first; the rest are sent while they fit
  (about 5,000 characters), so the local model's 16K context always has room left for the answer.
- **Paste or import markdown.** A playbook is a markdown file that starts with `---`, then `title`, `tags`, `symptoms`,
  `severity` and `area`, and the sections `## Checks`, `## Cause`, `## Fix`, `## Safety` and `## Test scenario`. **Paste
  markdown** on the page adds one (it waits for approval). To load a whole folder into your own HyperProx, run
  `cd apps/api && node --env-file=../../.env --import tsx scripts/import-playbooks.ts /path/to/folder` on the HyperProx
  guest (add `--overwrite` to update ones already there). It reads the files and writes to the database only: they are
  approved, marked **Imported**, and a file named `house-rules.md` becomes the house rules. `README.md` and `INDEX.md`
  are skipped, and running it twice changes nothing. Keep the folder outside the HyperProx repository.
- **Finding the right playbook.** Each question is matched against the approved playbooks by keywords (no embedding
  model): words in the tags and title count most, then symptoms, then the written parts, and rare words count more than
  common ones. The best one to three are sent with the question; if nothing matches well, none are. **Test a question**
  on the page shows which would be used. The answer ends with **Playbooks used: ...**, and the answer card says what it was
  built from.
- **Live readings.** The operator is also given short, read-only readings of the areas the question is about, taken just
  now through the readings HyperProx already makes: the cluster, the Arr Stack queue (each show or film that is waiting
  or stuck, with its place in line), Unmanic, Plex, Live TV and the other plug-ins. At most three areas, read with
  your own role and a time limit, so a slow one never holds the question up. It cannot call anything or change anything.
- **Cloud models write drafts.** When Haiku, Sonnet or Opus answers a question about a fault that no playbook covered,
  and is not unsure, it also drafts a playbook. The draft is saved as **Drafted by a cloud model** and **Waiting for
  approval**; it is never used until you approve it. A model cannot approve its own draft.
- **Privacy.** Before anything goes to a cloud model, the house rules, playbooks and live readings are hidden the same
  way as your question (addresses, domain names and your node and guest names become placeholders and are put back in the
  reply), and a keep-it-local topic found in them keeps the question on the local model. Reading the handbook needs any sign-in. Changing it needs an admin sign-in, an API token cannot change it, and
  every change is recorded in the audit log by name, never by text.

The AI assistant can answer questions about the operator's own setup (which tiers are ready, the month's spend), and
never sees keys or your questions.
