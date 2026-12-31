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
- `node infra/scripts/dev-arcade.mjs --all-titles` requests all 13 playable Titles. The ten Flash/AIR integrations use ports `5050`–`5059`. The three Native HTML5 games use `5062`–`5064`.
- `node infra/scripts/dev-arcade.mjs --titles empires-and-allies,wild-ones` — boots only the chosen slugs.
- `node infra/scripts/dev-arcade.mjs --memory-db` — runs without PostgreSQL for quick stateless smoke tests.

### Web Play Shell smoke test

Sign in at the Web Hub and try a Ruffle Title and a Native HTML5 Title. Both should open at `/play/:slug` in the same tab. Check that the Versus Select motion loader appears once and that Ruffle’s splash is disabled (`splashScreen: false`). The loader defaults in `apps/web/public/loading/loader-config.json` specify a 1.5-second minimum and a 12-second fallback. If every launch takes the full timeout, check the Title’s `fa:ready` message, origin and slug. Reload should issue a fresh ticket. Confirm Exit and check that the Title Session is revoked.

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
# 1. Inspect staged files and SHA-256 checks for the 10 Flash/AIR integrations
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

### Per-Title External Asset Checklist

Torque Yard (`car-town`), Tetris Battle and Neon Nights Club are clean-room Native HTML5 games. They require no external game archives. See the [Title catalog](title-catalog.md) for all 13 games.

