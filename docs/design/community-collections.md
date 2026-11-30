# Design: community collections (not built)

Status: designed, disabled, not built. The Catalogue's **Catalogue sources** panel shows it switched off and cannot turn it on; the server refuses to save it as on.

## What it is

A collection is a list of installable things (container templates, TurnKey-style appliances, app recipes) published by someone other than Proxmox or TurnKey, at a web address you add. It plugs into the same machinery as Proxmox's own list: the daily Catalogue sync reads every source through one interface (`Source.read()` in `lib/templates/catalogue-sync.ts`) and diffs it, so new, updated and withdrawn entries are noticed the same way.

## Review step (the reason it is off)

Nothing from a collection is installable until you have reviewed it.

1. **Add.** An admin adds a collection by https address. HyperProx reads it once, never installs anything, and shows what it lists.
2. **Pin.** The address is pinned to the content it was reviewed at (a hash of the index). A changed index is a new review, never a silent update.
3. **Review.** For each entry the review page shows who publishes it, the download address and host, the checksum, what it would run (the install script, in full), the ports it opens and the packages it pulls. An entry with no checksum, an http address, a script that fetches and runs more code, or a download from an address on the node itself cannot be approved.
4. **Approve per entry.** An approved entry appears in the Catalogue with a **Community** badge and the collection's name. Approving one never approves the next version of it: a changed entry returns to review.
5. **Install.** Same wizard, same plan, same confirmation as everything else, and the plan names the collection.

## Rules

- Off by default, and a collection can be removed at any time; guests already made from it are never touched.
- A collection holds no credentials and sees no cluster data. HyperProx only fetches from it.
- Fetches go through the same address checks as ISO downloads (no loopback or link-local hosts) and are rate limited.
- Everything added, approved and removed is audited.
