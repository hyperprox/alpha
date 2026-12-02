#!/usr/bin/env bash
# HyperProx — Production Deploy
# Usage: bash /opt/hyperprox/deploy.sh
#
# The in-app updater (apps/api/src/lib/self-update) runs this same script from the version it is installing, and
# reads its "→ ..." lines to show which step it is in; keep them (apps/api/test/self-update-deploy.test.ts).
#   HYPERPROX_DIR               the install (default /opt/hyperprox)
#   HYPERPROX_DEPLOY_LOCK       the lock file one deploy or update at a time holds (default /run/lock/hyperprox-deploy.lock)
#   HYPERPROX_DEPLOY_LOCK_HELD  set to 1 by the updater, which holds the lock already for the whole update
#   HYPERPROX_DEPLOY_BUILD_ONLY set to 1 to build a release and stop: nothing live changes (for testing a deploy)
#
# Zero-downtime: the build happens in a scratch folder (releases/.build-*) while the running version keeps serving.
# Only a finished build is switched in, by bin/hyperprox-release: one restart, a health gate, and an automatic
# rollback to the previous release if the new one does not answer. The newest 3 releases are kept in releases/.

set -euo pipefail
HYPERPROX_DIR="${HYPERPROX_DIR:-/opt/hyperprox}"; export HYPERPROX_DIR
cd "$HYPERPROX_DIR"

# One deploy at a time, and never one under a running in-app update (which holds this lock throughout).
if [ "${HYPERPROX_DEPLOY_LOCK_HELD:-}" != 1 ]; then
  LOCK="${HYPERPROX_DEPLOY_LOCK:-/run/lock/hyperprox-deploy.lock}"
  mkdir -p "$(dirname "$LOCK")"
  exec 9>>"$LOCK"
  if ! flock -n 9; then
    echo "✗ Another deploy or a HyperProx update is running (lock: $LOCK). Wait for it to finish; its progress is on the Updates page." >&2
    exit 1
  fi
fi

