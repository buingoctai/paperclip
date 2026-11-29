#!/usr/bin/env bash
# Safely prune local Paperclip organizations via the official Board CLI, keeping only
# explicitly listed organization names, backing up before and after, and removing
# orphaned company directories on disk only after the API deletion succeeds.
#
# Usage (run as the Board user on the host):
#   prune-local-orgs.sh --keep "Great Family Group" --keep "Great Country Group" [--dry-run | --apply]
#                       [--data-dir ~/.paperclip] [--instance default] [--api-base URL]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CLI=(node "$REPO_ROOT/cli/node_modules/tsx/dist/cli.mjs" "$REPO_ROOT/cli/src/index.ts")

KEEP_NAMES=()
APPLY=0
DATA_DIR="${PAPERCLIP_HOME:-$HOME/.paperclip}"
INSTANCE_ID="${PAPERCLIP_INSTANCE_ID:-default}"
API_BASE=""

usage() {
  cat <<'EOF'
Usage: prune-local-orgs.sh --keep "<Org Name>" [--keep "<Org Name>" ...] [options]

Options:
  --keep <name>        Organization name to keep (repeatable, case-insensitive, trimmed).
                       At least one --keep is required.
  --dry-run            Preview which organizations will be kept and deleted (default).
  --apply              Execute backup -> delete non-kept orgs -> clean disk dirs -> post-backup.
  --data-dir <path>    Paperclip home directory (default: $PAPERCLIP_HOME or ~/.paperclip).
  --instance <id>      Paperclip instance id (default: $PAPERCLIP_INSTANCE_ID or default).
  --api-base <url>     Optional Paperclip API base URL override.
  -h, --help           Show this help.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --keep)
      [ $# -ge 2 ] || { echo "ERROR: --keep requires a value" >&2; exit 2; }
      KEEP_NAMES+=("$2")
      shift 2
      ;;
    --dry-run)
      APPLY=0
      shift
      ;;
    --apply)
      APPLY=1
      shift
      ;;
    --data-dir)
      [ $# -ge 2 ] || { echo "ERROR: --data-dir requires a value" >&2; exit 2; }
      DATA_DIR="$2"
      shift 2
      ;;
    --instance)
      [ $# -ge 2 ] || { echo "ERROR: --instance requires a value" >&2; exit 2; }
      INSTANCE_ID="$2"
      shift 2
      ;;
    --api-base)
      [ $# -ge 2 ] || { echo "ERROR: --api-base requires a value" >&2; exit 2; }
      API_BASE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: unknown argument '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ "${#KEEP_NAMES[@]}" -eq 0 ]; then
  echo "ERROR: at least one --keep \"<Org Name>\" is required." >&2
  usage >&2
  exit 2
fi

COMPANIES_DIR="$DATA_DIR/instances/$INSTANCE_ID/companies"
BACKUPS_DIR="$DATA_DIR/instances/$INSTANCE_ID/data/backups"

CLI_COMMON_ARGS=(--data-dir "$DATA_DIR")
if [ -n "$API_BASE" ]; then
  CLI_COMMON_ARGS+=(--api-base "$API_BASE")
fi

# Note: do not pass agent-scoped PAPERCLIP_API_KEY / PAPERCLIP_RUN_ID if accidentally set,
# because deleting across orgs requires Board credentials.
run_cli() {
  env -u PAPERCLIP_API_KEY -u PAPERCLIP_RUN_ID -u PAPERCLIP_AGENT_ID \
    PAPERCLIP_INSTANCE_ID="$INSTANCE_ID" \
    "${CLI[@]}" "$@"
}

echo "==> Querying existing organizations..."
COMPANIES_JSON="$(run_cli company list "${CLI_COMMON_ARGS[@]}" --json)"

PLAN_JSON="$(
  COMPANIES_JSON="$COMPANIES_JSON" python3 - "${KEEP_NAMES[@]}" <<'PY'
import json
import os
import sys

keep_inputs = [arg.strip() for arg in sys.argv[1:] if arg.strip()]
if not keep_inputs:
    sys.stderr.write("ERROR: --keep names cannot be empty.\n")
    sys.exit(2)

raw = os.environ["COMPANIES_JSON"]
try:
    companies = json.loads(raw)
except json.JSONDecodeError as exc:
    sys.stderr.write(f"ERROR: failed to parse `company list --json` output: {exc}\n")
    sys.exit(1)

if not isinstance(companies, list):
    sys.stderr.write("ERROR: unexpected company list response (expected JSON array).\n")
    sys.exit(1)

by_norm_name = {}
for c in companies:
    name = (c.get("name") or "").strip()
    by_norm_name.setdefault(name.lower(), []).append(c)

missing = [k for k in keep_inputs if k.lower() not in by_norm_name]
if missing:
    sys.stderr.write("ERROR: Could not find requested --keep organization(s):\n")
    for m in missing:
        sys.stderr.write(f"  - {m}\n")
    sys.stderr.write("Existing organizations:\n")
    for c in companies:
        sys.stderr.write(f"  - {c.get('name')!r} (id={c.get('id')}, prefix={c.get('issuePrefix')})\n")
    sys.exit(3)

keep_set = {k.lower() for k in keep_inputs}
keep = []
delete = []
for c in companies:
    norm = (c.get("name") or "").strip().lower()
    entry = {
        "id": c.get("id", ""),
        "name": c.get("name", ""),
        "issuePrefix": c.get("issuePrefix", ""),
        "status": c.get("status", ""),
    }
    if norm in keep_set:
        keep.append(entry)
    else:
        delete.append(entry)

print(json.dumps({"keep": keep, "delete": delete}))
PY
)"

