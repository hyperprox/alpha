# Proxy and DNS

**Proxy** shows the hosts of every proxy you connect, in one table, each marked with the proxy that
serves it: Nginx Proxy Manager, Traefik (its dynamic file over SFTP, host key pinned), Caddy (admin
API), HAProxy (Data Plane API, config checked before every reload), Pangolin (its API) and NGINX (a file of
HyperProx's own in the container, checked with `nginx -t` before every reload; managed only). Several at
once are fine, two of the same kind included. The first Nginx Proxy Manager login lives under
**Settings → Proxy**; add the others with **Add proxy** on the Proxy page. Each proxy is either one you
already run (bring your own) or one HyperProx installed (managed).

Every change is a preview first: it lists each setting that would change, in words, and warns when a
certificate, force-HTTPS, HSTS or HTTP/2 is being taken off. Applying it changes only what you edited,
refuses if the host changed since the preview, and reads the proxy back to confirm. Hosts that another
tool made on Traefik, Caddy, HAProxy, Pangolin or NGINX are shown read-only. An NGINX or Caddy installed from
the Catalogue is added here by itself, as a managed proxy, once it answers. Scripts use the same preview and
apply calls (see [docs/proxy.md](../proxy.md)).

**DNS** lists the domains of every DNS provider you connect, GoDaddy and Cloudflare, each with a badge
for its provider, and every record. A card per provider says whether it answered and how many domains
it has; a Cloudflare account with no domains yet says so instead of disappearing. When a domain shows at
both (registered at GoDaddy, DNS moved to Cloudflare), the provider where the zone is active serves it,
and an active Cloudflare zone wins. **Add record** starts from what you want to do (point at this server,
a subdomain, email, verification) or a custom record. A records that differ from your current WAN IP are
flagged, and **DDNS Update** rewrites them to it.

Cloudflare takes a scoped **API token** with Zone: Read and DNS: Edit (Settings → DNS → Cloudflare). A
legacy Global API Key also works if you paste it in the token field and fill in the email; beside an
ordinary token the email is ignored. **Test** checks the token, then lists the zones it can see: "Token
works: 2 zones", or "Token works, but this account has no domains yet" for a fresh account. Records the
wizards create at Cloudflare are always **DNS only** (grey cloud), and so is a record you add on the DNS
page unless you tick **Proxy through Cloudflare**: proxying hides your address but breaks Let's Encrypt's
HTTP check in the proxy and any port that is not web. Editing a proxied record keeps it proxied unless you
untick it, and a wizard that finds its record proxied stops before asking Let's Encrypt and says why.
Adding, editing or deleting a record on the DNS page needs the admin role, at either provider, and leaves
an audit row.
