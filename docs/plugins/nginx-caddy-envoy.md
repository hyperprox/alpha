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
