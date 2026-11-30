#!/usr/bin/env bash
# Install / verify the pinned Google Antigravity runtime (agy_acp_server.par,
# Paperclip-patched closure) for the "Google Antigravity" harness.
#
# Idempotent: an already-installed runtime is only re-verified.
#
#   docker/scripts/setup-antigravity-runtime.sh            # VPS: inside the running `server` container
#   docker/scripts/setup-antigravity-runtime.sh --local    # host (Mac/Linux): as the current user
#
# VPS mode installs into /paperclip/.paperclip/runtimes/antigravity/... on the
# `paperclip-data` volume (HOME=/paperclip, user `node`), so it survives image
# rebuilds and does not grow the image. Exits non-zero on any failure.
set -euo pipefail

MODE="docker"
case "${1:-}" in
  --local) MODE="local" ;;
  ""|--docker) ;;
  -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "unknown argument: $1 (use --local or --docker)" >&2; exit 2 ;;
esac

REL="packages/paperclip-runner/dist/cli/provision-antigravity.cjs"

if [ "$MODE" = "local" ]; then
  REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  PROVISIONER="${PAPERCLIP_ANTIGRAVITY_PROVISIONER:-$REPO_ROOT/$REL}"
  [ -f "$PROVISIONER" ] || { echo "provisioner not found: $PROVISIONER (build packages/paperclip-runner first)" >&2; exit 1; }
  echo "==> Provisioning Google Antigravity runtime on this host (HOME=$HOME)"
  OUT="$(node "$PROVISIONER")" || { echo "$OUT" >&2; echo "FAILED: Antigravity provisioning" >&2; exit 1; }
  RUNTIME_ROOT="$HOME/.paperclip/runtimes/antigravity"
  CHECK=(ls -d "$RUNTIME_ROOT"/*/*)
else
  # shellcheck source=_common.sh
  source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
  PROVISIONER="${PAPERCLIP_ANTIGRAVITY_PROVISIONER:-/app/$REL}"
  echo "==> Provisioning Google Antigravity runtime in the server container (volume paperclip-data)"
  OUT="$("${COMPOSE[@]}" exec -T -u node -e HOME=/paperclip server node "$PROVISIONER")" \
    || { echo "$OUT" >&2; echo "FAILED: Antigravity provisioning (is the server container running?)" >&2; exit 1; }
  RUNTIME_ROOT="/paperclip/.paperclip/runtimes/antigravity"
  CHECK=("${COMPOSE[@]}" exec -T -u node server sh -c "ls -d $RUNTIME_ROOT/*/*")
fi

echo "$OUT"
echo "$OUT" | grep -q "^Verified Google Antigravity" || { echo "FAILED: provisioner did not report a verified runtime" >&2; exit 1; }
echo "==> Installed closure:"
"${CHECK[@]}" || { echo "FAILED: runtime directory missing under $RUNTIME_ROOT" >&2; exit 1; }
echo "OK: Google Antigravity runtime is installed and verified."
