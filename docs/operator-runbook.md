# Flash Arcade — Operator Runbook

Complete guide for running Flash Arcade locally, provisioning external **Title** assets and **Client Runtimes**, building the **Desktop Launcher**, deploying to production with Docker Compose + Caddy wildcard TLS, and maintaining backups.

---

## 1. One-Command Local Development Stack

```bash
pnpm install
pnpm build
pnpm dev:arcade
```

### Useful Flags
- `pnpm dev:arcade` — starts portable PostgreSQL 17 (`127.0.0.1:55432`), runs SQL migrations, seeds dev accounts, starts Core API (`:4000`), Dev Edge Proxy (`:8080`), and all locally ready **Title** backends.
- `node infra/scripts/dev-arcade.mjs --all-titles` — starts all 10 **Title** servers simultaneously on `:5050`–`:5059`.
- `node infra/scripts/dev-arcade.mjs --titles empires-and-allies,wild-ones` — boots only the chosen slugs.
- `node infra/scripts/dev-arcade.mjs --memory-db` — runs without PostgreSQL for quick stateless smoke tests.

### Default Local Endpoints & Seeded Accounts
- **Web Hub (via Edge Proxy):** `http://localhost:8080/`
- **Core API (internal):** `http://127.0.0.1:4000`
- **Desktop Launcher UI (optional):** `pnpm dev:launcher` (`http://127.0.0.1:1420/`, connect to `http://localhost:8080`)
- **Seeded Admin:** `arcade_admin` / `AdminPassword123!` (`admin@gmail.com`)
- **Seeded Player:** `player_one` / `Password123!` (`playerone@gmail.com`)
- **Local Persistent Data Root:** `~/.flash-arcade/` (`core-pg/`, `assets/`, and per-**Title** save directories)

---

## 2. External Asset & Runtime Provisioning (ADR 0003)

Copyrighted SWFs, Archive.org FarmVille WARCs, and native Flash/AIR binaries are strictly prohibited from Git (`pnpm validate:titles` enforces zero prohibited files repo-wide). All external assets live outside Git under `~/.flash-arcade/assets/<slug>/` locally (or `/srv/flash-arcade/assets/<slug>/` + Cloudflare R2 in production).

### One-Command Provisioning & Verification Flow

```bash
# 1. Inspect missing vs staged vs SHA-256 verified files across all 10 Titles
pnpm assets:status

# 2. Provision from a local folder, .zip, or .tar.gz archive (rejects tampered files on pinned SHA-256)
pnpm assets:provision <slug|all> --from /path/to/archive-or-folder

# 3. Optional: pin SHA-256 hashes of freshly provisioned single-file assets into assets.manifest.json
node infra/scripts/sync-assets.mjs --provision <slug> --from /path/to/archive --lock-hashes

# 4. Strict verification (exits non-zero if any required file is missing or fails SHA-256)
pnpm assets:verify

# 5. Upload staged assets to Cloudflare R2 (requires R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)
node infra/scripts/sync-assets.mjs --upload-r2 <slug|all>

# 6. Pull assets from FA_ASSET_CDN_BASE_URL onto a fresh production host
node infra/scripts/sync-assets.mjs --download <slug|all>
```

### Complete Per-Title External Asset Checklist

