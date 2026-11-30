#!/usr/bin/env bash
# Nightly fresh-install test, run by the `fresh-install` CI job.
# Makes a throwaway container through the Proxmox API, runs the public installer in it with no questions, checks
# the API /health and the login page, then destroys the container (always, even on failure).
#
# Needs CI variables (masked/protected): PVE_API_URL (https://host:8006), PVE_TOKEN_ID ("user@realm!id"), PVE_TOKEN_SECRET (masked),
# PVE_NODE, PVE_STORAGE (rootdir storage), PVE_TEMPLATE (e.g. "local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst"),
# PVE_BRIDGE (default vmbr0), PVE_POOL (resource pool the token is confined to), PVE_VMID_BASE (first free ID of a
# reserved range). Optional: HYPERPROX_INSTALL_URL, HYPERPROX_REPO_URL.
# The runner needs curl, jq and ssh. The container uses DHCP; the runner must be able to reach it on ssh and http.
set -euo pipefail

: "${PVE_API_URL:?}" "${PVE_TOKEN_ID:?}" "${PVE_TOKEN_SECRET:?}" "${PVE_NODE:?}" "${PVE_STORAGE:?}" "${PVE_TEMPLATE:?}" "${PVE_POOL:?}" "${PVE_VMID_BASE:?}"
BRIDGE="${PVE_BRIDGE:-vmbr0}"
VMID="${PVE_VMID_BASE}"
INSTALL_URL="${HYPERPROX_INSTALL_URL:-https://raw.githubusercontent.com/hyperprox/hyperprox/main/install.sh}"
API="${PVE_API_URL%/}/api2/json/nodes/${PVE_NODE}"
KEY_DIR="$(mktemp -d)"
H=(-H "Authorization: PVEAPIToken=${PVE_TOKEN_ID}=${PVE_TOKEN_SECRET}")
CURL=(curl -sS -k --fail-with-body "${H[@]}")

api() { "${CURL[@]}" "$@"; }

wait_task() { # UPID
  local upid="$1" st
  for _ in $(seq 1 120); do
    st="$(api "${API}/tasks/$(jq -rn --arg u "$upid" '$u|@uri')/status")"
    [[ "$(jq -r .data.status <<<"$st")" == stopped ]] && { [[ "$(jq -r .data.exitstatus <<<"$st")" == OK ]]; return; }
    sleep 3
  done
  return 1
}

cleanup() {
  local rc=$?
  set +e
  # Refuse to touch anything that is not in the CI pool.
  if api "${API}/lxc/${VMID}/config" >/dev/null 2>&1; then
    api -X POST "${API}/lxc/${VMID}/status/stop" >/dev/null 2>&1; sleep 5
    local r; r="$(api -X DELETE "${API}/lxc/${VMID}?purge=1&destroy-unreferenced-disks=1")"
    [[ -n "$r" ]] && wait_task "$(jq -r .data <<<"$r")"
    echo "container ${VMID} destroyed"
  fi
  rm -rf "$KEY_DIR"
  exit $rc
}
trap cleanup EXIT

if api "${API}/lxc/${VMID}/config" >/dev/null 2>&1; then echo "ID ${VMID} already exists; refusing" >&2; exit 1; fi

ssh-keygen -q -t ed25519 -N '' -f "${KEY_DIR}/k"
PUB="$(cat "${KEY_DIR}/k.pub")"

echo "creating container ${VMID}"
r="$(api -X POST "${API}/lxc" \
  --data-urlencode "vmid=${VMID}" --data-urlencode "hostname=hpx-ci-install" \
  --data-urlencode "ostemplate=${PVE_TEMPLATE}" --data-urlencode "storage=${PVE_STORAGE}" \
  --data-urlencode "rootfs=${PVE_STORAGE}:16" --data-urlencode "cores=4" --data-urlencode "memory=6144" --data-urlencode "swap=512" \
  --data-urlencode "net0=name=eth0,bridge=${BRIDGE},ip=dhcp" \
  --data-urlencode "features=nesting=1" --data-urlencode "unprivileged=1" \
  --data-urlencode "pool=${PVE_POOL}" --data-urlencode "ssh-public-keys=${PUB}" --data-urlencode "start=1" \
  --data-urlencode "description=HyperProx CI fresh-install test (pipeline ${CI_PIPELINE_ID:-local}); destroyed by the job")"
wait_task "$(jq -r .data <<<"$r")"

echo "waiting for an address"
IP=""
for _ in $(seq 1 60); do
  IP="$(api "${API}/lxc/${VMID}/interfaces" 2>/dev/null | jq -r '.data[]|select(.name=="eth0")|.inet//empty' | cut -d/ -f1 | head -1 || true)"
  [[ -n "$IP" ]] && break; sleep 3
done
[[ -n "$IP" ]] || { echo "no address" >&2; exit 1; }
SSH=(ssh -i "${KEY_DIR}/k" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 -o LogLevel=ERROR "root@${IP}")
for _ in $(seq 1 30); do "${SSH[@]}" true 2>/dev/null && break; sleep 3; done

echo "running the installer on ${IP}"
"${SSH[@]}" "apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null && \
  export HYPERPROX_REPO_URL='${HYPERPROX_REPO_URL:-}'; [ -n \"\$HYPERPROX_REPO_URL\" ] || unset HYPERPROX_REPO_URL; \
  curl -fsSL '${INSTALL_URL}' | bash" </dev/null

echo "checking /health and the login page"
ok=0
for _ in $(seq 1 40); do
  h="$(curl -s -o /dev/null -w '%{http_code}' "http://${IP}:3002/health" || true)"
  l="$(curl -s -o /dev/null -w '%{http_code}' "http://${IP}:3000/login" || true)"
  [[ "$h" == 200 && ( "$l" == 200 || "$l" == 307 || "$l" == 308 ) ]] && { ok=1; break; }
  sleep 5
done
echo "health=${h:-} login=${l:-}"
[[ $ok == 1 ]] || { "${SSH[@]}" 'tail -n 60 /var/log/hyperprox-install.log' || true; echo "fresh install FAILED" >&2; exit 1; }
echo "fresh install OK"