| Title (`slug`) | Delivery / Runtime | Required External Files (`assets.manifest.json`) | Pinned SHA-256 Hashes (Verified by `sync-assets.mjs`) |
| --- | --- | --- | --- |
| **Empires & Allies** (`empires-and-allies`) | `Web` and `Android` (`Ruffle WASM`) & `Desktop` (`Flash 32`) | `assets/ZGame.109338_ruffle.swf`, `assets/ZGame.109338_tracer2.swf`, `templates/js/ruffle/`, `assets/29oct2012/`, `assets/sol_assets_octdict/assets/` | `ZGame.109338_ruffle.swf`: `e240a8633867743cd031b06b33032aaf474dbcd79697acb8b4a28035c30ce7f5`<br>`ZGame.109338_tracer2.swf`: `e5b4f8ac384b9a51f604d3df897b14c1699ae190e72e0e3a056aa2f3a1b21ef8` |
| **Wild Ones** (`wild-ones`) | `Web` and `Android` (`Ruffle WASM` + WS-to-TCP) | `gamewo-v26.swf`, `assets/json/`, `images/`, `assets/`, `ruffle/` *(optional: `legacy/`)* | `gamewo-v26.swf`: `c3c479bc0c64086bec4a060379455ab530fda646e46fa4815261110d86f25731` (`1,724,900` bytes) |
| **Pet Society** (`pet-society`) | `Web` and `Android` (Ruffle WASM), `Desktop` (`Flash 32` PPAPI) | `static/loader.swf`, `static/res/iEZxrLoUmL`, `static/res/sdUOjb0FwR`, `static/res/`, `static/assets/`, plus verified XML catalogs `YMtWIOks1W`, `A5Ktfpl8gu`, `nioCoUxmRd` | `YMtWIOks1W`: `c5a81397eb3a06c63ba75add42cc1ef358dd87b5627aa377cf98d4bfb8954be9`<br>`A5Ktfpl8gu`: `22c3d8907e4714d29c17cd1af926b0f19f96995ad63267d943a0bc080705a23e`<br>`nioCoUxmRd`: `b085d49a31b2a2d89efb269aaa76906fb6cc699f5121c8c0252937bde74bbf39` |
| **Social Empires** (`social-empires`) | `Web` and `Android` (Ruffle WASM), `Desktop` (`Flash 32` PPAPI) | `assets/flash/SELoader.swf`, `assets/flash/SocialEmpires0926bsec.swf`, `socialpoint.tar.gz` *(optional: `fallback.tar.gz`)* | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Social Wars** (`social-wars`) | `Web` and `Android` (Ruffle WASM), `Desktop` (`Flash 32` PPAPI) | `flash/SWLoader.swf`, `flash/Basesec_1.5.4.swf`, `packs/graphics.tar.gz`, `packs/resources.tar.gz` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **FarmVille** (`farmville`) | `Desktop` (`Flash 32` PPAPI) | `patched/FV_Preloader_mod.swf`, `embeds/Flash/v855097-855094/FarmGame.swf`, `xml/`, `assethash/v9/assethash.master.amf.gz`, `img/`, and 4 Archive.org WARC packs (`warc/urls-bluepload.unstable.life-farmvilleassets.txt-shallow-20201225-045045-5762m-00000..00003.warc.gz`, ~17 GB total) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Backyard Monsters** (`backyard-monsters`) | `Desktop` (`Flash 32` Projector), `Android` (AIR companion) | `gameloader.swf`, `bymr-4be7fb2.swf`, `static.tar.gz`, `runtimes/flash-projector/flashplayer_32_sa.exe`, `runtimes/flash-projector/input-wrapper.exe` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Restaurant City** (`restaurant-city`) | `Web` and `Android` (`Dippys/ruffle` WASM) & `Desktop` (`Flash 32`) | `public/swf/game.swf` *(rebuilt for `FA_DOMAIN` via `titles/restaurant-city/patches/client.mjs`)*, 9 asset SWFs (`game_asset.swf`, `avatar_asset.swf`, `indoor_asset.swf`, `outdoor_asset.swf`, `perk_asset.swf`, `ingredient_asset.swf`, `sound_asset.swf`, plus 2 additional SWFs), `public/data/`, `public/ruffle/` (`Dippys/ruffle` `286e51ccba9febfbd17e89d8c137f880fd292583`) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Millionaire City** (`millionaire-city`) | `Web` and `Android` (Ruffle WASM), `Desktop` (`Flash 32` PPAPI + `/_fb_shim/`) | `client/Dollars.private.swf`, `mcity/0.501/Datas/` | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |
| **Ninja Saga** (`ninja-saga`) | `Desktop` and `Android` (Adobe AIR 51.1 companion on Android) | `NSCUSTOM.exe`, `NinjaSage.swf`, `Adobe AIR/Versions/1.0/`, `META-INF/`, `AppIconsForPublish/`, `mimetype`, and 13 asset directories (`enemy/`, `skills/`, `items/`, `mission/`, `pets/`, `sounds/`, `swfpanels/`, `consumables/`, `essentials/`, `materials/`, `npcs/`, `game_data/56/`, `static/lib/`) | `PENDING_PROVISION` — lock with `--lock-hashes` after provisioning |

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
- In the WebView, verify the runtime badge, loading overlay and fresh ticket on Reload. Cancel Exit to keep playing or confirm to request session revocation. Signed-in players can select **Reset Game Save** on an online, playable card. Confirmation erases that game’s progress and starts a one-hour cooldown per Player and Title.

### Managed Native Desktop Client Runtimes (ADR 0001, ADR 0008 & ADR 0012)
Open **Launcher → Client Runtimes** in the Windows app. Check the executable path, installation LED, SHA-256 result and host message for each runner. Select **Refresh** after provisioning. Browser preview lists the runners without inspecting the local machine.

The native host looks under `%LOCALAPPDATA%\FlashArcade\runtimes` unless `FA_RUNTIME_ROOT` overrides it. Place `runtime-manifest.json` there or set `FA_RUNTIME_MANIFEST_PATH`. An unpinned local file can be installed without a verified checksum. If the inspector says **SHA-256 unchecked**, check the manifest path and runner entry. For a mismatch, restore the expected binary from the operator archive and refresh.