| Title (`slug`) | Delivery / Runtime | Required External Files (`assets.manifest.json`) | Pinned SHA-256 Hashes (Verified by `sync-assets.mjs`) |
| --- | --- | --- | --- |
| **Empires & Allies** (`empires-and-allies`) | `Web` (`Ruffle WASM`) & `Desktop` (`Flash 32`) | `assets/ZGame.109338_ruffle.swf`, `assets/ZGame.109338_tracer2.swf`, `templates/js/ruffle/`, `assets/29oct2012/`, `assets/sol_assets_octdict/assets/` | `ZGame.109338_ruffle.swf`: `e240a8633867743cd031b06b33032aaf474dbcd79697acb8b4a28035c30ce7f5`<br>`ZGame.109338_tracer2.swf`: `e5b4f8ac384b9a51f604d3df897b14c1699ae190e72e0e3a056aa2f3a1b21ef8` |
| **Wild Ones** (`wild-ones`) | `Web` (`Ruffle WASM` + WS-to-TCP) | `gamewo-v26.swf`, `assets/json/`, `images/`, `assets/`, `ruffle/` *(optional: `legacy/`)* | `gamewo-v26.swf`: `c3c479bc0c64086bec4a060379455ab530fda646e46fa4815261110d86f25731` (`1,724,900` bytes) |
| **Pet Society** (`pet-society`) | `Desktop` (`Flash 32` PPAPI) | `static/loader.swf`, `static/res/iEZxrLoUmL`, `static/res/sdUOjb0FwR`, `static/res/`, `static/assets/`, plus verified XML catalogs `YMtWIOks1W`, `A5Ktfpl8gu`, `nioCoUxmRd` | `YMtWIOks1W`: `c5a81397eb3a06c63ba75add42cc1ef358dd87b5627aa377cf98d4bfb8954be9`<br>`A5Ktfpl8gu`: `22c3d8907e4714d29c17cd1af926b0f19f96995ad63267d943a0bc080705a23e`<br>`nioCoUxmRd`: `b085d49a31b2a2d89efb269aaa76906fb6cc699f5121c8c0252937bde74bbf39` |
| **Social Empires** (`social-empires`) | `Desktop` (`Flash 32` PPAPI) | `assets/flash/SELoader.swf`, `assets/flash/SocialEmpires0926bsec.swf`, `socialpoint.tar.gz` *(optional: `fallback.tar.gz`)* | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Social Wars** (`social-wars`) | `Desktop` (`Flash 32` PPAPI) | `flash/SWLoader.swf`, `flash/Basesec_1.5.4.swf`, `packs/graphics.tar.gz`, `packs/resources.tar.gz` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **FarmVille** (`farmville`) | `Desktop` (`Flash 32` PPAPI) | `patched/FV_Preloader_mod.swf`, `embeds/Flash/v855097-855094/FarmGame.swf`, `xml/`, `assethash/v9/assethash.master.amf.gz`, `img/`, and 4 Archive.org WARC packs (`warc/urls-bluepload.unstable.life-farmvilleassets.txt-shallow-20201225-045045-5762m-00000..00003.warc.gz`, ~17 GB total) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Backyard Monsters** (`backyard-monsters`) | `Desktop` (`Flash 32` Projector) | `gameloader.swf`, `bymr-4be7fb2.swf`, `static.tar.gz`, `runtimes/flash-projector/flashplayer_32_sa.exe`, `runtimes/flash-projector/input-wrapper.exe` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Restaurant City** (`restaurant-city`) | `Web` (`Dippys/ruffle` WASM) & `Desktop` (`Flash 32`) | `public/swf/game.swf` *(rebuilt for `FA_DOMAIN` via `titles/restaurant-city/patches/client.mjs`)*, 9 asset SWFs (`game_asset.swf`, `avatar_asset.swf`, `indoor_asset.swf`, `outdoor_asset.swf`, `perk_asset.swf`, `ingredient_asset.swf`, `sound_asset.swf`, plus 2 additional SWFs), `public/data/`, `public/ruffle/` (`Dippys/ruffle` `286e51ccba9febfbd17e89d8c137f880fd292583`) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Millionaire City** (`millionaire-city`) | `Desktop` (`Flash 32` PPAPI + `/_fb_shim/`) | `client/Dollars.private.swf`, `mcity/0.501/Datas/` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Ninja Saga** (`ninja-saga`) | `Desktop` (`Adobe AIR 51.1`) | `NSCUSTOM.exe`, `NinjaSage.swf`, `Adobe AIR/Versions/1.0/`, `META-INF/`, `AppIconsForPublish/`, `mimetype`, and 13 asset directories (`enemy/`, `skills/`, `items/`, `mission/`, `pets/`, `sounds/`, `swfpanels/`, `consumables/`, `essentials/`, `materials/`, `npcs/`, `game_data/56/`, `static/lib/`) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |

---

## 3. Desktop App (`apps/launcher`) & Bundled Android App (`apps/android`)

### Automated App Builds via GitHub Actions (`.github/workflows/build-apps.yml`)
Trigger **Build Desktop & Android Apps** manually via GitHub Actions (or push a `v*` tag) to build and checksum both native installers automatically without local MSVC or Android SDK installs:
- **`FlashArcade-Setup.exe`** (`windows-latest`, Tauri v2 NSIS installer compiled with `--features tauri-desktop`)
- **`FlashArcade.apk`** (`ubuntu-latest`, Capacitor + Gradle Android release APK)

Upload the resulting artifacts + SHA-256 checksums to Cloudflare R2 and configure `FA_DOWNLOAD_WINDOWS_URL`, `FA_DOWNLOAD_WINDOWS_SHA256`, `FA_DOWNLOAD_ANDROID_URL`, and `FA_DOWNLOAD_ANDROID_SHA256` in `.env` so the Web Hub's `/downloads` page serves live download buttons automatically via `GET /api/config/public`.

