#!/usr/bin/env bash
# Rewrite /Users/<user>/.paperclip -> /paperclip in a MIGRATED COPY of the DB.
#
#   migrate-rewrite-paths.sh --target-url postgres://user:pw@host:port/db --confirm-db NAME [--dry-run]
#
# SAFETY: this must NEVER be pointed at the live local Paperclip DB.
#  * --target-url and --confirm-db (must equal the DB name in the URL) are mandatory
#  * refuses the embedded local Postgres port (54329) and any DB named like the live one unless --allow-name
#  * --dry-run (default when --apply is absent) runs inside a transaction that only counts matches
#  * real changes require explicit --apply
set -euo pipefail
URL=""; CONFIRM=""; APPLY=off
while [ $# -gt 0 ]; do case "$1" in
  --target-url) URL="$2"; shift 2;;
  --confirm-db) CONFIRM="$2"; shift 2;;
  --dry-run) APPLY=off; shift;;
  --apply) APPLY=on; shift;;
  *) echo "unknown arg $1" >&2; exit 2;;
esac; done
[ -n "$URL" ] && [ -n "$CONFIRM" ] || { sed -n 2,12p "$0"; exit 2; }
DB="$(printf '%s' "$URL" | sed -E 's#^[a-z]+://[^/]*/([^?]*).*#\1#')"
PORT="$(printf '%s' "$URL" | sed -E 's#^[a-z]+://[^@/]*@?[^:/]*:?([0-9]*)/.*#\1#')"
[ "$DB" = "$CONFIRM" ] || { echo "REFUSING: --confirm-db '$CONFIRM' != URL database '$DB'" >&2; exit 3; }
if [ "$PORT" = "54329" ]; then echo "REFUSING: port 54329 is the embedded LOCAL Paperclip DB" >&2; exit 3; fi
if [ "$DB" = "paperclip" ] && [ "${ALLOW_DB_NAME_PAPERCLIP:-}" != "1" ] && printf '%s' "$URL" | grep -Eq '@(localhost|127\.0\.0\.1)'; then
  echo "REFUSING: localhost DB named 'paperclip' looks like the live DB. Use a differently named copy (e.g. paperclip_migrate) or set ALLOW_DB_NAME_PAPERCLIP=1 if this is the Docker copy on a non-54329 port." >&2; exit 3
fi
echo "Target DB: $DB  mode: $([ $APPLY = on ] && echo APPLY || echo DRY-RUN)"
PGOPTIONS="-c rw.apply=$APPLY" psql "$URL" -X -v ON_ERROR_STOP=1 -f "$(dirname "$0")/migrate-rewrite-paths.sql"