# Never restart the API under work a restart would cut short. ONE question, asked of one place:
#   - the busy markers in /run/hyperprox-busy: the API keeps one current for every kind of job (lib/busy.ts: every
#     database-kept job, every install, copy, restore and certificate order, and each plug-in's long work), and the
#     Updates check, Nextcloud updates and database repairs write their own (lib/long-jobs.ts);
#   - plus, for when the API itself is not answering, the job tables read straight from the database.
# A new kind of job registers in the API (test/busy-registry.test.ts fails otherwise); nothing is listed here by hand
# except the database fallback, which is the same list the API uses.
# HYPERPROX_DEPLOY_WAIT_MIN=N waits up to N minutes for it all to finish instead of refusing at once.
# HYPERPROX_IGNORE_BUSY=1 overrides, for a job that can no longer be reached.
BUSY_DIR="${HYPERPROX_BUSY_DIR:-/run/hyperprox-busy}"
busy_report() {
  local f pid out=""
  if [ -d "$BUSY_DIR" ]; then
    for f in "$BUSY_DIR"/*.json; do
      [ -f "$f" ] || continue
      pid="$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$f")"
      if grep -q '"detached":true' "$f" || { [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }; then
        out="${out}  - $(sed -n 's/.*"label":"\([^"]*\)".*/\1/p' "$f")"$'\n'
      fi
    done
  fi
  if [ -f .env ] && [ -z "${HYPERPROX_DEPLOY_BUILD_ONLY:-}" ] && [ "${HYPERPROX_DEPLOY_LOCK_HELD:-}" != 1 ]; then
    local pu pd rows
    pu="$(grep -m1 '^POSTGRES_USER=' .env | cut -d= -f2-)"; pd="$(grep -m1 '^POSTGRES_DB=' .env | cut -d= -f2-)"
    if rows="$(docker exec -i hyperprox-postgres psql -qAt -U "${pu:-hyperprox}" -d "${pd:-hyperprox}" -c \
        "select 'update job '||status from \"UpdateJob\" where status not in ('done','failed','cancelled') union all select 'plug-in job '||state from \"PluginJob\" where state not in ('done','failed','cancelled') union all select 'file copy '||state from \"FileCopyJob\" where state not in ('done','failed','cancelled')" 2>&1)"; then
      [ -n "$rows" ] && out="${out}  - $(printf '%s' "$rows" | paste -sd, -) (database)"$'\n'
    fi
  fi
  printf '%s' "$out"
}
# Asked three times, not once: before anything is built, after the build, and immediately before the restart. A
# build takes minutes, and a job started meanwhile (an update, a plug-in install, an app update) would otherwise be
# cut off by the restart at the end (2026-12-02: a Plex update started during a build was paused by it).
# The flag that makes the API start nothing new (apps/api/src/lib/maintenance.ts). It is raised BEFORE the last look at
# what is running, so a job started after the look is refused and one started before it is seen: no window is left.
# It comes down when this script ends, however it ends (the switch and its health check succeeded, a failed build, a
# rollback, a signal), and a flag a hard kill leaves behind expires on its own after 45 minutes.
DEPLOY_FLAG="${HYPERPROX_DEPLOY_FLAG:-/run/hyperprox-deploying}"
raise_flag() { [ -n "${HYPERPROX_DEPLOY_BUILD_ONLY:-}" ] || [ "${HYPERPROX_DEPLOY_LOCK_HELD:-}" = 1 ] || printf '%s\n' "$$" > "$DEPLOY_FLAG" 2>/dev/null || true; }
lower_flag() { [ -f "$DEPLOY_FLAG" ] && [ "$(cat "$DEPLOY_FLAG" 2>/dev/null)" = "$$" ] && rm -f -- "$DEPLOY_FLAG"; return 0; }
trap lower_flag EXIT
# wait_until_idle [hold]: with `hold`, the flag is up while it looks, stays up when nothing is running, and is taken
# down while it waits (so a job that is running can still be finished or resumed).
wait_until_idle() {
  local hold="${1:-}" wait_until busy
  [ "${HYPERPROX_IGNORE_BUSY:-}" = 1 ] && { [ -n "$hold" ] && raise_flag; return 0; }
  wait_until=$(( $(date +%s) + ${HYPERPROX_DEPLOY_WAIT_MIN:-0} * 60 ))
  while :; do
    [ -n "$hold" ] && raise_flag
    busy="$(busy_report)"
    [ -z "$busy" ] && return 0
    [ -n "$hold" ] && lower_flag
    if [ "$(date +%s)" -ge "$wait_until" ]; then
      printf '✗ Not deploying: HyperProx is busy with work a restart would cut short:\n%s\nNothing live was restarted. Wait for it to finish (its page shows it), or run again with HYPERPROX_DEPLOY_WAIT_MIN=30 to wait. If it can no longer be reached, set HYPERPROX_IGNORE_BUSY=1.\n' "$busy" >&2
      exit 1
    fi
    printf '… waiting for work to finish:\n%s' "$busy"; sleep 15
  done
}
wait_until_idle

# Since the vault gate, the API cannot run without the bundled vault: an install that predates it would
# restart into a HyperProx that stays locked forever. Re-running the installer adds the vault and keeps
# all existing data and settings.
if ! grep -q '^VAULT_ADMIN_TOKEN_HASH=' .env 2>/dev/null || [ ! -s config/vault-tls/cert.pem ] \
   || ! grep -q 'wait-for-vault' /etc/systemd/system/hyperprox-api.service 2>/dev/null; then
  echo "✗ This install has no vault yet. Run: bash ${HYPERPROX_DIR}/install.sh  (safe to re-run; keeps your data)" >&2
  exit 1
fi

docker compose up -d --no-deps vault >/dev/null
chmod 600 .env

# Per-install settings this version expects (METRICS_TOKEN, pve.yml, Grafana behind /grafana/, no npm
# profile). Idempotent, restarts nothing, and runs before the build because NEXT_PUBLIC_* is baked in.
echo "→ Bringing this install's configuration up to date..."
bash bin/hyperprox-config