### Bundled Android App (`apps/android` — `FlashArcade.apk`)
- One unified Android APK with Flash Arcade login, Cross-Title Friends, Profile, and Arcade Floor.
- **Playable on Android (12 of 13 Titles):**
  - *Built-in Ruffle / Native HTML5 WebView (10):* **Empires & Allies**, **Social Empires**, **Social Wars**, **Pet Society**, **Restaurant City**, **Millionaire City**, **Wild Ones**, **Torque Yard** (`car-town`), **Tetris Battle**, and **Neon Nights Club**.
  - *Native HARMAN Adobe AIR companion handoff (2):* **Ninja Saga** and **Backyard Monsters** (package user-supplied SWFs via `node apps/android/air-packager/package-air-android.mjs`).
- **Locked on Android (`PC Desktop Only`, 1 Title):** **FarmVille** requires Windows Flash Player 32 PPAPI inside `FlashArcade-Setup.exe`.

### Managed Native Desktop Client Runtimes (ADR 0001, ADR 0008 & ADR 0012)
The Rust backend (`apps/launcher/src-tauri/src/runtime.rs`) validates every native **Client Runtime** binary's SHA-256 hash against the runtime manifest before launching and refuses to run unverified binaries or non-play-subdomain URLs:
- `ppapi-kiosk` — Chromium + `pepflashplayer.dll` (Flash Player 32 PPAPI) for **Social Empires**, **Social Wars**, **FarmVille**, **Pet Society**, **Millionaire City**, and Desktop fallback for **Empires & Allies** / **Restaurant City**.
- `flash-projector` — Standalone `flashplayer_32_sa.exe` + `input-wrapper.exe` for **Backyard Monsters**.
- `adobe-air` — **Adobe AIR 51.1** (`NSCUSTOM.exe` + `Adobe AIR.dll`) for **Ninja Saga**.

Inspect staged runtimes via CLI:
```bash
cargo run --manifest-path apps/launcher/src-tauri/Cargo.toml -- --check-runtimes
```

### Windows Native Build Prerequisites
`cargo check --manifest-path apps/launcher/src-tauri/Cargo.toml --tests` compiles and checks all Rust code without native MSVC linking. To link and bundle the signed Windows `.exe` / `.msi` installer (`pnpm --filter @flash-arcade/launcher tauri:build`):

1. Install **Visual Studio 2022 Build Tools** with the **Desktop development with C++** workload (`cl.exe`, `link.exe`, and Windows 10/11 SDK):
   ```powershell
   winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
   ```
2. Ensure **WebView2 Runtime** is present (pre-installed on Windows 11).
3. Run from a **Developer PowerShell for VS 2022** shell:
   ```powershell
   pnpm --filter @flash-arcade/launcher build
   cargo test --manifest-path apps/launcher/src-tauri/Cargo.toml
   pnpm --filter @flash-arcade/launcher tauri:build
   ```

---

## 4. Production Deployment (Docker Compose + Caddy Wildcard TLS)

### Step A — DNS & TLS Prerequisites
1. Point your apex/hub domain (`FA_DOMAIN`, e.g. `flasharcade.example.com`) and wildcard play subdomain (`*.play.flasharcade.example.com`) at your VPS/bare-metal host.
2. Point your asset CDN domain (`FA_ASSET_CDN_BASE_URL`, e.g. `https://assets.flasharcade.example.com`) at your Cloudflare R2 custom domain.
3. Create a scoped Cloudflare API token (`Zone:DNS:Edit` on `FA_DOMAIN`) for Caddy's DNS-01 wildcard ACME challenges (`infra/Dockerfile.caddy` builds Caddy 2.9 with `github.com/caddy-dns/cloudflare`).

