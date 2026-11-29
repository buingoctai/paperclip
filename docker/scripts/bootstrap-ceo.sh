#!/usr/bin/env bash
# Mint the first-admin (board) invite inside the running server container.
set -euo pipefail
source "$(dirname "$0")/_common.sh"
exec "${COMPOSE[@]}" exec -T -u node server pnpm paperclipai auth bootstrap-ceo "$@"
