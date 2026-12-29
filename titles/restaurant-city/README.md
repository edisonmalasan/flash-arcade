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

## Build and external assets

Use separate upstream checkouts outside Flash Arcade. Both overlays run once on clean pinned sources and fail on unexpected anchors. The Dockerfile checks out server source only, generates Prisma clients, applies `patches/server.mjs` and compiles TypeScript. It starts `adapter/main.mjs` with the patched RPC dispatcher instead of mounting the upstream HTTP router.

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

For the additional binary RPC integration test, use a disposable PostgreSQL database. From the clean pinned **server** checkout, set `DATABASE_URL` to that database, `FA_RC_TEST_DATABASE=disposable` and `TITLE_DIR` to the absolute path of this directory. Leave `RC_DB_PATH` unset. The test creates real Player and restaurant rows.

```sh
npm ci --ignore-scripts
npm run db:generate
node "$TITLE_DIR/patches/server.mjs"
node_modules/.bin/tsc -p tsconfig.json
node_modules/.bin/prisma db push
node --test "$TITLE_DIR/tests/postgres.mjs"
```
