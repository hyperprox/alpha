#!/usr/bin/env bash
# Standalone-node and -y behaviour of bootstrap.sh / install.sh (static checks: no node, no container is touched).
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "FAIL: $*" >&2; exit 1; }
# a node outside a cluster has no .members entry: the lookup must not end the run under set -e + pipefail
grep -n '_ip="$(grep -o' bootstrap.sh | grep -q '|| true' || fail "node-login address lookup can stop a standalone install"
# a failure after the nested installer belongs to the last step
grep -q 'UI_STEP="$UI_STEPS"' bootstrap.sh || fail "failure card names the wrong step"
# rollback never says both "Removed" and "Could not remove"
if grep -q 'remove_token .* && ok .* || warn' bootstrap.sh; then fail "rollback prints ok and warn for one token"; fi
# -y never installs software on a node unless --host-monitoring
grep -q -- '--host-monitoring) HOST_MON_YES=1' bootstrap.sh || fail "no --host-monitoring flag"
grep -q 'A_NODE_HEALTH|A_POWER|A_GPU) def=no' bootstrap.sh || fail "-y still defaults host monitoring to yes"
# the overlay check tries a real mount, not only /proc/filesystems
grep -q '_ovl_ok' install.sh || fail "overlay check trusts /proc/filesystems alone"
bash -n bootstrap.sh && bash -n install.sh
echo "ok: standalone and -y behaviour"