| Runner | Default executable under the runtime root | Titles |
| --- | --- | --- |
| `ppapi-kiosk` | `ppapi-kiosk/flash-arcade-ppapi.exe` | Social Empires, Social Wars, FarmVille, Pet Society, Millionaire City, Empires & Allies, Restaurant City |
| `flash-projector` | `flash-projector/flashplayer_32_sa.exe` | Backyard Monsters |
| `adobe-air` | `adobe-air/fa-air-runner.exe` | Ninja Saga |

The CLI checks file presence without loading the manifest. Set `FA_RUNTIME_ROOT` to the same directory before running it.
```bash
cargo run --manifest-path apps/launcher/src-tauri/Cargo.toml -- --check-runtimes
```

### Windows Native Build Prerequisites
`cargo check --manifest-path apps/launcher/src-tauri/Cargo.toml --tests` checks the default Rust targets and tests without MSVC linking. The native Tauri shell requires the `tauri-desktop` feature. To build the Windows installer with `pnpm --filter @flash-arcade/launcher tauri:build`, follow these steps.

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
# View core and all 13 Title compose commands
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
- **Daily encrypted backups (ADR 0006)** — Schedule `infra/scripts/backup-saves.sh` with `RESTIC_REPOSITORY` (R2/S3) and `RESTIC_PASSWORD`. It dumps Core PostgreSQL with `pg_dump -Fc` and archives each Docker volume prefixed with `fa_` or `fa-` once, including Compose projects such as `fa-social-wars_*` and `fa-backyard-monsters_*`. The default retention is 30 daily snapshots. Check the volume names in the backup log against `docker volume ls -q`.
- **Title Maintenance Windows:** Toggle any **Title** between `Online`, `Maintenance`, and `Offline` from the Admin Panel (`/admin`); changes persist in PostgreSQL (`title_availability_overrides`) and take effect immediately on Launch Ticket issuance.
- **Progress-Safe Admin Grants:** Submit grants from `/admin` (every attempt and outcome is permanently logged in `admin_grants`). For `reject_if_active` Titles (such as **Wild Ones**), if a Player closed their browser without disconnecting cleanly, use the Admin Panel's **Clear Stale Title Session** button (`POST /api/admin/players/:playerId/titles/:slug/revoke-session`) before submitting the grant.

### Admin Level Configuration

In `/admin`, select the Player, Title and level resource, enter the **Target Level** and reason, then review the receipt and audit history. The manifest declares `mode: "set"` for these resources. Enter the final level, even for a downgrade. All 13 Titles support `mode: "set"` level/rank configuration with native progression synchronization: Empires & Allies (`1–85`), Social Empires (`1–99`), Social Wars (`1–99`), FarmVille (`1–100`), Backyard Monsters (`1–56`, enforcing building `basevalue` floor), Pet Society (`1–100`, Paw Points), Restaurant City (`1–65`, gourmet points), Millionaire City (`1–235`), Wild Ones (`1–999`), Ninja Saga (`1–85`, per `characterId` with rank sync), Torque Yard (`1–99`), Tetris Battle (`1–20` Arena Rank), and Neon Nights Club (`1–99`). Other resource grants default to additive amounts.

### Player Moderation

Check the Player ID and reason before banning an account. A ban terminates platform and Title Sessions. Staff can submit a ban through `POST /api/admin/players/:playerId/ban` with a reason of 3–240 characters. Admins can reverse it through `POST /api/admin/players/:playerId/unban`. For a single stuck game, revoke just that Title Session. On Hubs with the moderation panel, check role assignments and use the platform audit log to review actions.

### Account Recovery

Configure SMTP and `FA_PUBLIC_URL` before enabling recovery. Test resend verification for an unverified account, **Forgot password** and the emailed reset link for a verified account, and password change from Profile. Use a test mailbox and check that links point to the intended Hub. These controls require a matching Web Hub and Core API release. If they are missing, check both deployed versions before troubleshooting mail delivery. A Game Save reset deletes progress and cannot restore account access.

---

## 5. Pushing to GitHub

After verifying a clean tree and passing all checks on `main`:

```bash
git status
git push -u origin main
```
