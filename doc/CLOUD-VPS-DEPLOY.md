# Cloud VPS Deployment (Phase 1 PoC)

Single-VPS stack: Postgres 17 + Paperclip server + Caddy (auto-HTTPS), in `docker/`.

> **Verification status (2026-11-29, macOS Docker Desktop, arm64):** image build, CLI versions,
> compose smoke (health, UI, admin bootstrap, restart persistence), backup/restore and the migration
> SQL were all run and passed - details in "Verification results" at the bottom. NOT tested: real
> Let's Encrypt issuance on a public VPS, `agy` login completion (needs a Google account), amd64 build.

## 1. VPS setup
- Ubuntu 22.04+/Debian 12, >= 4 vCPU / 8 GB RAM / 60 GB disk (image is large).
- Install Docker Engine + compose plugin; open ports 80 and 443 only.
- DNS: `A` record for your domain -> VPS IP (required for Let's Encrypt).

## 2. Deploy
```bash
git clone -b customize/paperclip https://github.com/buingoctai/paperclip.git && cd paperclip/docker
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
The server rewrites loopback public URLs (`localhost`) to its own listen port, which breaks auth origins behind a proxy,
so use a non-loopback name that resolves to 127.0.0.1 (`paperclip.localtest.me`):
```bash
cd docker
cp .env.prod.example .env.prod   # PAPERCLIP_DOMAIN=paperclip.localtest.me, PAPERCLIP_PUBLIC_URL=http://paperclip.localtest.me:8080, + generated secrets
export COMPOSE_EXTRA=docker-compose.prod.local-smoke.yml
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.prod.local-smoke.yml up -d --build
curl -fsS http://paperclip.localtest.me:8080/api/health        # {"status":"ok",...,"bootstrapStatus":"bootstrap_pending"}
./scripts/bootstrap-ceo.sh                                     # prints http://.../invite/pcp_bootstrap_...  (creates config.json on first use)
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.prod.local-smoke.yml restart   # state persists
```
(The override uses the compose `!override` tag; needs Docker Compose >= 2.24. If the Docker CLI cannot find `buildx`/`compose` plugins, set `DOCKER_CONFIG` to the real `~/.docker`.)
Open the invite URL in a browser, sign up, accept -> `bootstrapStatus` becomes `ready`. The `/board-claim/<token>` URL is printed
by the server log when claiming a migrated instance (Option 1).

Note: `http://paperclip.localtest.me:8080` is plain HTTP (not a browser Secure Context), so the UI polyfills `crypto.randomUUID()` at startup (`ui/src/lib/uuid.ts` / `ui/src/main.tsx`) to ensure `OnboardingWizard` step 4 and other UI flows work smoothly during local smoke testing. Real VPS deployments continue to use HTTPS via Caddy for full browser Secure Context support.

## 5. Migrating local orgs
### Optional — prune unwanted local orgs before migrating (Board-only)
If you only want to migrate specific local organizations (for example `"Great Family Group"` and `"Great Country Group"`) and remove the rest locally first:
```bash
./docker/scripts/prune-local-orgs.sh --keep "Great Family Group" --keep "Great Country Group" --dry-run
./docker/scripts/prune-local-orgs.sh --keep "Great Family Group" --keep "Great Country Group" --apply
```
The script verifies every `--keep` name exists, takes a safety `db:backup` before and after, deletes the other orgs via the Board API (`company delete`), removes their disk directories, and writes a clean latest backup under `~/.paperclip/instances/default/data/backups/`.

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
> Note: `customize/paperclip` builds a lean image bundling only **`claude`** and **`agy`** CLIs (to add `codex`, `gemini`, or `opencode` later, restore them in `Dockerfile`).
> It also pre-installs `unzip`, `ffmpeg`, Debian Trixie headless Chromium/Playwright runtime libraries + fonts, and adds `/paperclip/.bun/bin` to `PATH` (with `BUN_INSTALL=/paperclip/.bun` and `PLAYWRIGHT_BROWSERS_PATH=/paperclip/.cache/ms-playwright`) for `gstack` and `epic-infographics`. See `doc/CLOUD-VPS-SETUP-HUMYLA.md` for the full production setup and operations runbook.
- `claude`: set `ANTHROPIC_API_KEY` in `.env.prod`, configure via Apps -> Connections, or log in with OAuth (`docker compose exec -it -u node server claude login`). CLIs store login state under `HOME=/paperclip` (persistent volume).
- `agy` (Antigravity CLI): installed by the Dockerfile to `/usr/local/bin/agy` (`install.sh --dir /usr/local/bin`), runs as user `node`. Tested in the Linux container: **no keyring/dbus needed**. Running `agy -p hi` unauthenticated prints a Google OAuth URL and "paste the authorization code here" (60 s timeout), so headless/remote login = open the URL in any browser, sign in, paste the code. Do it in a TTY so the 60 s window is workable: `docker compose exec -it -u node server agy` (then paste the code). State is written under `$HOME/.gemini/antigravity-cli` = `/paperclip/.gemini/...` on the persistent volume. Not tested: completing the login with a real Google account and `agy` self-update behaviour. Fallback if headless login is not viable: switch those agents to `gemini_local` or `claude_local`.

## 7. Backup / restore / upgrade
```bash
docker/scripts/backup.sh /srv/backups     # db.sql.gz + paperclip-data.tar.gz (contains master key: keep private)
docker/scripts/restore.sh /srv/backups/paperclip-<ts>   # destructive
git pull && docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build   # upgrade; back up first
```

## 8. `agy_local` session-resume CWD investigation
Symptom: after `file-sync/runs/<old-run-id>/live` is deleted between heartbeats, a resumed agy conversation's `run_command` fails with "no such directory".
Findings (code read only, not reproduced): `execute.ts` already refuses resume when the saved `sessionParams.cwd` differs from the current execution cwd (lines ~403-422), and `ensureAbsoluteDirectory(cwd, {createIfMissing:true})` recreates the cwd (not reproduced; no code change made). So the failure occurs when agy resumes a conversation whose *internally stored* workspace is the removed directory (agy keeps its own conversation state, outside Paperclip's check, and the new cwd is a different path). No safe minimal fix was applied. Recommendation: when a resume is requested and the saved cwd no longer exists on disk, start a fresh conversation (treat missing saved cwd as non-resumable) - follow-up task with a reproduction test.

## Verification results
- `docker build -t paperclip-poc .` : OK (no lockfile/workspace errors; ~35 min cold on arm64).
- Versions in image (as `node`): claude 2.1.332, codex-cli 0.172.0, gemini 0.71.1, opencode 1.19.6, agy 1.5.20 (`/usr/local/bin/agy`, `HOME=/paperclip`).
- Compose smoke: db healthy, `/api/health` status ok via Caddy, UI 200, first-admin signup + invite accept -> `bootstrapStatus: ready`, session + state survive `restart`.
- Backup + restore scripts: round trip OK (server healthy, bootstrap `ready` afterwards).
- `migrate-rewrite-paths.sql`: on a throwaway postgres:17 container, dry-run changed nothing and listed affected columns; `--apply` rewrote `/Users/x/.paperclip/...` -> `/paperclip/...` in text + jsonb; paths outside `.paperclip` untouched. `.sh` guards refuse port 54329, localhost DB `paperclip`, and mismatched `--confirm-db`.
