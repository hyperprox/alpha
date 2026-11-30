# Routes shared by the :443 server and the :80 server's non-redirected requests (see hyperprox.conf).
#
# Every upstream is told the host the browser asked for, port included, as X-Forwarded-Host. nginx sets it
# itself (replacing anything the client sent); the API compares a request's Origin with it to refuse
# cross-site requests, so it must always come from here.
# The .inc suffix keeps nginx.conf's `include conf.d/*.conf` from loading this a second time on its own.

location = /nginx-health {
    access_log off;
    default_type text/plain;
    return 200 "ok\n";
}

# The first-run wizard: its page at /setup, its API under /api/setup/. The longer prefix wins over /api,
# so these never reach HyperProx's own API. Once setup completes the wizard exits: an old setup link then lands
# on the sign-in page with a short note, instead of a bare 502.
location /setup {
    proxy_pass         http://setup;
    error_page 502 503 504 = @setup_done;
    proxy_http_version 1.1;
    proxy_set_header   Connection        "";
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $hpx_proto;
    proxy_set_header   X-Forwarded-Host  $http_host;
}

location @setup_done {
    return 302 /login?from=setup;
}

location /api/setup/ {
    proxy_pass         http://setup;
    proxy_http_version 1.1;
    proxy_set_header   Connection        "";
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $hpx_proto;
    proxy_set_header   X-Forwarded-Host  $http_host;
    proxy_read_timeout 60s;   # the service scan allows itself 20 s
}

location /api {
    proxy_pass         http://api;
    proxy_http_version 1.1;
    proxy_set_header   Connection        "";
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $hpx_proto;
    proxy_set_header   X-Forwarded-Host  $http_host;
    # nginx's own id for this request (replacing anything the client sent): the API uses it as the request's
    # reference number, so a reference a person reads out matches both logs. Trusted only from loopback.
    proxy_set_header   X-Request-Id      $request_id;
    proxy_read_timeout 180s;  # vault sign-in plus first migration can take ~30 s
    # The API stopped or restarting: a JSON answer the page can read and explain, never nginx's HTML error page.
    proxy_intercept_errors off;
    error_page 502 503 = @api_down;
    # A 504 here is the API taking longer than proxy_read_timeout to answer, not the API being down.
    error_page 504 = @api_slow;
}

location @api_down {
    default_type application/json;
    add_header Cache-Control "no-store" always;
    add_header Retry-After "5" always;
    return 503 '{"ok":false,"success":false,"code":"api_down","error":"HyperProx\'s server is restarting or stopped. This page will reconnect by itself."}';
}

location @api_slow {
    default_type application/json;
    add_header Cache-Control "no-store" always;
    return 504 '{"ok":false,"success":false,"code":"api_timeout","error":"HyperProx took too long to answer. Try again."}';
}

# Live updates (/ws) and the terminal (/ws/terminal/...).
location /ws {
    proxy_pass          http://api;
    proxy_http_version  1.1;
    proxy_set_header    Upgrade           $http_upgrade;
    proxy_set_header    Connection        $connection_upgrade;
    proxy_set_header    Host              $host;
    proxy_set_header    X-Real-IP         $remote_addr;
    proxy_set_header    X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header    X-Forwarded-Proto $hpx_proto;
    proxy_set_header    X-Forwarded-Host  $http_host;
    proxy_set_header    X-Request-Id      $request_id;
    proxy_read_timeout  3600s;
    proxy_send_timeout  3600s;
}

