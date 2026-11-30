# HAProxy

HyperProx connects each HAProxy it can see by itself: one it installed from the Catalogue, a HAProxy on the
Proxy page that runs in a container HyperProx manages, or one the service scan finds (HAProxy's metrics on
port 8405). It looks inside that guest once, read-only, for an admin-level Runtime API socket in the
configuration. A guest you told HyperProx to leave alone is never entered; a guest with two such sockets waits
for you to pick one (Plug-ins → HAProxy, "Connecting by itself").

**What it can do**
- Put a server back into service, drain it, or put it in maintenance.
- Change a server's weight, turn its health check on or off, or check it again now.
- Add a server to a backend, picked from your guests or typed as an address, or remove one.
- Change how a backend spreads visitors (round robin, least connections and more).
- Spread one app across several guests with a new backend, and publish it with its DNS record, proxy host and certificate.
- Save changes to the configuration, or make them last only until a restart.

Open **Plug-ins, HAProxy** (admins only: it shows every backend's addresses and changes live traffic). The page
reads HAProxy every 10 seconds while it is open and draws:

- **The traffic map.** Each public frontend with its sessions, request rate and errors, a lit line to each
  backend it sends visitors to, and each backend's servers as tiles: the state in words and colour (up, down,
  draining, maintenance), sessions and weight as bars, request rate, average response time, errors, and the
  health check's last result in plain words with when the state last changed. Backends no frontend uses are
  shown apart.
- **Problems, each with a button.** A server that is down shows why its check failed, with **Drain and
  investigate** and **Check it again now**. A backend with no healthy server is a red alert at the top, with
  **Bring it back** for a server left in drain or maintenance. A configuration that fails `haproxy -c` shows the
  error by line number, with **Check again**.

Tap a server for its actions: back into service, drain (finish current visitors, take no new ones),
maintenance (no traffic), weight from 0 to 256, health check on or off, check again now, and remove. Tap
**Manage** on a backend to change how it spreads visitors (round robin, least connections, by visitor address,
first available, random, or static round robin, each explained) or to add a server, picked from your guests or
typed as an address. Each change says whether it is **runtime only** (it lasts until HAProxy restarts) or
**saved** (written to the configuration, checked with `haproxy -c`, then HAProxy reloads). Saving needs the
Data Plane API, which a Catalogue install has; a HAProxy found any other way gets runtime changes only, and the
page says so. Destructive changes ask first, and every change is recorded in the audit log with who made it. API tokens
can read the page's data but never make these changes: they need a signed-in admin.

**Proxy load balancing.** Spreads the traffic for one app across several guests. (The **Load balancing** page is a
different thing: it moves guests between nodes.) Pick two or more guests running the same app, the port it answers on and a health
check page. HyperProx makes one backend for them with HTTP health checks and a rule in the public frontend that
sends visitors to it, by host name, or every visitor no other rule matches when you give no name. Give a host
name and tick **Also publish it** to have HyperProx make the DNS record, the proxy host on your public proxy and
the certificate too, pointed at this HAProxy; the name is checked first, so a problem there changes nothing.

You can also do this while installing HAProxy. The wizard's first step has an optional **Proxy load balancing now**
switch with the same form: the guests, the port, a health check page, how to spread visitors (each way explained) and,
if you like, a web address. Left off, the install is exactly the same as before. Switched on, the install goes on after
the plug-in is connected: it makes the backend through the same code as the plug-in's button, and it counts as
finished only once HAProxy shows every server and at least one of them healthy (and, with a web address, once that
address is published). Guests HyperProx leaves alone cannot be picked, and everything is checked again before
anything is created.

**Disconnect** removes it from HyperProx only. HAProxy keeps running untouched, and HyperProx does not connect
it again by itself until you say so.
