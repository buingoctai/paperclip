# Sổ tay Setup & Vận hành Cloud Paperclip (`https://humyla.com`)

> [!NOTE]
> **Mục đích tài liệu:** Ghi chép đầy đủ toàn bộ quá trình đã thực hiện để đưa Paperclip lên Cloud VPS (`https://humyla.com`), tách biệt rõ môi trường **Local Paperclip (Mac)** dùng để dev chính Paperclip và **Cloud Paperclip (VPS)** dùng cho các dự án khác, kèm đầy đủ lệnh vận hành (`Backup`, `Restore`, `Update`) sau này.

---

## 1. Tổng quan & Mô hình vận hành (Local vs. Cloud)

Sau khi hoàn tất Phase 1, hệ thống của bạn hoạt động theo mô hình **2 môi trường tách biệt 100%**:

| Tiêu chí | Local Paperclip (máy Mac) | Cloud Paperclip (`https://humyla.com`) |
|---|---|---|
| **Mục đích sử dụng chính** | **Dev chính cho Paperclip** (code, test tính năng, sửa bug của bản thân Paperclip) | **Chạy 24/7 cho tất cả các project khác** & 2 tổ chức hiện tại |
| **Nhánh Git nguồn (`Source of Truth`)** | Nhánh `customize/paperclip` (giữ `master` sạch để sync upstream `paperclipai/paperclip`) | Deploy trực tiếp từ nhánh `customize/paperclip` (`github.com/buingoctai/paperclip`) |
| **Chế độ chạy & Auth** | `local_trusted` (`local-board`, không cần mật khẩu) | `authenticated` + `public` (HTTPS qua Caddy, đăng nhập email/password, đã khoá đăng ký mới `PAPERCLIP_AUTH_DISABLE_SIGN_UP=true`) |
| **Dữ liệu & Tài khoản Admin** | Tách biệt hoàn toàn (DB & `~/.paperclip` trên Mac) | Tách biệt hoàn toàn (DB Postgres 17 & volume `/paperclip` trên VPS) |
| **Tổ chức trên Cloud** | — | **`Great Family Group`** (`GRE` · `b52dad92-797b-4fee-86f4-d68f20c7f719`) & **`Great Country Group`** (`GREA` · `a85acee7-acde-4977-a71f-c0bf055a8205`) |

### Bảng thông số hạ tầng thực tế

