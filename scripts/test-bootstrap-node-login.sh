#!/usr/bin/env bash
# bootstrap.sh's node-login step (static checks: no node and no container is touched). The step makes an SSH key for
# HyperProx, adds its public half to root's authorized_keys, and MUST remove it again when the run fails.
set -euo pipefail
cd "$(dirname "$0")/.."
f=bootstrap.sh
fail() { echo "FAIL: $*" >&2; exit 1; }
bash -n "$f" || fail "syntax"
grep -q -- '--no-node-login' "$f" || fail "no --no-node-login flag"
grep -q -- '--node-login) A_NODE_LOGIN=yes' "$f" || fail "no --node-login flag"
grep -q 'ask_yn A_NODE_LOGIN yes' "$f" || fail "the question is not asked, or does not default to yes"
# the private key goes through the wizard's loopback hand-over, never into a file in the container
if grep -q 'pct push.*node-key' "$f"; then fail "private key pushed to a file in the container"; fi
grep -q 'hold-secrets' "$f" || fail "the key is not handed over through the wizard"
# a failed or interrupted run removes the key it added
awk '/^rollback\(\)/,/^}/' "$f" | grep -q 'NL_TRY' || fail "rollback does not remove the node-login key"
awk '/^made_anything\(\)/,/^}/' "$f" | grep -q 'NL_TRY' || fail "made_anything ignores the node-login key"
# --no-node-login is honoured: the work sits behind the answer
grep -q 'if \[ "\$A_NODE_LOGIN" = yes \]; then' "$f" || fail "the node-login work is not behind the answer"
# the Proxmox exporter is not created until it has a token (it only logged 401 errors without one)
awk '/^  pve-exporter:/,/^  ollama:/' docker-compose.yml | grep -q 'profiles: \[pve-metrics\]' || fail "pve-exporter is not in its own profile"
echo "ok: bootstrap node-login step"
