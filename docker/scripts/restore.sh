#!/usr/bin/env bash
# Usage: restore.sh <backup-dir>   (DESTRUCTIVE: replaces DB contents and /paperclip)
set -euo pipefail
source "$(dirname "$0")/_common.sh"
SRC="${1:?backup dir required}"
[ -f "$SRC/db.sql.gz" ] && [ -f "$SRC/paperclip-data.tar.gz" ] || { echo "incomplete backup dir" >&2; exit 1; }
if [ "${CONFIRM:-}" != "yes" ]; then read -r -p "This REPLACES the database and /paperclip. Type 'yes': " a; [ "$a" = yes ] || exit 1; fi
set -a; . "$ENV_FILE"; set +a
U="${POSTGRES_USER:-paperclip}"; D="${POSTGRES_DB:-paperclip}"
"${COMPOSE[@]}" up -d db
"${COMPOSE[@]}" stop server
"${COMPOSE[@]}" exec -T db psql -U "$U" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$D\" WITH (FORCE)" -c "CREATE DATABASE \"$D\" OWNER \"$U\""
gunzip -c "$SRC/db.sql.gz" | "${COMPOSE[@]}" exec -T db psql -U "$U" -d "$D" -v ON_ERROR_STOP=1 -q
# restore data volume via a one-off container
"${COMPOSE[@]}" run --rm --no-deps -T -u root --entrypoint sh server -c 'find /paperclip -mindepth 1 -delete && tar -C /paperclip -xzf - && chown -R node:node /paperclip' < "$SRC/paperclip-data.tar.gz"
"${COMPOSE[@]}" up -d
echo "restore complete. NOTE: backup.sh excludes re-downloadable runtimes/caches (e.g. Antigravity runtime); re-provision with ./scripts/setup-antigravity-runtime.sh if needed."