| Thành phần | Thông số thực tế |
|---|---|
| **VPS** | Hetzner Cloud **`CPX22`** · Location: **Falkenstein (`fsn1`)** · OS: **Ubuntu 24.04 LTS** |
| **Tài nguyên VPS** | `2 vCPU` · `4 GB RAM` + **`4 GB Swap`** · `80 GB SSD` · IPv4: **`46.224.101.44`** |
| **Domain & DNS** | **`humyla.com`** trên Cloudflare · Bản ghi `A` → `46.224.101.44` · Trạng thái: **`DNS only`** (đám mây xám) |
| **Docker Stack (`~/paperclip/docker/docker-compose.prod.yml`)** | 3 container: **`db`** (`postgres:17-alpine`), **`server`** (Paperclip + `claude`, `HOME=/paperclip`), **`caddy`** (`caddy:2-alpine`, Auto-HTTPS Let's Encrypt + WebSocket proxy) |
| **Các commit nền tảng trên `customize/paperclip`** | Cloud PoC (`1edc624f6` / `53b7678cb`), Polyfill `crypto.randomUUID()` trên HTTP (`44e6149d2`), Dockerfile rút gọn chỉ còn CLI `claude`, và bản tối ưu `Dockerfile` cài sẵn `unzip`, `ffmpeg`, thư viện nền + fonts Chromium/Playwright (Debian Trixie), `BUN_INSTALL=/paperclip/.bun`, `PLAYWRIGHT_BROWSERS_PATH=/paperclip/.cache/ms-playwright` & `/paperclip/.bun/bin` trong `PATH` (không cần cài lại gói OS khi rebuild) |

### Sơ đồ kiến trúc & luồng phát triển

```mermaid
flowchart LR
  MacDev["Mac Local (Dev Paperclip trên nhánh customize/paperclip)"] -->|"git push"| GitHub["GitHub (buingoctai/paperclip)"]
  GitHub -->|"git pull và docker compose build"| VPSServer["Paperclip Server (claude CLI)"]
  User["Người dùng (Mac hoặc Điện thoại)"] -->|"HTTPS 443"| CF["Cloudflare DNS (humyla.com DNS only)"]
  CF -->|"46.224.101.44"| Caddy["Caddy 2 (Auto-HTTPS Let's Encrypt)"]
  Caddy -->|"Proxy HTTP và WebSocket"| VPSServer
  VPSServer -->|"Dữ liệu orgs và session CLI"| Vol["Volume /paperclip (Skills, Secrets, Auth)"]
  VPSServer -->|"SQL"| PG["Postgres 17 (db)"]
  PG -->|"Cron 03:00 UTC"| Backups["Thư mục /srv/backups (db.sql.gz và paperclip-data.tar.gz)"]
  Vol -->|"Cron 03:00 UTC"| Backups
```

---

## 2. Phần 0 — Local Smoke Stack trên máy Mac (dùng khi test bản Cloud ở local)

Khi dev các tính năng liên quan đến Docker/Cloud trên máy Mac, có thể bật bộ 3 container thử nghiệm tại `http://paperclip.localtest.me:8080` (tách biệt hoàn toàn với Paperclip local đang chạy và dữ liệu thật):

1. Tạo file `.env.prod` cho chế độ smoke local tại `/Users/taibui/Documents/Projects/paperclip/docker`:

```bash
cd /Users/taibui/Documents/Projects/paperclip/docker
cat > .env.prod <<EOF
PAPERCLIP_DOMAIN=paperclip.localtest.me
PAPERCLIP_PUBLIC_URL=http://paperclip.localtest.me:8080
POSTGRES_USER=paperclip
POSTGRES_DB=paperclip
POSTGRES_PASSWORD=$(openssl rand -hex 32)
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=$(openssl rand -hex 32)
PAPERCLIP_AUTH_DISABLE_SIGN_UP=false
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
EOF
chmod 600 .env.prod
```

2. Build, khởi động, kiểm tra `/api/health` và lấy link Admin bootstrap:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.prod.local-smoke.yml up -d --build
curl -fsS http://paperclip.localtest.me:8080/api/health
COMPOSE_EXTRA=docker-compose.prod.local-smoke.yml ./scripts/bootstrap-ceo.sh
```

> [!NOTE]
> Do `http://paperclip.localtest.me:8080` chạy HTTP thường (không phải HTTPS Secure Context), nhánh `customize/paperclip` đã tích hợp polyfill `installCryptoRandomUuidPolyfill()` trong `ui/src/lib/uuid.ts` và `ui/src/main.tsx` (commit `44e6149d2`) để bước Onboarding tạo agent không bị lỗi `crypto.randomUUID()`.

3. Dọn sạch container và volume test sau khi thử xong:

```bash
cd /Users/taibui/Documents/Projects/paperclip/docker
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.prod.local-smoke.yml down -v
```

---

## 3. Phần 1 — SSH Key, Hetzner VPS & Cloudflare DNS

### 3.1 SSH Key trên máy Mac
Máy Mac sử dụng cặp SSH key chuẩn `~/.ssh/id_ed25519` / `~/.ssh/id_ed25519.pub` (chỉ copy `.pub` dán lên Hetzner, tuyệt đối giữ kín file private `id_ed25519`):

```bash
pbcopy < ~/.ssh/id_ed25519.pub
```

### 3.2 Khởi tạo VPS trên Hetzner Cloud
- **Location:** `Falkenstein`
- **Image:** `Ubuntu 24.04`
- **Type:** `CPX22` (`2 vCPU · 4 GB RAM · 80 GB SSD`) · **Networking:** `Public IPv4` (`46.224.101.44`)
- **SSH keys:** gắn `~/.ssh/id_ed25519.pub` · **Backups:** tắt (dùng script backup riêng của Paperclip)
- Kiểm tra đăng nhập SSH từ Mac:

```bash
ssh root@46.224.101.44
```

### 3.3 Trỏ DNS trên Cloudflare
- Tạo đúng **1 bản ghi `A`** cho tên miền gốc **`humyla.com`**:
  - **Type:** `A`
  - **Name:** `humyla.com` (hoặc `@`)
  - **IPv4 address:** `46.224.101.44`
  - **Proxy status:** **Đám mây xám (`DNS only`)** — bắt buộc để Caddy xin chứng chỉ HTTPS Let's Encrypt; bỏ qua các khuyến nghị bật proxy (`Proxying is required...`), `www`, và email `MX`/`SPF`.
- Xác minh DNS từ Mac:

```bash
dig +short humyla.com
dig +short AAAA humyla.com
```
*(Lệnh đầu trả về `46.224.101.44`, lệnh sau trống là đạt.)*

---

## 4. Phần 2 — Cấu hình VPS, Swap, Docker & Deploy `https://humyla.com`

Chạy toàn bộ các lệnh dưới đây **bên trong VPS** (`ssh root@46.224.101.44`):

### 4.1 Tạo 4 GB Swap, mở tường lửa UFW & cài Docker
*(Bắt buộc tạo 4 GB Swap cho VPS `CPX22` 4 GB RAM để không bị tràn bộ nhớ khi build Docker image.)*

```bash
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -h

ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
curl -fsSL https://get.docker.com | sh
docker compose version
```

### 4.2 Clone nhánh `customize/paperclip` & tạo `.env.prod`

```bash
git clone -b customize/paperclip https://github.com/buingoctai/paperclip.git
cd ~/paperclip/docker

DOMAIN="humyla.com"
cat > .env.prod <<EOF
PAPERCLIP_DOMAIN=${DOMAIN}
PAPERCLIP_PUBLIC_URL=https://${DOMAIN}
POSTGRES_USER=paperclip
POSTGRES_DB=paperclip
POSTGRES_PASSWORD=$(openssl rand -hex 32)
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=$(openssl rand -hex 32)
PAPERCLIP_AUTH_DISABLE_SIGN_UP=false
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
EOF
chmod 600 .env.prod
```

> [!TIP]
> Giữ **`ANTHROPIC_API_KEY=` để trống** nếu muốn dùng gói **Claude Pro / Max Subscription** qua OAuth thay vì trả tiền theo API token.

### 4.3 Build & khởi động Production Stack (Auto-HTTPS)

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
curl -fsS https://humyla.com/api/health
```

---

## 5. Phần 3 — Migrate 2 Org Local lên Cloud & Khoá đăng ký người lạ

### 5.1 Kiểm tra / lọc org trên máy Mac (chỉ giữ 2 org)
Nếu trên local từng có nhiều org cần dọn bớt, chạy script lọc Board-only (trước khi chạy cần Paperclip local đang mở):

```bash
cd /Users/taibui/Documents/Projects/paperclip
./docker/scripts/prune-local-orgs.sh --keep "Great Family Group" --keep "Great Country Group" --dry-run
./docker/scripts/prune-local-orgs.sh --keep "Great Family Group" --keep "Great Country Group" --apply
```

### 5.2 Backup DB local, đóng gói đúng 2 org & gửi lên VPS
Chạy trên **Terminal máy Mac** (bỏ qua `data/backups` và không copy `config.json` của macOS; chỉ đóng gói đúng 2 thư mục org `a85acee7-...` và `b52dad92-...`):

```bash
cd /Users/taibui/Documents/Projects/paperclip
node cli/node_modules/tsx/dist/cli.mjs cli/src/index.ts db:backup

LATEST_SQL=$(ls -t ~/.paperclip/instances/default/data/backups/paperclip-*.sql.gz | head -n 1)
echo "File DB mới nhất: $LATEST_SQL"

TAR_ITEMS=()
for p in data skills secrets companies/a85acee7-acde-4977-a71f-c0bf055a8205 companies/b52dad92-797b-4fee-86f4-d68f20c7f719; do
  [ -e "$HOME/.paperclip/instances/default/$p" ] && TAR_ITEMS+=("$p")
done

tar -C ~/.paperclip/instances/default --exclude='data/backups' -czf ~/paperclip-local-files.tar.gz "${TAR_ITEMS[@]}"
ls -lh "$LATEST_SQL" ~/paperclip-local-files.tar.gz

scp "$LATEST_SQL" root@46.224.101.44:/root/paperclip-local-db.sql.gz
scp ~/paperclip-local-files.tar.gz root@46.224.101.44:/root/paperclip-local-files.tar.gz
```

### 5.3 Nạp DB & files vào Docker trên VPS
Chạy trên **Terminal VPS** (`ssh root@46.224.101.44`):

```bash
cd ~/paperclip/docker
set -a; . ./.env.prod; set +a

docker compose --env-file .env.prod -f docker-compose.prod.yml stop server

docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T db \
  psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$POSTGRES_DB\" OWNER \"$POSTGRES_USER\""

gunzip -c /root/paperclip-local-db.sql.gz | \
  docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T db \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q

docker compose --env-file .env.prod -f docker-compose.prod.yml run --rm --no-deps -T -u root --entrypoint sh server \
  -c 'mkdir -p /paperclip/instances/default && tar -C /paperclip/instances/default -xzf - && chown -R node:node /paperclip' \
  < /root/paperclip-local-files.tar.gz
```

### 5.4 Đổi đường dẫn macOS (`/Users/taibui/.paperclip` → `/paperclip`) trong DB Cloud

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T -e PGOPTIONS="-c rw.apply=off" db \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -v ON_ERROR_STOP=1 -f - < ./scripts/migrate-rewrite-paths.sql

docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T -e PGOPTIONS="-c rw.apply=on" db \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -v ON_ERROR_STOP=1 -f - < ./scripts/migrate-rewrite-paths.sql
```

### 5.5 Bật server, Claim Board Ownership, khoá đăng ký & dọn file tạm

```bash
sed -i 's/^PAPERCLIP_AUTH_DISABLE_SIGN_UP=true/PAPERCLIP_AUTH_DISABLE_SIGN_UP=false/' .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

> [!WARNING]
> **Lưu ý quan trọng khi migrate DB từ local:**
> Vì DB đã có sẵn user `local-board`, chạy `./scripts/bootstrap-ceo.sh` sẽ báo `Instance already has an admin user. Use --force...`. **KHÔNG dùng `--force`** — phải lấy đường link **`/board-claim/<token>`** từ log server để đăng ký tài khoản Admin mới và chuyển quyền `owner` của cả 2 công ty từ `local-board` sang tài khoản Cloud của bạn.

1. Lấy link `/board-claim/...` và mở trên trình duyệt để tạo tài khoản Admin & bấm **Claim Board Ownership**:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml logs server | grep -oE 'https?://[^ ]*/board-claim/[^ ]+' | tail -n 1 | sed 's|http://[^/]*|https://humyla.com|'
```

2. **Khoá ngay cổng đăng ký người lạ** sau khi vào `https://humyla.com` thấy đủ 2 org:

```bash
sed -i 's/^PAPERCLIP_AUTH_DISABLE_SIGN_UP=false/PAPERCLIP_AUTH_DISABLE_SIGN_UP=true/' .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T server printenv PAPERCLIP_AUTH_DISABLE_SIGN_UP
```
*(In ra `true` là đã khoá chặt.)*

3. **Dọn file tạm chứa dữ liệu & master key:**
   - Trên VPS: `rm -f /root/paperclip-local-db.sql.gz /root/paperclip-local-files.tar.gz`
   - Trên Mac: `rm -f ~/paperclip-local-files.tar.gz`

---

## 6. Phần 4 — Đăng nhập AI CLI (`claude`) bằng Subscription trên VPS

Thông tin đăng nhập được lưu bền vững trong volume `/paperclip` (`/paperclip/.claude`), không bị mất khi restart hoặc nâng cấp container. Chạy tại `~/paperclip/docker` trên VPS (`ssh root@46.224.101.44`):

### 6.1 Đăng nhập `claude` (Claude Pro / Max Subscription)

```bash
cd ~/paperclip/docker
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -it -u node server claude auth login
```
*(Mở link trên trình duyệt Mac → Authorize → dán code lại vào Terminal VPS → kiểm tra:)*
```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T -u node server claude auth status
```


### 6.3 Đăng nhập Subscription ngay trên giao diện web (Managed AI Connection)

Mặc định, nút **Connect → Subscription** bị tắt trên bản public. Để bật, trong `~/paperclip/docker/.env.prod` thêm dòng:

```
PAPERCLIP_TRUSTED_MCP_RUNTIME_HOST=docker-server
```
Sau đó `docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build`, rồi kiểm tra `curl -s https://humyla.com/api/health` có `"localAiLoginSupported":true`. Harness **Google Antigravity** dùng kết nối **Google**, Claude dùng kết nối **Anthropic**. (Adapter `Agy CLI` / `agy_local` đã được gỡ hoàn toàn — xem 6.4.)

### 6.4 Google Antigravity Subscription runtime

Adapter `Agy CLI` (`agy_local`) đã bị gỡ hoàn toàn. Harness Google là **Google Antigravity** (`antigravity_runtime`), cần runtime `agy_acp_server.par` v1.5.2 (`1.5.2-paperclip.2`) đã được pin và patch sẵn.

**Bước 1 — Cài đặt runtime** (idempotent, chạy lại an toàn; lỗi sẽ thoát mã khác 0):

- Máy Mac local (cùng user chạy Paperclip):
  ```bash
  cd <repo>
  docker/scripts/setup-antigravity-runtime.sh --local
  ```
- VPS `humyla.com` (cài vào volume `paperclip-data`, đường dẫn `/paperclip/.paperclip/runtimes/antigravity/...`, nên không mất khi build lại image và không làm phình image trên CPX22 4 GB RAM / 80 GB đĩa):
  ```bash
  cd ~/paperclip
  docker/scripts/setup-antigravity-runtime.sh
  ```
  Kết quả cần thấy: `Verified Google Antigravity 1.5.2 (...), 1.5.2-paperclip.2` và `OK: Google Antigravity runtime is installed and verified.`

**Bước 2 — Đăng nhập Google Subscription trên `https://humyla.com`:** mở sẵn trình duyệt trên Mac với đúng tài khoản Google → vào cấu hình agent / AI Connections → chọn **Google** → **Subscription** → **Connect**. Trình duyệt mở trang đăng nhập Google; sau khi Allow, trình duyệt chuyển về `http://127.0.0.1:...` (trang sẽ báo không kết nối được — bình thường). **Copy toàn bộ URL redirect `http://127.0.0.1:...` đó và dán lại vào ô trên giao diện humyla.com**, rồi xác nhận. Nếu báo `runtime_unavailable` nghĩa là Bước 1 chưa chạy/chưa thành công.

**Lưu ý:**
- Chế độ chạy là `per_turn` (mỗi lượt khởi động một phiên mới).
- Agent chạy trong môi trường host của Paperclip (không phải sandbox riêng) — cần bước 1 được cài ở đúng user chạy Paperclip.
- Bản Docker self-hosted không build remote provider pack (~2.5 GB), nên `docker/docker-compose.prod.yml` mặc định để trống `PAPERCLIP_RUNNER_REMOTE_PROVIDER_PACK_PATH` và `paperclip-runner` tự động fallback sang `/paperclip/.paperclip/runtimes/antigravity/...` ngay cả khi `/opt/paperclip-runner/provider-pack` tồn tại nhưng rỗng. Nếu trước đó từng tạo file tạm `~/paperclip/docker/docker-compose.antigravity-fix.yml`, bạn có thể xoá (`rm -f ~/paperclip/docker/docker-compose.antigravity-fix.yml`) sau khi `git pull origin customize/paperclip` và rebuild.

---

## 7. Phần 5 — Cài đặt & Đồng bộ Skills trên Cloud (0 copy từ local)

1. **Nhóm `paperclip*` & `para-memory-files`:** Có sẵn dưới dạng **Paperclip Bundled Skills** trong Postgres snapshot (vào `https://humyla.com` → **Skills → Bundled → Paperclip Core** → bấm **+ Add to agent** cho các agent còn thiếu).
2. **Thư viện hệ thống trong container (`unzip`, `ffmpeg`, thư viện nền + fonts Chromium/Playwright & `bun` `PATH`):**
   - Đã được **tích hợp sẵn trong `Dockerfile`** trên nhánh `customize/paperclip` (`unzip`, `ffmpeg`, 21 thư viện runtime headless Chromium Debian Trixie + 5 gói fonts, cùng `BUN_INSTALL=/paperclip/.bun`, `PLAYWRIGHT_BROWSERS_PATH=/paperclip/.cache/ms-playwright`, và `PATH="/paperclip/.bun/bin:$PATH"`).
   - *(Chỉ cần chạy tay bằng `apt-get` một lần duy nhất cho container đang chạy từ image build trước khi cập nhật `Dockerfile`; từ lần `docker compose up -d --build` tiếp theo mọi gói OS và `PATH` cho `bun` đã có sẵn tự động.)*
3. **Cài `gstack` (`https://github.com/garrytan/gstack`) cho `claude`:**
   - Cài `bun` vào `/paperclip/.bun`, clone `gstack` vào `/paperclip/.claude/skills/gstack`.
   - Chạy `./setup --host claude --no-prefix --no-plan-tune-hooks`.
4. **Cài `epic-infographics` (`https://github.com/OrRon/EpicInfographics`):**
   - Clone vào `/paperclip/.claude/skills/epic-infographics`.
   - Cài `playwright` + Chromium (`PLAYWRIGHT_BROWSERS_PATH=/paperclip/.cache/ms-playwright`) vào volume `/paperclip`.

> [!IMPORTANT]
> **Tính bền vững khi nâng cấp container:**
> Toàn bộ `gstack`, `epic-infographics`, `bun` (`/paperclip/.bun`) và Chromium (`/paperclip/.cache/ms-playwright`) nằm trong volume **`/paperclip`**, nên restart container hay reboot VPS **không bị mất**. Đồng thời `unzip`, `ffmpeg`, các thư viện OS Debian Trixie của Chromium/Playwright, `BUN_INSTALL=/paperclip/.bun`, `PATH="/paperclip/.bun/bin:$PATH"`, và `PLAYWRIGHT_BROWSERS_PATH=/paperclip/.cache/ms-playwright` đã được **bake trực tiếp vào `Dockerfile` trên nhánh `customize/paperclip`**, nên các lần nâng cấp sau này qua `docker compose ... up -d --build` sẽ giữ nguyên vẹn cả phần skills trên volume lẫn thư viện OS mà **không cần chạy lại `apt-get` hay tạo symlink `/usr/local/bin/bun` thủ công**.

---

## 8. Phần 6 — Kiểm thử thực tế, Workspace GitHub & Tự động Backup

### 8.1 Kiểm thử chạy thật & cấu hình Workspace Project trên Cloud
- Đã kiểm tra trên `https://humyla.com` đủ 2 org (`Great Family Group`, `Great Country Group`), bundled skills và agent `claude_local`.
- **Workspace cho Project phần mềm trên Cloud:** Các đường dẫn code ngoài `.paperclip` trên Mac (như `/Users/taibui/Documents/Projects/...`) không tồn tại trên VPS. Với project code nào muốn chạy trên Cloud, vào **Project → Settings / Workspaces** trên `https://humyla.com` để gắn **URL GitHub repo**.
- **Lưu ý dùng song song 2 môi trường:**
  - Dùng **Local Paperclip (Mac)** để dev chính **Paperclip**.
  - Dùng **Cloud Paperclip (`https://humyla.com`)** cho **các project khác** (bookmark trên Mac & điện thoại để sử dụng 24/7).

### 8.2 Chạy Backup mốc chuẩn & cài Auto-Backup hằng ngày (03:00 UTC)
Chạy trên **Terminal VPS** (`ssh root@46.224.101.44`):

```bash
cd ~/paperclip/docker
./scripts/backup.sh /srv/backups
ls -lh /srv/backups
```

Cài cron chạy mỗi ngày lúc **03:00 sáng (UTC)**. `backup.sh` tự giữ đúng số bản mới nhất theo `BACKUP_KEEP_COUNT` (mặc định **1**) và chỉ xoá bản cũ **sau khi** bản mới đã ghi & kiểm tra (`gzip -t`) thành công, nên cron không cần lệnh `find ... -mtime +7` nữa:

```bash
(crontab -l 2>/dev/null | grep -v '/root/paperclip/docker/scripts/backup.sh'; echo '0 3 * * * PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin /root/paperclip/docker/scripts/backup.sh /srv/backups >> /var/log/paperclip-backup.log 2>&1') | crontab -
crontab -l
```

Biến môi trường của `backup.sh`:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `BACKUP_KEEP_COUNT` | `1` | Số thư mục `paperclip-*` mới nhất được giữ lại. `0` = không tự xoá. Giá trị không phải số nguyên không âm sẽ báo lỗi ngay. |
| `BACKUP_INCLUDE_CACHES` | `0` | `1` = nén toàn bộ `/paperclip` (dùng cho dump khẩn cấp/forensic). Mặc định loại trừ runtime/cache tải lại được (`.paperclip/runtimes`, `.cache`, `.npm`, `.pnpm-store`, `instances/*/runtime`, `logs`, `data/run-logs`, `data/backups`, `file-sync/runs`, `node_modules`, `.claude/{debug,cache,todos,...}`). Vẫn giữ `secrets`, `config.json`, `data/storage`, `companies`, `skills`, `.claude/.credentials.json`. |

Sau khi restore, runtime bị loại trừ (ví dụ Antigravity) có thể cài lại bằng `./scripts/setup-antigravity-runtime.sh`.

> [!NOTE]
> **`CLAUDE_CODE_FULL_SIGN_IN_LINK`** (mặc định `1` trong `docker-compose.prod.yml`): Claude Code `2.1.332+` mặc định in URL đăng nhập rút gọn (`https://claude.ai/oauth/authorize?<token>`). Biến này yêu cầu CLI in URL OAuth đầy đủ; parser của Paperclip cũng đã hỗ trợ cả dạng rút gọn. Container VPS hiện có chỉ cần `docker compose up -d` để nhận biến.

> [!CAUTION]
> Thư mục `/srv/backups/paperclip-<timestamp>/` gồm `db.sql.gz` và `paperclip-data.tar.gz` (chứa **secrets master key** và session đăng nhập `claude`). Luôn giữ kín thư mục này (quyền file `chmod 600`).

---

## 9. Phần 7 — 2 Lệnh vận hành sau này khi cần

Mọi lệnh dưới đây đều chạy trong `~/paperclip/docker` trên VPS (`ssh root@46.224.101.44`):

### Lệnh 1 — Khôi phục (Restore) từ bản backup

```bash
cd ~/paperclip/docker
./scripts/restore.sh /srv/backups/paperclip-<timestamp>
```
*(Thao tác này sẽ thay thế toàn bộ database và volume `/paperclip` hiện tại bằng đúng bản backup đã chọn; script sẽ yêu cầu gõ `yes` để xác nhận.)*

### Lệnh 2 — Cập nhật phiên bản mới từ nhánh `customize/paperclip`

Quy trình chuẩn cho mô hình làm việc của bạn (**Dev trên Local Paperclip → Đẩy lên Cloud**):
1. Phát triển và kiểm thử tính năng mới của Paperclip trên **máy Mac (Local Paperclip)** tại nhánh **`customize/paperclip`**.
2. Commit và `git push origin customize/paperclip` lên GitHub.
3. SSH vào VPS và chạy khối lệnh **Backup → Pull → Rebuild** sau:

```bash
cd ~/paperclip/docker && ./scripts/backup.sh /srv/backups
cd ~/paperclip && git pull origin customize/paperclip
cd ~/paperclip/docker && docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```
*(Do `unzip`, `ffmpeg`, các thư viện OS của Chromium/Playwright và biến `PATH` cho `bun` đều đã được tích hợp sẵn trong `Dockerfile` trên `customize/paperclip`, bạn chỉ cần chạy đúng 3 dòng trên khi cập nhật VPS — không phải cài tay lại bất kỳ gói OS nào sau khi rebuild.)*
