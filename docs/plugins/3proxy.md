# 3proxy (forward proxy)

A 3proxy installed from the Catalogue gets its plug-in page (**Plug-ins, 3proxy**; admins only, since it shows who
used the proxy). HyperProx connects it by itself after the install: it looks inside that container once, read-only,
to confirm HyperProx's proxy helper is there, and records it. A guest tagged `hyperprox-ignore`, on Remote access's
exclusion list or in an excluded subnet is never connected, and **Disconnect** is remembered. The plug-in's card and
its Details show totals and refusals only, never a user name or a client address.

**What it can do**
- Add or remove users; each password is made for you and kept in the vault.
- Show a user's password through the vault, or give them a new one.
- Choose which networks may use the proxy, and whether it may reach your own.
- Turn per-user and per-device figures on or off.
- Run a check that proves the proxy is locked down.
- Start it again, or restart it.

- **How to use this proxy**: its address and port for each protocol, with copy buttons, and where to put them
  on Windows, macOS, iPhone and Android, Firefox, apps with a SOCKS setting and the command line.
- **Locked down**: a shield with the rules in force, and **Prove it now**, which runs the install's self-check
  again from the proxy with a user's password from the vault (it never leaves HyperProx).
- **Health**: each problem with its button: **Start it again** when it stopped, **Block my network again** when
  you had allowed it, and **New password** for a user whose password is not in the vault, or whose password change
  did not finish in time (the proxy may still have the old one).
- **Traffic**: a trace of requests a minute and bytes over 15 minutes to a day, open connections per protocol,
  requests per protocol, who used it by user and by device, and what was refused and why (no or wrong password,
  blocked by a rule). The figures come from 3proxy's own log, read in the container while the page is open.
- **Users**: add one (HyperProx makes the password and keeps it in the vault), **Show password** through the
  vault, **New password**, and **Remove** (the last user cannot be removed). A removed user or changed password
  stops working at once.
- **Settings**: the networks that may use it, whether it may reach your own network (asks you to confirm), and
  **Figures per user and device**: off shows only totals, 3proxy's log then keeps no client address or user name,
  and the log it wrote so far is emptied.
- **Restart** starts 3proxy again on its current config, after you confirm.

Adding, removing or resetting a user and changing the settings ask you to confirm. Every action is
audited. HyperProx changes the proxy only through its helper's fixed commands, with checked names and networks.
