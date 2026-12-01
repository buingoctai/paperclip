#!/usr/bin/env bash
# Usage: backup.sh [outdir]   -> outdir/paperclip-<ts>/{db.sql.gz,paperclip-data.tar.gz}
#
# Env:
#   BACKUP_KEEP_COUNT      newest paperclip-* backups to keep in outdir (default 1; 0 disables pruning).
#                          Pruning only runs after the new backup is fully written and verified.
#   BACKUP_INCLUDE_CACHES  1 = archive everything in /paperclip (emergency/forensic); default 0 excludes
#                          re-downloadable runtimes, caches, logs and ephemeral per-run directories.
set -euo pipefail
source "$(dirname "$0")/_common.sh"

BACKUP_KEEP_COUNT="${BACKUP_KEEP_COUNT:-1}"
BACKUP_INCLUDE_CACHES="${BACKUP_INCLUDE_CACHES:-0}"
BACKUP_DATA_DIR="${BACKUP_DATA_DIR:-/paperclip}"   # path of the data volume inside the server container
case "$BACKUP_KEEP_COUNT" in
  ''|*[!0-9]*) echo "invalid BACKUP_KEEP_COUNT '$BACKUP_KEEP_COUNT': expected a non-negative integer" >&2; exit 1 ;;
esac

BASE_DIR="${1:-$DOCKER_DIR/backups}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BASE_DIR/paperclip-$TS"
TMP_OUT="$BASE_DIR/.paperclip-$TS.tmp"
mkdir -p "$BASE_DIR"
[ ! -e "$OUT" ] || { echo "backup $OUT already exists" >&2; exit 1; }

# Remove the staging dir on any failure/interruption; existing backups are never touched here.
cleanup() { rm -rf "$TMP_OUT"; }
trap cleanup EXIT
trap 'exit 1' ERR INT TERM
rm -rf "$TMP_OUT"
mkdir -p "$TMP_OUT"

set -a; . "$ENV_FILE"; set +a

"${COMPOSE[@]}" exec -T db pg_dump -U "${POSTGRES_USER:-paperclip}" -d "${POSTGRES_DB:-paperclip}" --no-owner | gzip > "$TMP_OUT/db.sql.gz"

# Runs inside the server container. Builds exact-path --exclude flags (no wildcards, so GNU and BSD tar agree).
# Critical state (instances/*/secrets, config.json, data/storage, companies, skills, .claude credentials) is kept.
read -r -d '' TAR_SCRIPT <<'SCRIPT' || true
root="$1"
cd "$root" || exit 2
set --
if [ "$INCLUDE" != 1 ]; then
  for p in .paperclip/runtimes .cache .npm .pnpm-store .local/share/pnpm .bun/install/cache \
           .claude/debug .claude/cache .claude/file-history .claude/shell-snapshots .claude/telemetry .claude/todos; do
    set -- "$@" "--exclude=./$p"
  done
  for d in instances/*; do
    [ -d "$d" ] || continue
    for s in data/backups data/run-logs logs runtime ai-local-logins; do
      set -- "$@" "--exclude=./$d/$s"
    done
    for g in "$d"/companies/*/agents/*/file-sync/runs "$d"/projects/*/*/*/node_modules "$d"/workspaces/*/node_modules; do
      [ -e "$g" ] && set -- "$@" "--exclude=./$g"
    done
  done
fi
exec tar -czf - "$@" .
SCRIPT

set +e
"${COMPOSE[@]}" exec -T -e INCLUDE="$BACKUP_INCLUDE_CACHES" server sh -c "$TAR_SCRIPT" sh "$BACKUP_DATA_DIR" > "$TMP_OUT/paperclip-data.tar.gz"
TAR_RC=$?
set -e
# GNU tar exit 1 = "file changed as we read it": acceptable only when the archive verifies below.
[ "$TAR_RC" -le 1 ] || { echo "tar failed with exit code $TAR_RC" >&2; exit 1; }

for f in db.sql.gz paperclip-data.tar.gz; do
  [ -s "$TMP_OUT/$f" ] || { echo "backup verification failed: $f is empty" >&2; exit 1; }
  # gzip exit 2 is only a warning (e.g. trailing zero padding from BSD tar); 1 means corruption.
  GZ_RC=0; gzip -t "$TMP_OUT/$f" 2>/dev/null || GZ_RC=$?
  [ "$GZ_RC" -ne 1 ] || { echo "backup verification failed: $f is not a valid gzip" >&2; exit 1; }
done

chmod 600 "$TMP_OUT"/*   # contains secrets master key
mv "$TMP_OUT" "$OUT"

# Prune only after the new backup is finalized. Timestamped names sort chronologically.
PRUNED=0
if [ "$BACKUP_KEEP_COUNT" -gt 0 ]; then
  N=0
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    N=$((N + 1))
    if [ "$N" -gt "$BACKUP_KEEP_COUNT" ] && [ "$dir" != "$OUT" ]; then
      rm -rf "$dir"
      PRUNED=$((PRUNED + 1))
    fi
  done < <(find "$BASE_DIR" -mindepth 1 -maxdepth 1 -type d -name 'paperclip-*' | sort -r)
fi

echo "backup written to $OUT"
du -sh "$OUT"/* "$OUT" | sed 's/^/  /'
echo "pruned $PRUNED old backup(s) (BACKUP_KEEP_COUNT=$BACKUP_KEEP_COUNT)"
