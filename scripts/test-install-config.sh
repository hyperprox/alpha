#!/usr/bin/env bash
# shellcheck disable=SC2034  # the variables are read inside check strings, which eval runs
# bin/hyperprox-config is what install.sh and deploy.sh run to bring an install's own configuration up to
# date. These run it against throwaway install directories and check what it leaves behind, and that a
# second run changes nothing. Then they check that install.sh and deploy.sh call it where it has to run,
# and that docker-compose.yml binds Prometheus and Grafana to loopback and has no npm service.
#
#   bash scripts/test-install-config.sh        (as root, for the chown checks; needs docker for the last part)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cfg="${here}/bin/hyperprox-config"
tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
fail=0
ok()   { echo "ok    $1"; }
bad()  { echo "FAIL  $1${2:+ ($2)}"; fail=1; }
check() { if eval "$2"; then ok "$1"; else bad "$1" "$2"; fi; }   # check <name> <bash condition>

mkinstall() {  # mkinstall <.env contents> -> prints the new install dir
  local d; d="$(mktemp -d "${tmp}/install.XXXX")"
  mkdir -p "${d}/config/prometheus/secrets" "${d}/apps/frontend"
  printf '%s\n' "$1" > "${d}/.env"; chmod 644 "${d}/.env"
  echo "$d"
}
# This machine's addresses are the test's own (HOST_IP below), unless a test sets HPX_LOCAL_ADDRS.
run() { HYPERPROX_DIR="$1" HPX_API_STATUS_URL="${HPX_API_STATUS_URL:-file:///nonexistent}" HPX_LOCAL_ADDRS="${HPX_LOCAL_ADDRS-192.0.2.10}" bash "$cfg" 2>&1; }
envval() { grep -m1 "^$2=" "$1/.env" | cut -d= -f2-; }
digest() { find "$1" -type f -print0 | sort -z | xargs -0 sha256sum; find "$1" -printf '%p %m %U\n' | sort; }

# ── Prometheus data: an existing root-owned directory (what install.sh used to leave) is put right ──
d0="$(mkinstall 'HOST_IP=192.0.2.10')"
mkdir -p "$d0/data/prometheus/wal"; touch "$d0/data/prometheus/queries.active"
out0="$(run "$d0")"
check "a root-owned data/prometheus is given to 65534, contents too" '[[ "$(stat -c %u "$d0/data/prometheus")" == 65534 && "$(stat -c %u "$d0/data/prometheus/wal")" == 65534 && "$(stat -c %u "$d0/data/prometheus/queries.active")" == 65534 ]]'
check "  and that is logged"                                     '[[ "$out0" == *"data/prometheus: given to the Prometheus user"* ]]'
check "  a second run says nothing about it"                     '[[ "$(run "$d0")" != *"data/prometheus"* ]]'

# ── The address follows the machine's ───────────────────────────────────────────
da="$(mkinstall 'HOST_IP=192.0.2.10
NEXT_PUBLIC_API_URL=https://192.0.2.10/api
NEXT_PUBLIC_WS_URL=wss://192.0.2.10/ws
GRAFANA_ROOT_URL=https://192.0.2.10/grafana/
HYPERPROX_PUBLIC_URL=https://hp.example.com')"
outa="$(HPX_LOCAL_ADDRS="192.0.2.77" HPX_CURRENT_ADDR=192.0.2.77 run "$da")"
check "an address that changed is followed: HOST_IP"           '[[ "$(envval "$da" HOST_IP)" == 192.0.2.77 ]]'
check "  and the URLs that named it"                           '[[ "$(envval "$da" NEXT_PUBLIC_API_URL)" == https://192.0.2.77/api && "$(envval "$da" NEXT_PUBLIC_WS_URL)" == wss://192.0.2.77/ws && "$(envval "$da" GRAFANA_ROOT_URL)" == https://192.0.2.77/grafana/ ]]'
check "  HYPERPROX_PUBLIC_URL is left alone"                    '[[ "$(envval "$da" HYPERPROX_PUBLIC_URL)" == https://hp.example.com ]]'
check "  and the change is logged"                             '[[ "$outa" == *"HOST_IP: 192.0.2.10 -> 192.0.2.77"* ]]'
check "  an address that did not change is not touched"        '[[ "$(HPX_LOCAL_ADDRS="192.0.2.77" HPX_CURRENT_ADDR=192.0.2.77 run "$da")" != *"HOST_IP:"* ]]'

