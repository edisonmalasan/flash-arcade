# Restaurant City

Tier 2, v1. Web uses the pinned Ruffle WASM fork. Desktop uses Flash Player 32 through the PPAPI kiosk. Both start at `/game.html` on `restaurant-city.play.${FA_DOMAIN}`.

| Source | Revision | Use |
| --- | --- | --- |
| [Dippys/Restaurant-City-Server](https://github.com/Dippys/Restaurant-City-Server/tree/cdef695a4332464b25270c6b0a4b39a64feb3b8d) | `cdef695a4332464b25270c6b0a4b39a64feb3b8d` | Archived Node/Prisma Emulator |
| [Dippys/Restaurant-City-client](https://github.com/Dippys/Restaurant-City-client/tree/598313ba6d09173aebec7b26d61557f83f1ee789) | `598313ba6d09173aebec7b26d61557f83f1ee789` | AS3 client |
| [Dippys/ruffle](https://github.com/Dippys/ruffle/tree/286e51ccba9febfbd17e89d8c137f880fd292583) | `286e51ccba9febfbd17e89d8c137f880fd292583` | `rc-reborn/restaurant-lag` self-hosted Web build |

The server and client are **unlicensed**. Neither repository includes a license grant. Flash Arcade operates this Title solely for non-commercial preservation under ADR 0004. That posture grants no redistribution rights. Keep the Title independently removable and take it Offline on a rights-holder request.

## Identity, saves and social access

Caddy redeems Launch Tickets at the Core API, blocks public health probes, strips inbound gateway headers and copies signed identity from forward auth. The adapter checks the shared verifier on every other request before dispatch. Cookies, query identity and local credentials never select a restaurant. There are no routes for PIN registration, Discord OAuth, administration, impersonation, user imports or the upstream save picker.

The adapter uses the Player UUID as the Account primary key. Unique positive numeric IDs above the reserved NPC range identify one native restaurant. The display name is cosmetic. A claim creates or rotates an opaque tab token on the native session row, whose key is derived from the verified Player and Title Session. The client puts the tab token into the RPC path. This also protects two tabs sharing the same browser cookie. Redis handles platform revocation. The adapter retains superseded session records through the signature window and preserves native RPC save-version checks.

Run **one adapter replica**. The in-process queue serializes overlapping Player and Friend operations, including claims and resets. PostgreSQL holds the canonical save and session receipts. Each RPC resolves only the current accepted Friend IDs to enabled native accounts. Optional starter NPCs come from the upstream seed list. The responder overlay filters street, hire and detail results, hides private inventory and visits, checks employee changes and social targets, and preserves native trade validation for both direct and secure swaps.

For an explicit reset, the active same-origin client sends `POST /__api/game/reset` with `X-RC-Tab` from its claim and `X-RC-Confirm: RESET`. There is no target field. The native reset takes a snapshot, restores starter restaurant state and revokes the claim. Launch again through the hub. The Account and audit history remain intact.

## Progress-safe Admin Grants

The Core API revokes the Title Session and sends a signed `POST /_fa/internal/admin-grant` directly to the adapter. Caddy and the development edge block this path. The adapter verifies the shared Admin Grant HMAC, strictly validates the body and rejects unknown fields, character IDs and unapproved items. The Core API audits the reason. The shared signature covers the operation and identifiers and omits the free-text reason.

| Resource key | One grant | Maximum resulting balance | Native state |
| --- | ---: | ---: | --- |
| `coins` | 1–10,000,000 | 100,000,000 | `UserProfile.credits` after the tutorial |
| `playfish_cash` | 1–10,000,000 | 100,000,000 | `UserProfile.cashBalance` |
| `level` | Set to 1–65 | 65 | `UserProfile.userLevel` and `UserProfile.gourmetPoint` |
| `ingredient` | 1–100 | 999 per ingredient | `IngredientInventory.number` with a decimal string `itemId` from the manifest |

These are conservative grant limits below the signed PostgreSQL integer limit and the client's 31-bit ingredient count. They leave room for ordinary gameplay. The pinned server's `src/rpc/responders.ts` sends credits in RPC 3 and cash in RPC 248. The pinned client's `GameWorld.start` clears money when `playCount <= 1` or `userLevel <= 0`. Coin grants return `409 TUTORIAL_ACTIVE` in that state. Complete the tutorial and relaunch first. Playfish Cash and ingredients load separately via `RpcGetCashBalance` and `GameUser.setIngredients`.

Restaurant Level replaces the current level and any progress within it. The pinned server's `src/moderation/rules.ts` indexes `LEVEL_POINTS` by level, including index 0. The adapter stores ten times the displayed threshold, from 500 at level 1 to 36,680,000 at level 65. Fresh level-1 restaurants can start with zero points. The PostgreSQL test checks every target against the upstream table. Before downgrading, check that staff, occupied plots and the active layout fit the lower level's unlocks. The adapter leaves them unchanged.

The 48 allowed IDs are the intersection of the daily, first-visit and quiz reward pools in `src/db/ingredient-data.ts`. The native test checks the manifest against that table. Both new and existing stacks are locked against trading on receipt, matching `GameUser.addIngredient` and `grantMailItem`. Other ingredients and direct lock edits are excluded. Raw inventory quantities can encode recipe levels or create individual objects. Generic consumables, recipes, dish selection, decorations, floor layouts, staff, garden timers and plots are excluded. Grants exclude direct XP and gourmet point edits, popularity, demand, votes, tutorial or quest state, awards, login streaks, visits, mail, daily rewards, identity, save versions and save clocks.

The grant joins the same per-Player queue as RPCs. A PostgreSQL transaction serializes the grant UUID, locks the Account and canonical restaurant plus any affected ingredient row, checks the balance, expires local claims, clears RPC tokens and writes the change and `ArcadeGrant` receipt together. Missing restaurants return `404 GAME_SAVE_NOT_FOUND`. A retry returns the original balances with `idempotentReplay: true` without revoking a fresh claim. Reusing an ID for a different operation returns `409 GRANT_ID_CONFLICT`. Retain the receipt table in backups and across resets.

## Local Node runner

Use Node 26, Git, npm and pnpm. Set `FA_GATEWAY_HMAC_SECRET` to the same value as the local Core API. The local runner uses the production Emulator, Prisma and PostgreSQL. From the repository root, run the following commands for first boot.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node titles/restaurant-city/local.mjs --prepare
```

Subsequent starts use `node titles/restaurant-city/local.mjs`. Stop with Ctrl+C. The runner binds only to `127.0.0.1:5056`. Preparation checks out the pinned server in the OS temporary directory, builds the patched sources and applies the Prisma schema. On Windows x64 it installs a pinned portable PostgreSQL 17 package unless an external server or binaries are configured. On other systems put PostgreSQL 17 tools on PATH. Use a fresh temporary checkout after changing the overlay.

| Variable | Local behavior |
| --- | --- |
| `FA_RESTAURANT_CITY_DATA_DIR` | Defaults to `~/.flash-arcade/restaurant-city`. Contains private database files, password, logs and the default public directory. Keep outside Git. |
| `FA_RESTAURANT_CITY_SERVER_DIR` | Defaults to `fa-restaurant-city-cdef695` under the OS temporary directory. A fresh checkout must be directly under that directory. |
| `FA_RESTAURANT_CITY_PUBLIC_DIR` | Defaults to `<data-dir>/public`. The runner links the server's public directory here so native XML readers and HTTP use the same assets. |
| `FA_RESTAURANT_CITY_DATABASE_URL` | Optional dedicated PostgreSQL URL. The runner ignores inherited Core API `DATABASE_URL`. Preparation runs schema synchronization on the selected Title database. |
| `FA_RESTAURANT_CITY_PG_BIN`, `FA_RESTAURANT_CITY_PG_PORT` | Optional PostgreSQL tool directory and managed loopback port (default 55456). |
| `FA_RESTAURANT_CITY_PORT`, `FA_RESTAURANT_CITY_NPCS` | HTTP port and starter NPCs. Defaults are 5056 and true for local onboarding. |

Set `FA_TITLE_UPSTREAM_OVERRIDES=restaurant-city=http://127.0.0.1:5056` for the Core API and development edge. Launch through the hub. For a local client build set `FA_DOMAIN=localhost` when applying the client patch. This build accepts only `http://restaurant-city.play.localhost[:port]/`. The production domain build remains HTTPS-only. Local health checks require the complete mounted files but skip the CDN URL check. Missing assets yield `503` with `checks.assets=error`. Signed HTTP, RPC and grant checks can still run while assets are pending.

## Build and external assets

Use separate upstream checkouts under the OS temporary directory. Both overlays run once on clean pinned sources and fail on unexpected anchors. The Dockerfile checks out server source only, applies `patches/server.mjs` before generating Prisma clients and compiles TypeScript. It starts `adapter/main.mjs` with the patched RPC dispatcher.

1. In the pinned client checkout, set `FA_DOMAIN` to the lowercase portal DNS name without a scheme or port. Run `node <absolute-title-directory>/patches/client.mjs`. It rewrites the allowlist in `scripts/com/playfish/games/cooking/Engine.as` to HTTPS on exactly one label under `.play.<domain>`, rejects missing origins and adds the claim token to the three same-origin Playfish URLs. With Java on PATH, Apache Flex at `C:\flex` and the Player 25 API library installed, run the client's `build.bat`. Stage the resulting `bin/game.swf` as `public/swf/game.swf`. Rebuild when the domain changes.
2. Provision the nine processed asset SWFs under `public/swf/`. The pinned client's `GameInitLoader.as` names seven. The server documents nine but omits the files. The manifest groups the remaining two in the `additional-swfs` pack. Preserve their deployment resource names. Keep all resource URLs in `resconfig.xml` on the Title origin.
3. Stage the complete binary and decompressed XML data set in `public/data/`, including both languages, newsletter, resource configuration and the recipe, ingredient and item catalogs. The adapter resolves archive names such as `lang_en[1].bin` by basename. Keep the server-side XML filenames unnumbered.
4. In the pinned Ruffle checkout, install Rust with `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.120 and Binaryen's `wasm-opt`. In `web/` run `npm ci` and `npm run build`. Stage the full `web/packages/selfhosted/dist/` output in `public/ruffle/` with its original filenames. Retain the runtime license notices.
5. Publish authorized files to the external paths in `assets.manifest.json` under `FA_ASSET_CDN_BASE_URL`. Record and verify SHA-256 digests during provisioning. `PENDING_PROVISION` entries are placeholders. Sync to the read-only mount before startup and restart after changes. The adapter serves the mounted copy to both runtimes. No automatic download or npm Ruffle fallback runs at launch.

## Deployment

Set `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET`, `FA_ASSET_CDN_BASE_URL`, a dedicated URL-safe `FA_RESTAURANT_CITY_DB_PASSWORD`, and `FA_RESTAURANT_CITY_PUBLIC_DIR` pointing to the absolute staged **public** directory. Set `FA_RESTAURANT_CITY_NPCS=true` to seed the six starter restaurants. The default is off.

With the core network already running, start the standalone module from the repository root using `docker compose -p fa-restaurant-city -f titles/restaurant-city/docker-compose.title.yml up -d --build`. If another Compose file sets the project directory, set `FA_RESTAURANT_CITY_CONTEXT` to the absolute repository root. Only the Title joins the edge network. PostgreSQL runs on the private network with volume `fa_restaurant_city_pg_data`. Startup runs Prisma schema synchronization without accepting data loss. Back up the volume before upgrades and schedule encrypted daily off-box backups.

Internal `GET /health` on port 5056 checks PostgreSQL and the configured asset mount. It returns 200 when both checks pass and 503 if either fails. Caddy returns 404 for public probes.

## Verification

From the repository root with Node 26 and pnpm, run the offline suite and validator.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/restaurant-city/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only restaurant-city
```

For a live HTTP check use a prepared **disposable** local installation, stop the runner and set `FA_RC_TEST_DATABASE=disposable`. Run `node --test titles/restaurant-city/tests/local.mjs` from the repository root. It starts the runner twice, checks authenticated launch and native cash RPCs, rejects a stale tab and verifies receipt replay after restart. This test creates real restaurant rows and does not require client binaries.

For the additional binary RPC and transaction tests, use a disposable PostgreSQL database. From the clean pinned **server** checkout, set `DATABASE_URL` to that database, `FA_RC_TEST_DATABASE=disposable` and `TITLE_DIR` to the absolute path of this directory. Leave `RC_DB_PATH` unset.

```sh
npm ci --ignore-scripts
node "$TITLE_DIR/patches/server.mjs"
npm run db:generate
node_modules/.bin/tsc -p tsconfig.json
node_modules/.bin/prisma db push
node --test "$TITLE_DIR/tests/postgres.mjs"
```
