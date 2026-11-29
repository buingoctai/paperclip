#!/usr/bin/env bash
# Usage: backup.sh [outdir]   -> outdir/paperclip-<ts>/{db.sql.gz,paperclip-data.tar.gz}
set -euo pipefail
source "$(dirname "$0")/_common.sh"
OUT="${1:-$DOCKER_DIR/backups}/paperclip-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"
set -a; . "$ENV_FILE"; set +a
"${COMPOSE[@]}" exec -T db pg_dump -U "${POSTGRES_USER:-paperclip}" -d "${POSTGRES_DB:-paperclip}" --no-owner | gzip > "$OUT/db.sql.gz"
"${COMPOSE[@]}" exec -T server tar -C /paperclip -czf - . > "$OUT/paperclip-data.tar.gz"
chmod 600 "$OUT"/*   # contains secrets master key
echo "backup written to $OUT"