# The front door is https through hyperprox-nginx, which shares the host network and reads certs/. An
# install from before that has no certificate yet: make the same self-signed one the installer makes
# (kept from then on; replace certs/*.pem with your own any time). Then check the config with the real
# mounts here, before anything is built, so a bad config stops the deploy with the running nginx left
# alone. The swap itself happens after the API restart below, because the new config sends /grafana/
# through an API check that only the new API has. The swap is a second or two on :80/:443.
echo "→ Checking the nginx front door..."
mkdir -p certs data/nginx/trusted-proxies   # the second: proxies whose X-Forwarded-Proto is believed
if [ ! -s certs/cert.pem ] || [ ! -s certs/key.pem ]; then
  HOST_IP="$(ip route get 1.1.1.1 2>/dev/null | grep -oP 'src \K\S+' || hostname -I | awk '{print $1}')"
  SAN="DNS:$(hostname),DNS:localhost,IP:127.0.0.1"
  [ -n "$HOST_IP" ] && SAN="IP:${HOST_IP},${SAN}"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj "/CN=$(hostname)" -addext "subjectAltName=${SAN}" \
    -keyout certs/key.pem -out certs/cert.pem 2>/dev/null
  echo "  generated a self-signed certificate in certs/ (${SAN})"
fi
chmod 644 certs/cert.pem; chmod 600 certs/key.pem
if ! NGINX_T="$(docker compose run --rm --no-deps -T nginx nginx -t -q 2>&1)"; then
  printf '%s\n' "$NGINX_T" | tail -20 >&2
  echo "✗ The nginx config does not pass nginx -t; the running nginx was left as it was." >&2
  exit 1
fi

# The lockfile's settings (overrides, allowBuilds in pnpm-workspace.yaml) need pnpm 10; pnpm 9 refuses a frozen install.
if [ "$(pnpm --version 2>/dev/null | cut -d. -f1)" -lt 10 ] 2>/dev/null || ! command -v pnpm >/dev/null; then
  echo "→ Installing pnpm 10 (this version's lockfile needs it)..."
  npm install -g pnpm@10 >/dev/null
fi
# Build in a scratch copy of the tree (the code, the git-ignored local plug-ins, the per-install .env.production),
# never in the live one: the running API and frontend are not touched until the build has finished.
# Builds are heavy (next build alone wants 2 GB), and CT 751 has 8 GB for everything: one build at a time on this
# machine, shared with every other agent's pnpm/tsc/test run (flock /run/hyperprox-build.lock). Waits its turn.
BUILD_LOCK="${HYPERPROX_BUILD_LOCK:-/run/hyperprox-build.lock}"
exec 8>>"$BUILD_LOCK"
if ! flock -n 8; then
  echo "  another build is running on this machine (lock: $BUILD_LOCK); waiting for it..."
  flock 8
fi
# Refuse to start a build when memory is already tight: working set (cache excluded) above HYPERPROX_MEM_LIMIT_PCT
# (default 70) of the container's limit. A deploy that tips the machine over makes HyperProx unreachable.
# /proc/meminfo is the container's own view (MemTotal is its limit; MemAvailable counts cache as free).
mem_total="$(awk '/^MemTotal:/{print $2}' "${HYPERPROX_MEMINFO:-/proc/meminfo}")"
mem_avail="$(awk '/^MemAvailable:/{print $2}' "${HYPERPROX_MEMINFO:-/proc/meminfo}")"
if [ -n "$mem_total" ] && [ -n "$mem_avail" ] && [ "$mem_total" -gt 0 ]; then
  mem_pct=$(( (mem_total - mem_avail) * 100 / mem_total ))
  if [ "$mem_pct" -gt "${HYPERPROX_MEM_LIMIT_PCT:-70}" ]; then
    echo "✗ Not deploying: memory is at ${mem_pct}% of this container's limit (over ${HYPERPROX_MEM_LIMIT_PCT:-70}%). Wait for the other work to finish, then deploy again." >&2
    exit 1
  fi
