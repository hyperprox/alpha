# Terminal (the Deck)

SSH in the browser to every guest (addresses come from Proxmox) and to hosts you add by hand, such as
a router or a NAS. One shared login can cover every cluster guest that has none of its own (not hand-added
hosts or plug-in devices). Sessions run in tmux on the target, so they survive closing the tab; a host
without tmux gets a plain shell and an offer to install it. The **Sessions** menu opens a host's existing
tmux sessions in their own panes. Installing tmux and listing sessions run only on a host whose key is
already pinned (open it in a pane first).

HyperProx decides where a saved login is sent: the address comes from Proxmox, the address saved with the
login, the hand-added host or the plug-in's settings, never from the browser. Node logins (the root logins
HyperProx keeps for its own node work) are not Terminal logins: no pane can open one, and the Terminal
cannot list, replace or remove them (Settings → Setup checklist manages them).

Open hosts from the palette (**+** or **Ctrl+K** on Windows and Linux, **Cmd+K** on macOS). Panes can
be tabs, columns, rows or a grid, and layouts can be saved by name. Host keys are pinned on first
connect, and a changed key is refused: no login is sent.

When a guest's key has changed, you do not have to compare fingerprints. HyperProx works out which guest
uses that address (a container from its network settings, a VM from what its guest agent reports) and
asks Proxmox for that guest's own SSH keys, read on its node, never over the network from the address
itself. Then it tells you what it found:

- **The key belongs to the guest.** It was most likely rebuilt, restored or renumbered. **Trust the new key
  and connect** pins exactly that key and reconnects.
- **The key does not belong to the guest.** Something else is answering at its address. Don't connect.
  An admin can still trust the key, but only by typing a confirmation.
- **HyperProx could not check.** No running guest has that address, more than one might, it belongs to a
  different guest from the one the pane is for, or the VM's guest agent is not running. The panel says why
  and shows the fingerprints, and an admin can still trust the key by typing a confirmation.

"Belongs to the guest" means the guest itself reports this key through Proxmox; it does not prove the
guest has not been compromised.

The panel also mentions a stopped guest that is set up with the same address. Every new pin is recorded
in the audit log with what HyperProx found, and API tokens cannot check or trust keys.