# ── METRICS_TOKEN ─────────────────────────────────────────────────────────────
d="$(mkinstall 'HOST_IP=192.0.2.10
COMPOSE_PROFILES=monitoring')"
out="$(run "$d")"
tok="$(envval "$d" METRICS_TOKEN)"
check "a missing METRICS_TOKEN is generated into .env"            '[[ "$tok" =~ ^[0-9a-f]{64}$ ]]'
check "Prometheus gets the same token in secrets/metrics_token"   '[[ "$(cat "$d/config/prometheus/secrets/metrics_token")" == "$tok" ]]'
check "metrics_token is mode 0600"                                '[[ "$(stat -c %a "$d/config/prometheus/secrets/metrics_token")" == 600 ]]'
check "metrics_token is owned by the Prometheus user (65534)"     '[[ "$(stat -c %u "$d/config/prometheus/secrets/metrics_token")" == 65534 ]]'
check ".env is left mode 0600"                                    '[[ "$(stat -c %a "$d/.env")" == 600 ]]'
check "the generation is logged, the token is not"                '[[ "$out" == *"METRICS_TOKEN: generated"* && "$out" != *"$tok"* ]]'

check "data/prometheus is made for the Prometheus user (65534)"   '[[ "$(stat -c %u:%g "$d/data/prometheus")" == 65534:65534 ]]'
check "and the creation is logged"                               '[[ "$out" == *"data/prometheus: created"* ]]'
before="$(digest "$d")"
out2="$(run "$d")"
check "a second run changes nothing (no rotation)"                '[[ "$(digest "$d")" == "$before" ]]'
check "a second run prints nothing"                               '[[ -z "$out2" ]]'

d="$(mkinstall 'METRICS_TOKEN=keep-this-one')"
run "$d" >/dev/null
check "an existing METRICS_TOKEN is kept"                          '[[ "$(envval "$d" METRICS_TOKEN)" == keep-this-one ]]'
check "and written for Prometheus"                                 '[[ "$(cat "$d/config/prometheus/secrets/metrics_token")" == keep-this-one ]]'

d="$(mkinstall 'NODE_ENV=production')"
printf 'from-the-old-readme\n' > "$d/config/prometheus/secrets/metrics_token"
out="$(run "$d")"
check "a token only Prometheus has is adopted into .env, not replaced" '[[ "$(envval "$d" METRICS_TOKEN)" == from-the-old-readme ]]'
check "and its file is left holding the same token"                    '[[ "$(cat "$d/config/prometheus/secrets/metrics_token")" == from-the-old-readme ]]'

d="$(mkinstall 'METRICS_TOKEN=the-api-uses-this')"
printf 'stale' > "$d/config/prometheus/secrets/metrics_token"
out="$(run "$d")"
check "a secret file that disagrees with .env is rewritten from .env" '[[ "$(cat "$d/config/prometheus/secrets/metrics_token")" == the-api-uses-this ]]'
check "and that is logged"                                             '[[ "$out" == *"rewritten to match"* ]]'

d="$(mkinstall 'METRICS_TOKEN=')"
run "$d" >/dev/null
check "an empty METRICS_TOKEN= line is filled in place, not duplicated" '[[ "$(grep -c "^METRICS_TOKEN=" "$d/.env")" == 1 && -n "$(envval "$d" METRICS_TOKEN)" ]]'

# ── pve-exporter config ───────────────────────────────────────────────────────
d="$(mkinstall 'METRICS_TOKEN=x')"
run "$d" >/dev/null
f="$d/config/pve-exporter/pve.yml"
check "pve.yml is created when missing"                            '[[ -f "$f" ]] && grep -q "token_value" "$f"'
check "pve.yml is mode 0600"                                       '[[ "$(stat -c %a "$f")" == 600 ]]'
check "pve.yml is owned by the exporter user (101)"                '[[ "$(stat -c %u "$f")" == 101 ]]'

d="$(mkinstall 'METRICS_TOKEN=x')"
mkdir -p "$d/config/pve-exporter/pve.yml"
out="$(run "$d")"
check "a pve.yml directory (Docker artefact) is replaced by the file" '[[ -f "$d/config/pve-exporter/pve.yml" && "$out" == *"removed a directory"* ]]'

