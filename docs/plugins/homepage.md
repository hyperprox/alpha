# Homepage dashboard

[Homepage](https://gethomepage.dev) is a start page with a tile for every app you run. Install it from the
Catalogue (Apps, Homepage), then open **Plug-ins, Homepage** (admins only: the preview shows every service's
address on your network). HyperProx finds Homepage installs by itself: its own Catalogue installs, the
service scan (Homepage answers on port 3000), and the install note the Catalogue leaves on a container. It
connects each one by itself, the same way for every install: it looks inside that guest once, read-only,
for the Homepage container and the folder Docker mounts as its config. It never guesses a path. When one
guest runs two Homepage containers, the page asks which one. A new dashboard (no `services.yaml`, Homepage's
own sample, or a file that is exactly what HyperProx wrote before) also gets its first fill by itself, with a
backup of each file. A dashboard that holds your own groups is never written by itself: the page shows the
diff and **Apply**. Auto-sync stays off until you turn it on. **Disconnect** is remembered: HyperProx does
not connect that dashboard again until you press **Connect again**.

**What it can do**
- Preview exactly what HyperProx would write to Homepage, then apply it.
- Keep Homepage in step automatically, every five minutes, when you turn auto-sync on.
- Start Homepage when it has stopped, and back up and restart a services file that is not valid.
- Add service widgets, one service at a time, with keys from the vault.
- Delete old copies of the key file.

The page then shows the dashboard HyperProx would write, drawn the way Homepage draws it, and the line diff of
each file:

- **What goes on it**: every service HyperProx knows is running: what the service scan and the Catalogue
  found, Catalogue installs, the addresses saved in plug-ins (and their device lists), proxy hosts, your
  Websites, the cluster itself and HyperProx. Each gets a name, an icon from Homepage's icon set, a short
  description and an up/down dot. They are grouped as Media, Downloads, Infrastructure, Home, Dev and
  Websites. Running guests with no web service can be listed too, in a Guests group with a ping dot.
- **Links**: the public address when a proxy host serves the service, otherwise its LAN address with its
  port. The up/down check asks the LAN address (on a path that needs no sign-in, such as Plex's `/identity`).
  For a proxy host with nothing else known behind it, the check asks the public address.
- **Left out**: guests tagged `hyperprox-ignore`, guests on Remote access's "never look inside" list, and any
  subnet you list on the page. A device that belongs to another cluster is left out too. **Leave off the
  dashboard** on a tile hides that one entry.
- **Your edits are kept.** HyperProx owns only the groups it wrote. The file's header names them and each one
  is marked `# managed by HyperProx`. Your own groups stay where you put them, unchanged. An entry you add
  inside one of HyperProx's groups stays. An entry of HyperProx's that you edit is left as you edited it. A
  group of HyperProx's that you delete is not put back (the page offers **Bring them back**). If you already
  have a group called, say, Media, HyperProx's is called Media (HyperProx) (or Media (HyperProx 2), whichever no
  group uses yet), and it never repeats an entry your Media already has. No group name is ever written twice. A group becomes yours only when you choose **Make a group yours** on the page: from then on
  HyperProx never writes it, and **Let HyperProx manage it again** hands it back (HyperProx then takes back only
  the entries in it that are exactly its own). An entry that is missing for a while, say while its guest is
  stopped, comes back into its group when it reappears. Comments in the file are not kept when it is rewritten;
  the backup has them.
- **A file HyperProx has no record of** (after a reinstall): it takes back only the entries in the groups its
  header names that are exactly what it would write now. Anything else in them is treated as yours.

**Apply** writes exactly what the preview showed. The preview is good for ten minutes and only the person who
made it can apply it. Each file is first copied to a dated backup beside it
(`services.yaml.bak-hyperprox-<date>`; the newest 20 are kept). The write is refused if the file changed since
the preview. The YAML is made with a YAML library and read back before it is offered. Homepage reloads its
config by itself, so nothing is restarted. Afterwards HyperProx asks Homepage for its service list and checks
that every entry is there. Every write is in the audit log, written before anything changes. One write runs at
a time per dashboard.

If part of the inventory could not be read (the guest list, the exclusion list, the service scan, the proxy
hosts, the plug-ins and so on), the preview says which, and **Apply** needs **Apply anyway** ticked. A plug-in
whose settings cannot be read (the vault is locked, say) counts as the plug-ins not being read. Without the
exclusion list, or without the guest list the exclusions are applied through, it does not apply at all, and the
preview leaves out everything tied to a guest. **Back it up and start it fresh** follows the same rules. A Homepage guest that is tagged `hyperprox-ignore` or on Remote
access's list is never contacted, and while that list cannot be read HyperProx contacts no Homepage guest.

**Auto-sync** is off until you turn it on. When on, HyperProx looks every five minutes, and a minute after a
Catalogue install finishes. It rewrites the dashboard when something changed (a new guest, proxy host, install
or removal), at most once every ten minutes, and only when the file would change. It never writes while
any of the guest list, the exclusion list, the service scan, the proxy hosts or the plug-ins could not be read. **Sync now** builds a fresh
preview at any time.

**Health** lists what is wrong, each with a button: Homepage not answering or stopped (**Start
Homepage**), the config folder moved (**Use the folder Docker mounts now**), a `services.yaml` that is not
valid YAML (**Back it up and start it fresh**, which asks first), a folder that cannot be written, widgets
that wait for keys, a key on the guest that is no longer the one in the vault, and old copies of the key file
(**Delete the old key backups**, which asks first and is confirmed on the page first).

**Service widgets** (Sonarr's queue, Plex's streams, the cluster's load and so on) are opt-in per service and
off by default. Homepage reads their keys from its own config, so **they are stored in plaintext on the
Homepage guest**: in `homepage.env` beside its compose file (mode 0600, readable by root there), in the
container's environment, and in that file's dated backups until you delete them. The page says so before you
choose any. Turning widgets on and **Write the keys to the guest** both ask you to confirm, and
API tokens can never do either. The keys come from HyperProx's vault (each plug-in's own settings). A widget is
offered only on the entry at the address that plug-in is set up for, so a key never goes to another server of
the same kind. `services.yaml` only ever holds a `{{HOMEPAGE_VAR_...}}` placeholder, and no other value HyperProx
writes contains `{{` or `}}`. A key with a quote, a backslash, `{{` or a line break in it is refused. HyperProx
remembers a hash of each key it wrote, never the key itself: when a key is changed or removed in the vault, its
widget waits until the keys are written again. While the vault cannot be read, the keys on the guest are taken
as they were, and none is written. Writing the keys recreates only the Homepage container so it reads them
(with every compose file the project was started with). Turning a widget off, revoking the token or
disconnecting takes its keys off the guest again; turning one off while the guest cannot be reached is refused
unless you save anyway.
Homepage's key file is its own: the stack's shared `.env` is never written or handed to Homepage. Catalogue
installs of Homepage create `homepage.env` empty (mode 0600) and list it as `env_file: [homepage.env]`, which
every Compose version reads. For an older install the page offers **Let Homepage read its key file** (master
password again): it adds that one line under the Homepage service and changes nothing else in the file. If
the file is not laid out simply enough to do that safely, it says so and shows the line to add by hand. For the cluster widget, **Make a read-only Proxmox token** creates a privilege-separated token with only
`PVEAuditor` on `/` (a confirmation). HyperProx keeps the token's secret in the vault and records the
token so it can be revoked; a token that is already gone from Proxmox counts as revoked. A dashboard with a
token cannot be disconnected until the token is revoked. When the guest cannot be reached to take its keys off,
disconnecting asks again and names what is left there.