fi
renice -n 10 $$ >/dev/null 2>&1 || true
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}"
RELEASES="${HYPERPROX_RELEASES_DIR:-$HYPERPROX_DIR/releases}"
RELID="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short=7 HEAD 2>/dev/null || echo nogit)"
# Not inside the install: Next picks the TOPMOST folder holding a lockfile as the root of its standalone output, so a
# build copy under /opt/hyperprox would nest the server a level too deep.
BUILD_BASE="${HYPERPROX_BUILD_DIR:-/var/tmp/hyperprox-build}"
STAGE="$BUILD_BASE/.build-$RELID"
mkdir -p "$BUILD_BASE" "$RELEASES"; chmod 700 "$BUILD_BASE"
chmod 755 "$RELEASES"
rm -rf --one-file-system -- "$BUILD_BASE"/.build-* 2>/dev/null || true   # leftovers of a deploy that died (we hold the lock)
cleanup_stage() { local rc=$?; if [ "$rc" != 0 ] && [ "${HYPERPROX_KEEP_FAILED_BUILD:-}" = 1 ]; then echo "  (kept the failed build copy: $STAGE)" >&2; else rm -rf --one-file-system -- "$STAGE"; fi; }
trap 'cleanup_stage; lower_flag' EXIT   # (replaces the earlier trap: both run)
echo "→ Preparing a build copy (release $RELID)..."
mkdir -p "$STAGE"; chmod 700 "$STAGE"
tar -C "$HYPERPROX_DIR" --exclude=node_modules --exclude=.next --exclude=apps/api/dist --exclude=./.git --exclude=./data \
    --exclude=./releases --exclude=./backups --exclude=./logs --exclude=./certs --exclude=./.env -cf - . | tar -C "$STAGE" -xf -
export GIT_SHA="$(git rev-parse --short=7 HEAD 2>/dev/null || true)" GIT_DESCRIBE="$(git describe --tags --always 2>/dev/null || true)"

cd "$STAGE"
# The lockfile's settings (overrides, allowBuilds in pnpm-workspace.yaml) need pnpm 10; pnpm 9 refuses a frozen install.
if [ "$(pnpm --version 2>/dev/null | cut -d. -f1)" -lt 10 ] 2>/dev/null || ! command -v pnpm >/dev/null; then
  echo "→ Installing pnpm 10 (this version's lockfile needs it)..."
  npm install -g pnpm@10 >/dev/null
fi
echo "→ Installing dependencies..."
pnpm install --frozen-lockfile >/dev/null
(cd apps/api && npx prisma generate --schema ./prisma/schema.prisma >/dev/null)

echo "→ Building API..."
cd apps/api && npx tsc -p tsconfig.json
cd "$STAGE"

echo "→ Building Frontend..."
cd apps/frontend && npx next build
cd "$STAGE"   # next build leaves us in apps/frontend; every path below is repo-relative

# next build regenerates .next/standalone from scratch and deliberately does NOT
# include .next/static or public/ — they have to be copied in after every build.
# Skipping this serves HTML that references CSS/JS which 404, i.e. a completely
# unstyled site.
echo "→ Copying static assets into the standalone build..."
STANDALONE=apps/frontend/.next/standalone/apps/frontend
mkdir -p "$STANDALONE/.next"
rm -rf "$STANDALONE/.next/static"
cp -r apps/frontend/.next/static "$STANDALONE/.next/static"
[ -d apps/frontend/public ] && { rm -rf "$STANDALONE/public"; cp -r apps/frontend/public "$STANDALONE/public"; }

# Fail loudly rather than restarting into a broken site.
for need in "$STANDALONE/.next/static/css" "$STANDALONE/server.js" apps/api/dist/index.js; do
  if [ ! -e "$need" ]; then
    echo "✗ The build is incomplete ($need is missing) — refusing to restart into a broken site. Nothing live was changed." >&2
    exit 1
  fi
done

# The finished build becomes a release; the scratch copy (with its node_modules) goes away.
mkdir -p "$RELEASES/$RELID"
mv apps/frontend/.next/standalone "$RELEASES/$RELID/frontend"
mv apps/api/dist "$RELEASES/$RELID/api-dist"
printf '%s\n' "${GIT_SHA:-}" > "$RELEASES/$RELID/sha"
cd "$HYPERPROX_DIR"
rm -rf --one-file-system -- "$STAGE"
flock -u 8   # the build is done; the next build on this machine can start
if [ -n "${HYPERPROX_DEPLOY_BUILD_ONLY:-}" ]; then
  echo "✓ Build-only: release $RELID is built in $RELEASES/$RELID; nothing live was changed."
  exit 0
fi

wait_until_idle hold   # the build took minutes: ask again, with the flag up, before anything live changes