d="$(mkinstall 'METRICS_TOKEN=x')"
mkdir -p "$d/config/pve-exporter"
printf 'default:\n  user: someone@pve\n  token_name: mine\n  token_value: "s3cret"\n' > "$d/config/pve-exporter/pve.yml"
chmod 644 "$d/config/pve-exporter/pve.yml"
run "$d" >/dev/null
check "an existing pve.yml keeps its token"                         'grep -q "s3cret" "$d/config/pve-exporter/pve.yml"'
check "and is tightened to 0600"                                    '[[ "$(stat -c %a "$d/config/pve-exporter/pve.yml")" == 600 ]]'

# ── npm profile ───────────────────────────────────────────────────────────────
for case in 'monitoring,npm|monitoring' 'npm,monitoring|monitoring' 'npm|' 'monitoring, npm ,ai|monitoring,ai' '"monitoring,npm"|monitoring'; do
  in="${case%%|*}"; want="${case#*|}"
  d="$(mkinstall "METRICS_TOKEN=x
COMPOSE_PROFILES=${in}")"
  out="$(run "$d")"
  check "COMPOSE_PROFILES=${in} becomes '${want}', with a log line" '[[ "$(envval "$d" COMPOSE_PROFILES)" == "$want" && "$out" == *"dropped '"'"'npm'"'"'"* ]]'
done
for in in 'monitoring' 'monitoring,ai' '' 'npmx'; do
  d="$(mkinstall "METRICS_TOKEN=x
COMPOSE_PROFILES=${in}")"
  out="$(run "$d")"
  check "COMPOSE_PROFILES=${in:-(empty)} is left alone"  '[[ "$(envval "$d" COMPOSE_PROFILES)" == "$in" && "$out" != *npm* ]]'
done
d="$(mkinstall 'METRICS_TOKEN=x')"
run "$d" >/dev/null
check "no COMPOSE_PROFILES line stays no line"            '! grep -q "^COMPOSE_PROFILES=" "$d/.env"'

# ── Grafana behind nginx ──────────────────────────────────────────────────────
d="$(mkinstall 'METRICS_TOKEN=x
HOST_IP=192.0.2.10
NEXT_PUBLIC_GRAFANA_URL=http://192.0.2.10:3003')"
printf 'NEXT_PUBLIC_API_URL=https://192.0.2.10/api\nNEXT_PUBLIC_GRAFANA_URL=http://192.0.2.10:3003\n' > "$d/apps/frontend/.env.production"
out="$(run "$d")"
check "an embed from :3003 moves to /grafana"              '[[ "$(envval "$d" NEXT_PUBLIC_GRAFANA_URL)" == /grafana ]]'
check "the frontend build copy moves with it"              'grep -qx "NEXT_PUBLIC_GRAFANA_URL=/grafana" "$d/apps/frontend/.env.production" && grep -q "^NEXT_PUBLIC_API_URL=" "$d/apps/frontend/.env.production"'
check "Grafana is told to serve from the sub-path"         '[[ "$(envval "$d" GRAFANA_SERVE_FROM_SUB_PATH)" == true ]]'
check "GRAFANA_ROOT_URL is derived from HOST_IP"           '[[ "$(envval "$d" GRAFANA_ROOT_URL)" == https://192.0.2.10/grafana/ ]]'
before="$(digest "$d")"
check "and a second run changes nothing"                   '[[ -z "$(run "$d")" && "$(digest "$d")" == "$before" ]]'

d="$(mkinstall 'METRICS_TOKEN=x
HYPERPROX_PUBLIC_URL=https://hyperprox.example.com/
NEXT_PUBLIC_GRAFANA_URL=http://hyperprox.example.com:3003/d/hyperprox-cluster')"
run "$d" >/dev/null
check "a :3003 URL on this machine with a path still moves" '[[ "$(envval "$d" NEXT_PUBLIC_GRAFANA_URL)" == /grafana ]]'
check "GRAFANA_ROOT_URL prefers HYPERPROX_PUBLIC_URL"      '[[ "$(envval "$d" GRAFANA_ROOT_URL)" == https://hyperprox.example.com/grafana/ ]]'

d="$(mkinstall 'METRICS_TOKEN=x
NEXT_PUBLIC_GRAFANA_URL=http://192.0.2.77:3003/grafana')"
HPX_LOCAL_ADDRS="192.0.2.77 192.0.2.78" run "$d" >/dev/null
check "a :3003 URL on one of this machine's addresses moves" '[[ "$(envval "$d" NEXT_PUBLIC_GRAFANA_URL)" == /grafana ]]'