PLAN_JSON="$PLAN_JSON" COMPANIES_DIR="$COMPANIES_DIR" python3 - <<'PY'
import json
import os

plan = json.loads(os.environ["PLAN_JSON"])
companies_dir = os.environ["COMPANIES_DIR"]

print("\nKEEP:")
for c in plan["keep"]:
    print(f"  [KEEP]   {c['name']} (prefix={c['issuePrefix']}, id={c['id']}, status={c['status']})")

print("\nDELETE:")
if not plan["delete"]:
    print("  (none — no other organizations to delete)")
else:
    for c in plan["delete"]:
        disk_path = os.path.join(companies_dir, c["id"])
        disk_note = f" + disk:{disk_path}" if os.path.exists(disk_path) else ""
        print(f"  [DELETE] {c['name']} (prefix={c['issuePrefix']}, id={c['id']}, status={c['status']}){disk_note}")
PY

DELETE_IDS="$(PLAN_JSON="$PLAN_JSON" python3 - <<'PY'
import json
import os
plan = json.loads(os.environ["PLAN_JSON"])
for c in plan["delete"]:
    print(c["id"])
PY
)"

if [ "$APPLY" -eq 0 ]; then
  echo ""
  echo "DRY-RUN complete. No organizations or files were modified."
  echo "To execute, re-run with --apply instead of --dry-run."
  exit 0
fi

if [ -z "$DELETE_IDS" ]; then
  echo ""
  echo "Nothing to delete. Creating a fresh backup..."
  run_cli db:backup --data-dir "$DATA_DIR" --json
  exit 0
fi

echo ""
echo "==> Step 1/4: Creating pre-cleanup safety database backup..."
run_cli db:backup --data-dir "$DATA_DIR" --json

echo ""
echo "==> Step 2/4: Deleting non-kept organizations via Paperclip Board API..."
while IFS= read -r cid; do
  [ -n "$cid" ] || continue
  if ! [[ "$cid" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
    echo "ERROR: refusing non-UUID company id '$cid'" >&2
    exit 3
  fi
  echo "--> Deleting company id=$cid"
  run_cli company delete "$cid" --by id --yes --confirm "$cid" "${CLI_COMMON_ARGS[@]}"
  DISK_DIR="$COMPANIES_DIR/$cid"
  if [ -d "$DISK_DIR" ]; then
    echo "--> Removing company directory $DISK_DIR"
    rm -rf -- "$DISK_DIR"
  fi
done <<< "$DELETE_IDS"

echo ""
echo "==> Step 3/4: Creating post-cleanup database backup (for Cloud migration)..."
run_cli db:backup --data-dir "$DATA_DIR" --json

echo ""
echo "==> Step 4/4: Done! Remaining organizations:"
run_cli company list "${CLI_COMMON_ARGS[@]}"
if [ -d "$BACKUPS_DIR" ]; then
  LATEST_SQL="$(ls -t "$BACKUPS_DIR"/paperclip-*.sql.gz 2>/dev/null | head -n 1 || true)"
  if [ -n "$LATEST_SQL" ]; then
    echo "Latest clean backup ready for VPS upload: $LATEST_SQL"
  fi
fi
