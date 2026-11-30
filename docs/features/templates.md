# Templates

**Templates** is where you get the things Proxmox installs from, and where you make new containers and VMs from them. It has four tabs.

- **Containers.** Proxmox's own list of container templates as a gallery of tiles: system images (Debian, Ubuntu, Alpine, Rocky, Alma, Fedora, Arch and more) and TurnKey appliances (WordPress, Nextcloud, GitLab and many more). Search, filter by category, and see at a glance which ones are already downloaded and on which storage. Press **Download** to fetch one to a storage that holds container templates; a progress bar follows the download. Only templates built for your nodes' CPU are shown.
- **ISO images.** Every ISO on every storage, with the guests that still use it. **Download an image** takes a web address and the checksum the publisher lists; Proxmox downloads it and checks the checksum itself, and throws the file away if it does not match. Downloading without a checksum needs a tick-box and is refused over plain `http`. Addresses that point at the node itself (loopback, link-local) are refused. Uploading from the browser is not offered; use a web address.
- **VM templates.** Your VM templates as tiles, with their size, whether they have a cloud-init drive and how many linked clones depend on them. **Turn a VM into a template** lists only stopped VMs that are not in HA, and says it is one way. **Create VM from it** opens the wizard for a linked or full clone.
- **Cloud images.** The quick start for cloud-init. Pick an official Debian or Ubuntu cloud image. HyperProx reads the publisher's checksum file, has Proxmox download the image to a storage that accepts disk images to import, builds a VM from it with cloud-init (user, SSH key or password, DHCP), and turns it into a template. Then deploy copies from the VM templates tab. This needs a storage with **Import** ticked under Content in Proxmox; the tab says so if there is none.

## Create from template

The wizard opens from a container tile or a VM template and is one form, then a plan, then a tracked job.

1. **Where.** The node picker uses the same placement scoring as the Catalogue and load balancing: it suggests the node with the most room, says why, and marks nodes that are too tight.
2. **ID and address.** The ID and address come from your **naming rule** (Settings, Naming and addresses, shared with the Catalogue): your subnet, range, gateway, bridge and how IDs are numbered. With no rule saved, the next free ID and DHCP are offered, with a warning. Addresses are checked against every guest's settings, the running guests and the nodes before the plan is accepted, and again before anything is created. Going outside the rule needs you to type the address (or DHCP).
3. **Resources, storage, network.** Cores, memory, disk, storage, bridge, VLAN, DNS.
4. **Login.** HyperProx makes a root password or an SSH key pair (or both), or uses a public key you paste. It saves the login in the vault before the guest exists. A VM needs a cloud-init drive for the login to be set; without one, the clone keeps the template's own.
5. **Extras.** Start when created, add to HA, add to an existing backup job that lists guests by ID.
6. **Plan.** You read exactly what will happen. Nothing has run. **Create** asks you to confirm, then runs as a job with the steps and live output on the page.

If a step fails after the guest exists, the guest is left as it is and named; nothing is destroyed on your behalf. If the guest was never created, the vault item made for it is removed.

## Safety

- Admin only. Every change is confirmed on the page, refused to API tokens, written to the audit log and respects the busy marker, so an update or a deploy waits for a running job.
- Deleting a downloaded ISO is refused while a guest still uses it, and when some guest could not be read. A container template cannot be traced to the containers made from it, so deleting one only removes the file.
- A VM is converted only when it is stopped and not in HA, and HyperProx checks that Proxmox reports it as a template afterwards.
- Generated logins are never shown in the job output and never written to the audit log. See them in the vault under `apps`, as `guest-ct-<id>` or `guest-vm-<id>`.

## Catalogue

The Catalogue links here, and both use the same naming rule and placement scoring, so an app installed from the Catalogue and a guest created from a template land the same way.