# Grafana is for signed-in people only. Its anonymous viewer is on 127.0.0.1:3003, and this is the only way
# to it: every request (assets, queries, the live WebSocket) first asks the API whether it carries a valid
# HyperProx session while HyperProx is unlocked. 401 (no session, or locked) sends the browser to sign in;
# 403 (an API token) stays 403; any other answer, the API being down included, is a 500. It fails closed.
location = /_hpx/session {
    internal;
    proxy_pass              http://api/api/auth/check;
    proxy_method            GET;          # Grafana POSTs its queries; the check is always a GET
    proxy_http_version      1.1;
    proxy_pass_request_body off;
    # A stuck API must not hold every Grafana asset for a minute: answer within seconds (a 500, closed).
    proxy_connect_timeout   2s;
    proxy_read_timeout      5s;
    proxy_set_header        Content-Length    "";
    proxy_set_header        Connection        "";
    proxy_set_header        Upgrade           "";   # a WebSocket request's check is a plain request
    proxy_set_header        Host              $host;
    proxy_set_header        X-Real-IP         $remote_addr;
    proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header        X-Forwarded-Proto $hpx_proto;
    proxy_set_header        X-Forwarded-Host  $http_host;
    proxy_set_header        X-Request-Id      $request_id;
    proxy_set_header        X-Original-URI    $request_uri;
}

location @hpx_sign_in {
    return 302 /login?next=%2Fmonitoring;
}

# Grafana serves from the /grafana/ sub-path itself (GF_SERVER_SERVE_FROM_SUB_PATH), so the path is passed
# through whole rather than stripped.
#
# Grafana gets no Cookie and no Authorization header at all: its login form, basic auth and plugin admin
# are off (docker-compose.yml), so it needs neither, and HyperProx's session never reaches it.
#
# The check runs once per request, so a Grafana Live WebSocket opened before a sign-out or a lock carries
# on until it closes or sits idle for proxy_read_timeout (docs/security.md).
location /grafana/ {
    auth_request       /_hpx/session;
    error_page 401   = @hpx_sign_in;

    proxy_pass         http://grafana;
    proxy_http_version 1.1;
    proxy_set_header   Connection        $connection_upgrade;
    proxy_set_header   Upgrade           $http_upgrade;
    proxy_set_header   Host              $host;
    proxy_set_header   Cookie            "";
    proxy_set_header   Authorization     "";
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $hpx_proto;
    proxy_set_header   X-Forwarded-Host  $http_host;
    proxy_read_timeout 300s;
}

# Grafana's raw datasource proxy and its datasource list (which shows Prometheus's address) are not needed
# by dashboards, which query through /api/ds/query. Refused to everyone, signed in or not.
location /grafana/api/datasources/proxy/ {
    return 403;
}
location = /grafana/api/datasources {
    return 403;
}

# The app's pages may be framed only by the app itself (no clickjacking from another site), are never sniffed as
# another type, and send no full address to other sites. Grafana's own location above keeps its headers, so the
# Monitoring page can still embed it (same origin).
location / {
    add_header         Content-Security-Policy "frame-ancestors 'self'" always;
    add_header         X-Frame-Options         SAMEORIGIN always;
    add_header         X-Content-Type-Options  nosniff always;
    add_header         Referrer-Policy         strict-origin-when-cross-origin always;
    # The web app is restarting (a deploy swaps releases in about a second): a small page that retries by itself,
    # never nginx's bare 502.
    error_page         502 503 504 = @hpx_updating;
    proxy_pass         http://frontend;
    proxy_http_version 1.1;
    proxy_set_header   Upgrade           $http_upgrade;
    proxy_set_header   Connection        $connection_upgrade;
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $hpx_proto;
    proxy_set_header   X-Forwarded-Host  $http_host;
}

# Shown only while the web app is not answering. Plain HTML with no scripts or files of its own (nothing else may be
# up), refreshing every 3 seconds; the 503 and Retry-After tell crawlers and monitors it is temporary.
location @hpx_updating {
    default_type text/html;
    add_header Cache-Control "no-store" always;
    add_header Retry-After "3" always;
    return 503 '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="3"><title>HyperProx is updating</title><style>html,body{height:100%;margin:0;background:#0a111c;color:#e6edf5;font-family:system-ui,sans-serif}body{display:flex;align-items:center;justify-content:center;text-align:center}h1{font-size:1.4rem;margin:0 0 .5rem;color:#2fd6e8}p{margin:0;color:#9fb0c3}</style></head><body><main><h1>HyperProx is updating</h1><p>Back in a moment. This page reloads by itself.</p></main></body></html>';
}
