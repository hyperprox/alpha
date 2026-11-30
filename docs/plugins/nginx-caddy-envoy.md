# NGINX, Caddy and Envoy

HyperProx connects each of these web proxies by itself: one installed from the Catalogue, or one it finds
running in a guest it manages. A guest you told HyperProx to leave alone is never entered. If it finds more
than one it can use, it asks you to pick under Plug-ins, "Connecting by itself".

**What the page shows**
- A health ring with the version and a one-line verdict.
- Active connections, traffic and the share of requests that failed on the server side.
- Certificates and when they end (Caddy gets and renews its own; NGINX uses certbot where it is installed).
- What needs attention, each with a button where HyperProx can fix it.
- Any proxy it found that is not connected yet, and why.

The page reads again every 30 seconds while the tab is open, and shows when it last read.

**Fixes (admin only, each confirmed first)**
- NGINX: reload, test the configuration, start, turn on the status page, renew certificates.
- Caddy: reload, retry certificates, start.
- Envoy: reload the configuration.

**Stop watching** removes the proxy from HyperProx. It does not touch the proxy itself.

NGINX and Caddy installed from the Catalogue also join the Proxy page, so you can publish apps through them.

## What gets installed

Three proxies in the Catalogue (Reverse proxy), each with its own plug-in page.

| | Installs | Its admin or status interface | On the Proxy page |
|---|---|---|---|
| NGINX | 1.31.8 mainline from nginx.org's Debian repository | status page on the container's own 127.0.0.1:8081 | yes, as a managed NGINX |
| Caddy | 2.11.7 from Caddy's Debian repository, run with `--resume` | admin API on the container's own 127.0.0.1:2019 | yes, as a managed Caddy |
| Envoy | 1.40.2, the release binary checked against the checksum Envoy publishes | admin on the container's own 127.0.0.1:9901 | no: its routes stay in its own files |

Each goes into a new Debian 13 container, without Docker. A repository key is trusted only when its
fingerprint is the one HyperProx expects, and a download only when its checksum matches. None of the admin
interfaces can be reached from your network: HyperProx reaches them through the container, the same way it
runs every command in a guest, so a guest tagged `hyperprox-ignore` or on Remote access's "never look inside"
list is left alone. When the install answers, an NGINX or Caddy is added to the Proxy page by itself, so you
can publish apps through it straight away. HyperProx's hosts on NGINX live in
`/etc/nginx/conf.d/hyperprox-hosts.conf`; every change is checked with `nginx -t` first, and a change NGINX
refuses is put back as it was.

**The plug-ins connect by themselves.** A proxy the Catalogue installed (or one the Catalogue sees running, or a
container whose notes say the Catalogue made it) is connected after one read-only look inside. **Stop watching**
is remembered. Nothing is typed in: there is no address or login to give.

What each page shows, drawn as a route map (the names on the left, a wire through the proxy, every target with
a dot that says whether the container can reach it), gauges and bars:

- **NGINX**: connections and requests from its status page, every site and upstream, the `nginx -t` result,
  every certificate the configuration names with its remaining life, and the requests of the last five minutes
  by status (the error rate is the 5xx share).
- **Caddy**: its routes and where they forward, each upstream's requests and failures, every certificate it
  holds, and the names still waiting for one.
- **Envoy**: its clusters with every host's health, its listeners, and its requests and 5xx since it started.

Every problem shown has its fix when one exists: **Start** a stopped proxy, **Turn on the status page**,
**Test the configuration**, **Renew certificates** (NGINX with certbot), **Retry certificates** (Caddy),
**Undrain** a drained Envoy. Other actions sit beside them: **Reload** (NGINX checks its configuration first;
Caddy reloads through its API; Envoy picks its listener and cluster files up again, and says so when it
refuses one), **Drain** an Envoy (its health check answers failed, so a load balancer in front stops sending
it traffic) and, for an Envoy whose configuration is all in its startup file, **Restart** after a check.
Actions are for admins signed in to HyperProx (never an API token); each shows what it does and asks first, runs
only if a reading taken at that moment still offers it, and is recorded in the audit log. Anyone signed in can read
the pages; reading a proxy again on demand, and the list of proxies found but not connected, are for admins.
Envoy runs as its own user with only the right to bind its ports, and a read-only view of the system.
