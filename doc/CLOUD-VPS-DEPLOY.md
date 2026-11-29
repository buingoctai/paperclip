# Cloud VPS Deployment (Phase 1 PoC)

Single-VPS stack: Postgres 17 + Paperclip server + Caddy (auto-HTTPS), in `docker/`.

> **Verification status:** files were authored on branch `feat/cloud-deploy-poc`, but the
> authoring machine's Docker engine was down (HTTP 500 from the daemon), so the image build,
> compose smoke run, container CLI versions and `agy` headless login in Linux are **NOT yet
> verified**. Section "Verification checklist" lists the exact commands QA must run. Do not
> treat the "agy on Linux" notes below as tested.

## 1. VPS setup
- Ubuntu 22.04+/Debian 12, >= 4 vCPU / 8 GB RAM / 60 GB disk (image is large).
- Install Docker Engine + compose plugin; open ports 80 and 443 only.
- DNS: `A` record for your domain -> VPS IP (required for Let's Encrypt).

## 2. Deploy
```bash
git clone -b feat/cloud-deploy-poc https://github.com/buingoctai/paperclip.git && cd paperclip/docker
cp .env.prod.example .env.prod && chmod 600 .env.prod
# fill PAPERCLIP_DOMAIN, PAPERCLIP_PUBLIC_URL; generate secrets:
for k in POSTGRES_PASSWORD BETTER_AUTH_SECRET PAPERCLIP_TOOL_ACTION_SIGNING_SECRET; do echo "$k=$(openssl rand -hex 32)"; done
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
curl -fsS https://$PAPERCLIP_DOMAIN/api/health
```

## 3. First admin, board claim, lock sign-up
```bash
./scripts/bootstrap-ceo.sh        # prints an invite / /board-claim/<token> URL; open it in a browser
```
Open the URL, create/claim the admin account. Then set `PAPERCLIP_AUTH_DISABLE_SIGN_UP=true`
in `.env.prod` and `docker compose --env-file .env.prod -f docker-compose.prod.yml up -d`.

## 4. Local smoke test (no DNS)
```bash
cd docker
cp .env.prod.example .env.prod   # set PAPERCLIP_DOMAIN=localhost, PAPERCLIP_PUBLIC_URL=http://localhost:8080, secrets
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.prod.local-smoke.yml up -d --build
curl -fsS http://localhost:8080/api/health
COMPOSE_EXTRA=docker-compose.prod.local-smoke.yml ./scripts/bootstrap-ceo.sh
docker compose ... restart && curl ...   # data persists (named volumes)
```
(The override uses the compose `!override` tag; needs Docker Compose >= 2.24.)

## 5. Migrating local orgs
### Option 1 - full migration
1. Stop local Paperclip (or take a consistent dump): `pg_dump` the local DB to a file. **Read-only on the live DB; never modify it.**
2. Start the cloud stack (section 2), stop `server`: `docker compose ... stop server`.
3. Load dump into the cloud Postgres (drop/recreate DB first, as `restore.sh` does).
4. Copy `~/.paperclip/instances/default/{data,companies,skills,secrets}` (attachments, skills, instructions and the **secrets master key**) into the `paperclip-data` volume under `/paperclip/instances/default/`, `chown -R node:node`.
5. Rewrite paths **on the cloud DB only**:
   ```bash
   docker/scripts/migrate-rewrite-paths.sh --target-url postgres://USER:PW@HOST:PORT/DB --confirm-db DB --dry-run   # preview
   docker/scripts/migrate-rewrite-paths.sh --target-url ... --confirm-db DB --apply
   ```
   It rewrites `/Users/<user>/.paperclip` -> `/paperclip` in every text/varchar/json/jsonb column (instructions paths, adapter config, workspace cwd, ...). Safety: requires `--confirm-db`, refuses port 54329 (embedded local DB) and localhost DB named `paperclip`; dry-run only counts matches.
6. `docker compose ... up -d server`, run `bootstrap-ceo.sh`, open `/board-claim/<token>`.
Note: absolute paths pointing outside `.paperclip` (e.g. `/Users/x/Documents/...` project checkouts) are not rewritten; reconfigure those workspaces as cloud/git-based.

### Option 2 - per-org export/import
Use Company Export/Import in the UI (or CLI) per organisation; moves org structure, agents and instructions without raw DB copy. Re-enter secrets and re-link workspaces.

## 6. AI provider auth on the VPS
- `claude`, `codex`, `gemini`, `opencode`: set API keys in `.env.prod` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) or add via Apps -> Connections. CLIs store login state under `HOME=/paperclip` (persistent volume), so `docker compose exec -u node server claude login` also persists.
- `agy` (Antigravity CLI): installed by the Dockerfile to `/usr/local/bin/agy` via `https://antigravity.google/cli/install.sh --dir /usr/local/bin`. Config/auth live under `$HOME` (`/paperclip`) so they persist. Headless login: `docker compose exec -u node server agy` and follow the printed URL, open it in a local browser, paste the code back. **Untested in Linux container**; verify whether it needs a keyring/dbus (`gnome-keyring`/`secret-service`) and record the result here. Fallback if headless login is not viable: switch those agents' adapter to `gemini_local` or `claude_local`.

## 7. Backup / restore / upgrade
```bash
docker/scripts/backup.sh /srv/backups     # db.sql.gz + paperclip-data.tar.gz (contains master key: keep private)
docker/scripts/restore.sh /srv/backups/paperclip-<ts>   # destructive
git pull && docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build   # upgrade; back up first
```

## 8. `agy_local` session-resume CWD investigation
Symptom: after `file-sync/runs/<old-run-id>/live` is deleted between heartbeats, a resumed agy conversation's `run_command` fails with "no such directory".
Findings (code read only, not reproduced): `execute.ts` already refuses resume when the saved `sessionParams.cwd` differs from the current execution cwd (lines ~403-422), and `ensureAbsoluteDirectory(cwd, {createIfMissing:true})` recreates the cwd. So the failure occurs when agy resumes a conversation whose *internally stored* workspace is the removed directory (agy keeps its own conversation state, outside Paperclip's check, and the new cwd is a different path). No safe minimal fix was applied. Recommendation: when a resume is requested and the saved cwd no longer exists on disk, start a fresh conversation (treat missing saved cwd as non-resumable) - follow-up task with a reproduction test.

## Verification checklist (pending, needs a working Docker)
- `docker build -t paperclip-poc .` ; `docker run --rm paperclip-poc sh -c 'claude --version; codex --version; gemini --version; opencode --version; agy --version'`
- Compose smoke (section 4), restart persistence.
- Migration dry-run on a throwaway DB copy (`postgres:17-alpine` container, restore dump, run script).