# The live tree's dependencies change only when the lockfile or the Prisma schema did (the API runs from the live
# node_modules). Skipped otherwise, so a deploy does not rewrite what the running API has loaded.
DEPS_STAMP="$RELEASES/.live-deps"
DEPS_NOW="$(cat pnpm-lock.yaml apps/api/prisma/schema.prisma | sha256sum | cut -d' ' -f1)"
if [ "$(cat "$DEPS_STAMP" 2>/dev/null)" != "$DEPS_NOW" ]; then
  echo "→ Updating the live dependencies (the lockfile or schema changed)..."
  pnpm install --frozen-lockfile >/dev/null
  (cd apps/api && npx prisma generate --schema ./prisma/schema.prisma >/dev/null)
  printf '%s\n' "$DEPS_NOW" > "$DEPS_STAMP"
fi

# Migrations last, after everything that can still fail: a type error, a failed build or missing assets
# stop the deploy with the live database untouched, so the running API keeps the schema it expects. The new
# code is only started after this (below). apps/api/test/deploy-order.test.ts checks the order.
echo "→ Applying database migrations..."
# DATABASE_URL stays in .env (the database is needed before the vault is unlocked).
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env | cut -d= -f2-)"
if [ -z "$DATABASE_URL" ]; then
  echo "✗ DATABASE_URL is not in .env; migrations not applied." >&2
  exit 1
fi
(cd apps/api && DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy --schema ./prisma/schema.prisma)

# The keyholder holds the unlocked vault state, so the API restart below does not lock HyperProx. It is
# installed or started if needed and otherwise left alone; restarted only when its own program changed
# (which locks HyperProx, and bin/install-keyholder says so). Never restarted just because this is a deploy.
echo "→ Checking the keyholder..."
bash bin/install-keyholder

# Units from before the nginx front door bind every interface; a drop-in pins both to loopback. It only
# reloads systemd (when it changed something): the restart below is the one there always was.
echo "→ Keeping the API and frontend on loopback..."
bash bin/hyperprox-bind

# One switch, one restart, a health gate, and a rollback to the previous release if the new one does not answer.
# (hyperprox-release moves releases/current and apps/api/dist; nothing else does.)
wait_until_idle hold   # nothing new can start from here to the health check; one that began before is waited for
echo "→ Restarting services..."
bash bin/hyperprox-release activate "$RELID"
lower_flag   # the new release answered its health check

# compose recreates the container only when its definition changed; the files under config/nginx are
# bind mounts, so a changed config needs the reload (graceful: open connections finish on the old one).
echo "→ Swapping in the checked nginx config..."
docker compose up -d --no-deps nginx >/dev/null
docker exec hyperprox-nginx nginx -s reload >/dev/null

# A reload that nginx rejects leaves the old config running, and the old /grafana/ had no session check.
# So prove the gate is there before Grafana is (re)created: no cookie must get a 302 to /login. If not,
# hyperprox-gate-check stops Grafana and the deploy ends here, without claiming it completed.
echo "→ Checking that /grafana/ is gated..."
if ! bash bin/hyperprox-gate-check; then
  echo "✗ Deploy stopped: nginx is not serving the gated config. The API and frontend are already updated." >&2
  exit 1
fi

# Prometheus listens on 127.0.0.1:9090 and Grafana on 127.0.0.1:3003 (host network, reached only through
# nginx at /grafana/). Compose recreates each container once, the first time its settings differ, and
# leaves it alone on every deploy after that. Its data is in data/prometheus and the grafana_data volume.
if [[ ",$(grep -m1 '^COMPOSE_PROFILES=' .env | cut -d= -f2- | tr -d "\"' "),"  == *",monitoring,"* ]] \
   || docker ps -a --format '{{.Names}}' | grep -qxE 'hyperprox-(prometheus|grafana)'; then
  echo "→ Applying the monitoring containers' settings..."
  docker compose up -d --no-deps prometheus grafana
  # A container left alone keeps the alert rules it read at start: ask it to read config/prometheus/rules again.
  if curl -fsS -m 10 -X POST http://127.0.0.1:9090/-/reload >/dev/null 2>&1; then
    echo "→ Prometheus re-read its alert rules"
  else
    echo "! Prometheus did not re-read its alert rules (not running yet?); they apply at its next restart" >&2
  fi
fi

sleep 3
systemctl status hyperprox-api hyperprox-frontend --no-pager | grep -E "Active|Main PID"
echo "✓ Deploy complete"
