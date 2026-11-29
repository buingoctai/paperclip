#!/usr/bin/env bash
# Mint the first-admin (board) invite inside the running server container.
# The CLI needs /paperclip/instances/default/config.json; created via `onboard` if missing.
set -euo pipefail
source "$(dirname "$0")/_common.sh"
set -a; . "$ENV_FILE"; set +a
CLI=(node cli/node_modules/tsx/dist/cli.mjs cli/src/index.ts)
EX=("${COMPOSE[@]}" exec -T -u node server)
if ! "${EX[@]}" test -f /paperclip/instances/default/config.json; then
  echo "==> creating config.json (onboard)"; "${EX[@]}" timeout 120 "${CLI[@]}" onboard --yes --bind lan --data-dir /paperclip --no-install-service >/dev/null 2>&1 || true
  "${EX[@]}" test -f /paperclip/instances/default/config.json
fi
exec "${EX[@]}" "${CLI[@]}" auth bootstrap-ceo --data-dir /paperclip --base-url "${PAPERCLIP_PUBLIC_URL:?}" "$@"