d="$(mkinstall 'METRICS_TOKEN=x
HOST_IP=192.0.2.10
NEXT_PUBLIC_GRAFANA_URL=http://192.0.2.99:3003')"
HPX_LOCAL_ADDRS="" run "$d" >/dev/null
check "a Grafana on :3003 of another machine is left alone" '[[ "$(envval "$d" NEXT_PUBLIC_GRAFANA_URL)" == http://192.0.2.99:3003 ]] && ! grep -q "^GRAFANA_ROOT_URL=" "$d/.env"'

d="$(mkinstall 'METRICS_TOKEN=x
NEXT_PUBLIC_GRAFANA_URL=/grafana
GRAFANA_ROOT_URL=https://192.0.2.10/grafana/
GRAFANA_SERVE_FROM_SUB_PATH=true')"
before="$(grep GRAFANA "$d/.env")"
out="$(run "$d")"
check "a fresh install's Grafana settings are left as they are" '[[ "$out" != *GRAFANA* && "$(grep GRAFANA "$d/.env")" == "$before" ]]'

d="$(mkinstall 'METRICS_TOKEN=x
NEXT_PUBLIC_GRAFANA_URL=https://grafana.example.com')"
run "$d" >/dev/null
check "a Grafana of your own elsewhere is not touched"     '[[ "$(envval "$d" NEXT_PUBLIC_GRAFANA_URL)" == https://grafana.example.com ]] && ! grep -q "^GRAFANA_ROOT_URL=" "$d/.env"'

# ── Where install.sh and deploy.sh run it ─────────────────────────────────────
line() { grep -n -m1 -E "$2" "$1" | cut -d: -f1; }
dc="$(line "${here}/deploy.sh" 'bin/hyperprox-config')"
check "deploy.sh runs bin/hyperprox-config"                '[[ -n "$dc" ]]'
check "  before it builds the frontend (NEXT_PUBLIC_* is baked in)" '[[ "$dc" -lt "$(line "${here}/deploy.sh" "next build")" ]]'
check "  before it switches to the new release (the restart that reads METRICS_TOKEN)"    '[[ "$dc" -lt "$(line "${here}/deploy.sh" "bin/hyperprox-release activate")" ]]'
check "deploy.sh restarts nothing itself; bin/hyperprox-release restarts the API from one place"  '[[ "$(grep -c "systemctl restart hyperprox-api" "${here}/deploy.sh")" == 0 && "$(grep -c "restart hyperprox-api" "${here}/bin/hyperprox-release")" == 1 ]]'
check "deploy.sh recreates Prometheus and Grafana onto their new bindings" 'grep -qE "docker compose up -d --no-deps prometheus grafana" "${here}/deploy.sh"'
ic="$(grep -n 'apply_install_config$' "${here}/install.sh" | tail -1 | cut -d: -f1)"
check "install.sh runs it (main calls apply_install_config)" '[[ -n "$ic" ]] && grep -q "bin/hyperprox-config" "${here}/install.sh"'
check "  before it builds"                                 '[[ "$ic" -lt "$(grep -n "^  build_app$" "${here}/install.sh" | cut -d: -f1)" ]]'
check "install.sh no longer maps INSTALL_NPM to a profile" '! grep -q "INSTALL_NPM=true" "${here}/install.sh"'

