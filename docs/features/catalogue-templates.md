# Catalogue: base systems, TurnKey and your templates

Besides apps, the **Catalogue** is where you browse and install what Proxmox installs from. Three sections sit under the apps, and a **Catalogue sources** panel switches each on or off.

- **Base systems.** Proxmox's official container templates (Debian, Ubuntu, Alpine, Rocky, Alma, Fedora, Arch and more) as tiles. Search, filter by category, and see which are already downloaded. **Download** fetches one to a storage that holds container templates, with a progress bar; **Install…** creates a container from it. Below them are the official **cloud images** for VMs: HyperProx reads the publisher's checksum file, has Proxmox download the image, builds a VM with cloud-init (user, SSH key or password, DHCP) and turns it into a template. That needs a storage with **Import** ticked under Content in Proxmox; the section says so if there is none. Only templates built for your nodes' CPU are shown.
- **TurnKey.** TurnKey appliances from Proxmox's own appliance list (WordPress, Nextcloud, GitLab and many more), as normal tiles with a TurnKey badge.
- **Your templates.** Your own VM templates, with their size, whether they have a cloud-init drive and how many linked clones depend on them. **Clone…** makes a VM from one (linked or full).

## Sources

Proxmox official, TurnKey and Your templates are on by default. Turning one off hides its section; it changes nothing on the cluster. **Community collections** (collections other people publish) are designed but not built: the switch is shown, off and disabled. The design, including the review step, is in [design/community-collections.md](../design/community-collections.md).

## Installing

**Install…** opens one form, then a plan, then a tracked job. It is the same machinery as an app install.

1. **Where.** The node picker uses the same placement scoring as the apps and load balancing: it suggests the node with the most room, says why, and marks nodes that are too tight.
2. **ID and address.** From your **naming rule** (Settings, Naming and addresses, shared with every install). With no rule saved, the next free ID and DHCP are offered, with a warning. Addresses are checked against every guest's settings, the running guests and the nodes before the plan is accepted, and again before anything is created. Going outside the rule needs you to type the address (or DHCP).
3. **Resources, storage, network.** Cores, memory, disk, storage, bridge, VLAN, DNS.
4. **Login.** HyperProx makes a root password or an SSH key pair (or both), or uses a public key you paste, and saves it in the vault before the guest exists. A VM needs a cloud-init drive for the login to be set.
5. **Extras.** Start when created, add to HA, add to an existing backup job that lists guests by ID.
6. **Plan.** You read exactly what will happen. Nothing has run. **Create** asks you to confirm, then runs as a job with live output.

If a step fails after the guest exists, the guest is left as it is and named; nothing is destroyed on your behalf. If it was never created, the vault item made for it is removed.

## TurnKey plug-ins

Each TurnKey appliance is matched to a HyperProx plug-in where the app is the same one: Nextcloud to the Nextcloud plug-in, WordPress and Ghost to Websites, Jellyfin to the Jellyfin plug-in. The tile shows the match and the finished install links to it. Every other appliance gets the **TurnKey appliance** panel (`/plugins/turnkey`), which reads the appliance from inside and shows its version, its services (running or failed, each with a restart button), its web links (the app, Webmin, the web shell, Adminer, where present), TKLBAM backup status, waiting security updates (with an apply button, using Debian's own security policy) and where its login is kept in the vault. Every problem it finds has a fix button. Appliances are containers tagged `turnkey`; HyperProx adds the tag when it installs one, and you can add it to an older one.

## Requesting a plug-in

Every item with no plug-in of its own has **Request a plug-in**. It opens a pre-filled GitHub issue on the public HyperProx repository, filed from your own GitHub account: HyperProx holds no token and sends only the app name, its catalogue id and whether it is a TurnKey appliance, never anything about your cluster. When an issue for that app already exists, the button reads **Add your vote** and links to it. HyperProx reads the open `plugin-request` issues from GitHub's public API (no sign-in, cached about six hours, silent if GitHub does not answer) and lists the most requested first, with the thumbs-up count.

## Staying current

Once a day, at low priority, HyperProx runs `pveam update` on a node and compares Proxmox's appliance list with what it saw last time. New TurnKey appliances and base templates appear in the Catalogue by themselves with the name, description, home page and version TurnKey publishes. A newer version updates the tile. One that is withdrawn is marked **no longer offered**; guests made from it are never touched. The run writes a short **What's new in the Catalogue** note, sends a notification when three or more arrive at once, and re-ranks the list of appliances that deserve a plug-in next. If the check fails, you get an alert, and another when it works again.

## Safety

- Admin only. Every change is confirmed on the page, refused to API tokens, written to the audit log and respects the busy marker, so an update or a deploy waits for a running job.
- Generated logins are never shown in job output or written to the audit log. See them in the vault under `apps`, as `guest-ct-<id>` or `guest-vm-<id>`.
- Managing the files these downloads leave behind (space, deleting, ISOs) is on the Storage page, and turning a VM into a template is on the guest.