### Step B — Configure Production `.env`
Copy `.env.example` to `.env` and set **every** production secret (`NODE_ENV=production` fails closed on default or short secrets and forbids `FA_TURNSTILE_SECRET_KEY=dev-bypass`):
- `FA_GATEWAY_HMAC_SECRET` (>= 32 random bytes, shared with every Title container)
- `FA_COOKIE_SECRET` (>= 32 random bytes)
- `FA_TURNSTILE_SITE_KEY` (Cloudflare Turnstile public site key served by `GET /api/config/public` to render the signup widget)
- `FA_TURNSTILE_SECRET_KEY` (Cloudflare Turnstile secret key)
- `FA_DOWNLOAD_WINDOWS_URL`, `FA_DOWNLOAD_WINDOWS_VERSION`, `FA_DOWNLOAD_WINDOWS_SHA256` (published `FlashArcade-Setup.exe` release metadata for `/downloads`)
- `FA_DOWNLOAD_ANDROID_URL`, `FA_DOWNLOAD_ANDROID_VERSION`, `FA_DOWNLOAD_ANDROID_SHA256` (published `FlashArcade.apk` release metadata for `/downloads`)
- `FA_SMTP_HOST`, `FA_SMTP_PORT`, `FA_SMTP_SECURE`, `FA_SMTP_USER`, `FA_SMTP_PASS`, `FA_SMTP_FROM`
- `POSTGRES_PASSWORD` and matching `DATABASE_URL`
- `CLOUDFLARE_API_TOKEN` and `FA_ACME_EMAIL`
- `FA_SEED_ADMIN_USERNAME`, `FA_SEED_ADMIN_EMAIL`, `FA_SEED_ADMIN_PASSWORD` (initial Admin account)
- Per-**Title** database passwords, secrets, and staged external asset paths (`FA_EA_ASSET_DIR`, `FA_FARMVILLE_ASSETS`, `FA_BYM_JWT_SECRET`, `FA_BYM_DB_PASSWORD`, `FA_PET_SOCIETY_STATIC_DIR`, `FA_RESTAURANT_CITY_DB_PASSWORD`, `FA_RESTAURANT_CITY_PUBLIC_DIR`, `FA_MILLIONAIRE_CITY_ASSETS`, `FA_WILD_ONES_ASSETS`, `FA_NINJA_SAGA_MYSQL_PASSWORD`, `FA_NINJA_SAGA_APP_KEY`).

### Step C — Start Core Stack & Per-Title Containers
Generate and run the exact standalone commands (handles per-**Title** build contexts cleanly while attaching every Title to `flash-arcade-internal`):

```bash
# View exact core + all 10 Title compose commands:
node infra/scripts/compose-merge.mjs --commands

# 1. Start core stack (PostgreSQL 17, Redis 7, Core API, Web Hub Nginx SPA, Caddy Wildcard Edge):
docker compose --env-file .env -f infra/docker-compose.yml up -d --build

# Core API runs SQL migrations (apps/api/drizzle/0001_initial.sql) automatically on boot.
# To run migrations explicitly before rolling updates:
docker compose --env-file .env -f infra/docker-compose.yml exec api node apps/api/dist/db/migrate.js

# 2. Start each Title whose external assets are provisioned (example: Empires & Allies + Wild Ones):
docker compose --env-file .env --project-directory infra -p fa-empires-and-allies -f titles/empires-and-allies/docker-compose.title.yml up -d --build
docker compose --env-file .env -p fa-wild-ones -f titles/wild-ones/docker-compose.title.yml up -d --build
```

### Step D — Security Boundary Checklist
Verify the following invariants after deployment:
1. Public `https://<slug>.play.<FA_DOMAIN>/health` and `/_fa/internal*` return `404 Not Found`.
2. Public `https://<FA_DOMAIN>/api/gateway/*` and `/api/internal/*` return `404 Not Found`.
3. No **Title** container exposes host ports (`validate:titles` rejects any `ports:` directive in `docker-compose.title.yml`).
4. All client-supplied `X-FA-*` headers are stripped at Caddy before `forward_auth` injects fresh HMAC-SHA256 signed headers.
5. `apps/api` runs with `trustProxy: true` behind Caddy so sliding-window rate limits key off real client IPs.

### Step E — Operational Procedures & Daily Off-Box Backups
- **Daily Encrypted Backups (ADR 0006):** Schedule `infra/scripts/backup-saves.sh` via cron/systemd timer with `RESTIC_REPOSITORY` (R2/S3) and `RESTIC_PASSWORD` set; it dumps Core PostgreSQL (`pg_dump -Fc`) and archives every `fa_*` Docker volume with 30-day daily retention.
- **Title Maintenance Windows:** Toggle any **Title** between `Online`, `Maintenance`, and `Offline` from the Admin Panel (`/admin`); changes persist in PostgreSQL (`title_availability_overrides`) and take effect immediately on Launch Ticket issuance.
- **Progress-Safe Admin Grants:** Submit grants from `/admin` (every attempt and outcome is permanently logged in `admin_grants`). For `reject_if_active` Titles (such as **Wild Ones**), if a Player closed their browser without disconnecting cleanly, use the Admin Panel's **Clear Stale Title Session** button (`POST /api/admin/players/:playerId/titles/:slug/revoke-session`) before submitting the grant.

---

## 5. Pushing to GitHub

After verifying a clean tree and passing all checks on `main`:

```bash
git status
git push -u origin main
```