# ── bin/hyperprox-bind: the API and frontend on loopback ──────────────────────
sd="${tmp}/systemd"; mkdir -p "$sd/hyperprox-api.service.d"
echo 'Environment=VAULT_KEYHOLDER_SOCKET=/run/x.sock' > "$sd/hyperprox-api.service.d/keyholder.conf"
calls="${tmp}/systemctl.calls"; stub="${tmp}/systemctl"; printf '#!/bin/sh\necho "$*" >> "%s"\n' "$calls" > "$stub"; chmod +x "$stub"
bind() { SYSTEMD_DIR="$sd" SYSTEMCTL="$stub" bash "${here}/bin/hyperprox-bind" 2>&1; }
out="$(bind)"
check "bind: the API gets API_BIND=127.0.0.1 in a drop-in"         'grep -qx "Environment=API_BIND=127.0.0.1" "$sd/hyperprox-api.service.d/bind.conf" && grep -qx "\[Service\]" "$sd/hyperprox-api.service.d/bind.conf"'
check "bind: the frontend gets HOSTNAME=127.0.0.1 in a drop-in"    'grep -qx "Environment=HOSTNAME=127.0.0.1" "$sd/hyperprox-frontend.service.d/bind.conf"'
check "bind: other drop-ins are left alone"                        'grep -q VAULT_KEYHOLDER_SOCKET "$sd/hyperprox-api.service.d/keyholder.conf"'
check "bind: systemd is reloaded once, nothing is restarted"       '[[ "$(cat "$calls")" == daemon-reload ]]'
check "bind: each change is logged"                                '[[ "$(grep -c "drop-in" <<<"$out")" == 2 ]]'
before="$(digest "$sd")"
out="$(bind)"
check "bind: a second run changes nothing, says nothing, reloads nothing" '[[ -z "$out" && "$(digest "$sd")" == "$before" && "$(wc -l < "$calls")" == 1 ]]'
printf '[Service]\nEnvironment=HOSTNAME=0.0.0.0\n' > "$sd/hyperprox-frontend.service.d/bind.conf"
out="$(bind)"
check "bind: a drop-in edited by hand is put back, and systemd reloaded" 'grep -qx "Environment=HOSTNAME=127.0.0.1" "$sd/hyperprox-frontend.service.d/bind.conf" && [[ "$(wc -l < "$calls")" == 2 && "$out" == *hyperprox-frontend* ]]'
rc="$(line "${here}/deploy.sh" "bin/hyperprox-bind")"
check "deploy.sh writes the drop-ins before it switches releases (the one restart)"     '[[ -n "$rc" && "$rc" -lt "$(line "${here}/deploy.sh" "bin/hyperprox-release activate")" ]]'
check "install.sh writes them with the units"                    'sed -n "/^write_systemd_services()/,/^}/p" "${here}/install.sh" | grep -q "bin/hyperprox-bind"'
gc="$(line "${here}/deploy.sh" "bin/hyperprox-gate-check")"
check "deploy.sh checks the gate after the nginx reload"         '[[ -n "$gc" && "$gc" -gt "$(line "${here}/deploy.sh" "nginx -s reload")" ]]'
check "  and before it recreates Grafana"                        '[[ "$gc" -lt "$(line "${here}/deploy.sh" "docker compose up -d --no-deps prometheus grafana")" ]]'
check "  and a failed check ends the deploy before 'Deploy complete'" 'sed -n "${gc},\$p" "${here}/deploy.sh" | head -4 | grep -q "exit 1"'

# ── docker-compose.yml ────────────────────────────────────────────────────────
# ── Fewer keys on disk ────────────────────────────────────────────────────────
d="$(mkinstall 'SETUP_COMPLETE=true
SETUP_SECRET=abc
GRAFANA_ADMIN_PASSWORD=
GRAFANA_SECRET_KEY=keep-me
POSTGRES_PASSWORD=keep-me-too
METRICS_TOKEN=t
NEXT_PUBLIC_GPU_NODES=a,b')"
# SETUP_COMPLETE alone is not enough: the vault must have an owner.
printf '{"ok":true,"locked":true,"bootstrapped":true}' > "${tmp}/owner.json"
out="$(HPX_API_STATUS_URL="file://${tmp}/owner.json" run "$d")"
check "setup done: SETUP_SECRET is removed"                         '! grep -q "^SETUP_SECRET" "$d/.env"'
check "a blanked GRAFANA_ADMIN_PASSWORD line is removed"            '! grep -q "^GRAFANA_ADMIN_PASSWORD" "$d/.env"'
check "NEXT_PUBLIC_GPU_NODES is removed (GPUs are detected)"        '! grep -q "^NEXT_PUBLIC_GPU_NODES" "$d/.env"'
check "the start-up keys stay"                                      'grep -q "^GRAFANA_SECRET_KEY=keep-me$" "$d/.env" && grep -q "^POSTGRES_PASSWORD=keep-me-too$" "$d/.env"'
check "each removal is logged, no value is"                         '[[ "$out" == *"SETUP_SECRET: removed"* && "$out" != *abc* ]]'
before="$(digest "$d")"
check "and a second run does not add SETUP_SECRET back"             '[[ -z "$(run "$d")" && "$(digest "$d")" == "$before" ]]'
d="$(mkinstall 'SETUP_SECRET=abc
API_PORT=3002')"
printf '{"ok":true,"locked":true,"bootstrapped":true}' > "${tmp}/owner.json"
HPX_API_STATUS_URL="file://${tmp}/owner.json" run "$d" >/dev/null
check "no SETUP_COMPLETE line, but the vault has an owner: SETUP_SECRET is removed" '! grep -q "^SETUP_SECRET" "$d/.env"'
d="$(mkinstall 'SETUP_SECRET=abc')"
printf '{"ok":true,"bootstrapped":false}' > "${tmp}/none.json"
HPX_API_STATUS_URL="file://${tmp}/none.json" run "$d" >/dev/null
check "no owner yet and no SETUP_COMPLETE: SETUP_SECRET stays"       'grep -q "^SETUP_SECRET=abc$" "$d/.env"'
d="$(mkinstall 'SETUP_COMPLETE=false
SETUP_SECRET=abc
GRAFANA_ADMIN_PASSWORD=still-needed-for-first-start')"
run "$d" >/dev/null
check "setup not done: SETUP_SECRET stays"                          'grep -q "^SETUP_SECRET=abc$" "$d/.env"'
check "a Grafana password not yet moved to the vault stays"         'grep -q "^GRAFANA_ADMIN_PASSWORD=still-needed-for-first-start$" "$d/.env"'
check "install.sh makes a setup key on a re-run only while setup is unfinished" 'grep -q "Made a new setup key (setup has not finished yet)" "${here}/install.sh"'
check "install.sh no longer writes NEXT_PUBLIC_GPU_NODES"           '! grep -q "NEXT_PUBLIC_GPU_NODES" "${here}/install.sh"'
check "install.sh does not print the Grafana password"              '! grep -q "Grafana admin password:" "${here}/install.sh"'

# ── The cluster dashboard ─────────────────────────────────────────────────────
d="$(mkinstall 'HOST_IP=192.0.2.10')"
mkdir -p "$d/config/grafana/dashboards" "$d/packages/hardware"
cp "${here}/config/grafana/dashboards/hyperprox-cluster.json" "$d/config/grafana/dashboards/"
cp "${here}/packages/hardware/dashboard.js" "$d/packages/hardware/"
echo '["amd"]' > "$d/config/grafana/gpu-vendors.json"
out="$(run "$d")"
check "the cluster dashboard is drawn for the saved GPU vendors" 'grep -q "\"AMD GPUs\"" "$d/config/grafana/provisioning/dashboards/hyperprox-cluster.json" && ! grep -q "\"Intel GPUs\"" "$d/config/grafana/provisioning/dashboards/hyperprox-cluster.json"'
check "  and that is logged once"                                 '[[ "$out" == *"cluster dashboard: drawn for amd GPUs"* && -z "$(run "$d")" ]]'

# ── Setup started again: the hand-over record ────────────────────────────────
reset="${here}/bin/hyperprox-setup-reset"
mkreset() { local d; d="$(mkinstall "$1")"; mkdir -p "$d/data/setup"; echo x > "$d/data/setup/handed-over"; echo "$d"; }
d="$(mkreset 'SETUP_COMPLETE=false')"; printf '{"reachable":true,"bootstrapped":false}' > "${tmp}/noowner.json"
out="$(HYPERPROX_DIR="$d" HPX_API_STATUS_URL="file://${tmp}/noowner.json" bash "$reset")"
check "setup restarted with no owner: the hand-over record is cleared"   '[[ ! -e "$d/data/setup/handed-over" && "$out" == *"cleared"* ]]'
d="$(mkreset 'SETUP_COMPLETE=false')"; printf '{"reachable":true,"bootstrapped":true}' > "${tmp}/owner2.json"
HYPERPROX_DIR="$d" HPX_API_STATUS_URL="file://${tmp}/owner2.json" bash "$reset" >/dev/null
check "an owner exists: the record stays"                                 '[[ -e "$d/data/setup/handed-over" ]]'
d="$(mkreset 'SETUP_COMPLETE=true')"
HYPERPROX_DIR="$d" HPX_API_STATUS_URL="file://${tmp}/noowner.json" bash "$reset" >/dev/null
check "setup finished: the record stays"                                   '[[ -e "$d/data/setup/handed-over" ]]'
d="$(mkreset 'SETUP_COMPLETE=false')"
HYPERPROX_DIR="$d" HPX_API_STATUS_URL="file:///nonexistent" bash "$reset" >/dev/null 2>&1
check "the API not answering: the record stays (unknown is not 'no owner')" '[[ -e "$d/data/setup/handed-over" ]]'
d="$(mkreset 'SETUP_COMPLETE=false')"; printf '{"reachable":false,"bootstrapped":false}' > "${tmp}/novault.json"
HYPERPROX_DIR="$d" HPX_API_STATUS_URL="file://${tmp}/novault.json" bash "$reset" >/dev/null 2>&1
check "the vault not answering: the record stays, even though it says no owner" '[[ -e "$d/data/setup/handed-over" ]]'
check "install.sh runs it right before it restarts the setup wizard" \
  '[[ "$(grep -n "hyperprox-setup-reset" "${here}/install.sh" | head -1 | cut -d: -f1)" -lt "$(grep -n "systemctl restart hyperprox-setup" "${here}/install.sh" | head -1 | cut -d: -f1)" ]]'

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  cp "${here}/docker-compose.yml" "${tmp}/docker-compose.yml"
  printf 'POSTGRES_USER=u\nPOSTGRES_PASSWORD=p\nPOSTGRES_DB=d\nGRAFANA_ADMIN_PASSWORD=x\nGRAFANA_SECRET_KEY=y\nCOMPOSE_PROFILES=monitoring\n' > "${tmp}/.env"
  json="$(cd "${tmp}" && docker compose --profile monitoring --profile ai config --format json 2>/dev/null)"
  check "compose: Prometheus listens on 127.0.0.1:9090 only" 'jq -e ".services.prometheus.command | index(\"--web.listen-address=127.0.0.1:9090\")" <<<"$json" >/dev/null'
  check "compose: Prometheus's healthcheck uses 127.0.0.1"   'jq -e ".services.prometheus.healthcheck.test | join(\" \") | test(\"127.0.0.1:9090\")" <<<"$json" >/dev/null'
  check "compose: Grafana on the host network, bound to 127.0.0.1:3003" \
    'jq -e ".services.grafana.network_mode == \"host\" and .services.grafana.environment.GF_SERVER_HTTP_ADDR == \"127.0.0.1\" and .services.grafana.environment.GF_SERVER_HTTP_PORT == \"3003\"" <<<"$json" >/dev/null'
  check "compose: Grafana publishes no ports"               'jq -e ".services.grafana.ports == null" <<<"$json" >/dev/null'
  check "compose: Grafana's login form, basic auth and plugin admin are off; version hidden" \
    'jq -e ".services.grafana.environment | .GF_AUTH_DISABLE_LOGIN_FORM == \"true\" and .GF_AUTH_BASIC_ENABLED == \"false\" and .GF_PLUGINS_PLUGIN_ADMIN_ENABLED == \"false\" and .GF_AUTH_ANONYMOUS_HIDE_VERSION == \"true\"" <<<"$json" >/dev/null'
  check "compose: Grafana and Prometheus are pinned by digest"  \
    'jq -e "[.services.grafana.image, .services.prometheus.image, .services.vault.image] | all(test(\":[0-9v][^@]*@sha256:[0-9a-f]{64}$\"))" <<<"$json" >/dev/null'
  check "compose: Grafana's admin password may be absent (it moves to the vault)" \
    'grep -q "GF_SECURITY_ADMIN_PASSWORD=\${GRAFANA_ADMIN_PASSWORD:-}" "${here}/docker-compose.yml"'
  check "compose: no Nginx Proxy Manager service"           'jq -e "[.services[] | .image] | map(test(\"nginx-proxy-manager\")) | any | not" <<<"$json" >/dev/null'
  check "compose: no service publishes on a non-loopback address" \
    'jq -e "[.services[] | (.ports // [])[] | .host_ip] | all(. == \"127.0.0.1\")" <<<"$json" >/dev/null'
  check "Grafana's datasource is Prometheus on 127.0.0.1:9090" 'grep -q "url: http://127.0.0.1:9090" "${here}/config/grafana/provisioning/datasources/prometheus.yml"'
  check "Prometheus scrapes itself on 127.0.0.1 (localhost can be ::1)" '! grep -q "localhost:9090" "${here}/config/prometheus/prometheus.yml"'
else
  echo "skip  docker-compose.yml checks (no docker compose)"
fi

exit "${fail}"
