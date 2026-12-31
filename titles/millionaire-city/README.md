# Millionaire City

Tier 2, v1, Desktop only. The Game Adapter runs the archived [Millionaire City Rebuilt source](https://github.com/wman810/millionaire-city-rebuilt/tree/b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c) at `b0ed9a3` with Node 26 and built-in SQLite. Upstream original code is MIT. The image retains its LICENSE and NOTICE.md. Original game assets, recovered cache files, Flash binaries and trademarks are excluded. Keep deployment non-commercial.

## Provisioning

Set `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET`, `FA_ASSET_CDN_BASE_URL` (HTTPS) and `FA_MILLIONAIRE_CITY_ASSETS` (absolute host directory). Use the same gateway secret as the Core API. The image contains no client or runtime.

Provision the objects listed in [assets.manifest.json](assets.manifest.json) under `${FA_ASSET_CDN_BASE_URL}/millionaire-city/`. Mirror the following paths beneath `FA_MILLIONAIRE_CITY_ASSETS`, mounted read-only at `/assets`.

- `client/Dollars.private.swf` is the externally prepared patched 0.501 copy. Preserve FlashVars-based URLs and the ExternalInterface bridge. Do not use a client pinned to localhost.
- `mcity/0.501/Datas/` is the recovered `dchoc1-a.akamaihd.net/0.501/mcity/Datas` tree. Include rules, Assets/items, CSS, images and tabs. Overlay the tutorial splash as `Datas/splash.swf` and the reconstructed HQ positions as `Datas/rules/TutorialHQPositions.xml`. Preserve case and use regular files. Exclude unrelated local data, credentials, saves and runtime binaries.

Replace `PENDING_PROVISION` with the private client digest and the digest of the provisioned cache inventory when available. Verify both during provisioning. Restart after replacing the tree because the Emulator loads rule tables at startup. The launcher uses CDN styles and images. The SWF, its data requests, rule filtering and game commands stay on the Title origin.

Use the base Compose file first and a Compose version supporting `!override`. The external `flash-arcade-internal` network must exist.

```sh
docker compose --env-file .env -f infra/docker-compose.yml -f titles/millionaire-city/docker-compose.title.yml config --quiet
docker compose --env-file .env -f infra/docker-compose.yml -f titles/millionaire-city/docker-compose.title.yml up -d --build title-millionaire-city
```

The single server listens internally on `0.0.0.0:5057`. Internal `GET /health` commits a write to a separate probe table, verifies WAL mode and checks the CDN configuration and required local startup files. It does not contact the CDN or verify asset digests. Caddy returns 404 for public health requests.

## Desktop launch

The managed `ppapi-kiosk` runner supplies PepperFlash 32.0.0.371. Tauri passes the following option with the expanded Title origin for Millionaire City.

```text
--facebook-shim-origin=https://millionaire-city.play.${FA_DOMAIN}
```

After `/_fa/redeem`, the gateway redirects to `/launcher`. The runner rewrites Graph and legacy API traffic to `/_fb_shim/graph.facebook.com/*` and `/_fb_shim/api.facebook.com/*` on that same origin. Both require gateway authentication. The shim returns only the current Player, empty friend lists and a placeholder picture. The only visits are the upstream advisor slot 100 (Ronald or Cindy according to boss genre) and Sheik at 101. The original empty friend and neighbor lists and login advisor IDs are preserved.

## Game Saves

Caddy strips inbound identity headers, copies the signed gateway headers and removes cookies and authorization before proxying. The adapter verifies the shared HMAC before processing requests. The Player UUID supplies the external ID and legacy FlashVars token placeholders. These values grant no access. The numeric profile slot 1 is local to each SWF. It never selects a database row.

Run one process and one replica. The `fa_millionaire_city_data` volume contains `/data/millionaire-city.sqlite`. A synchronous WAL transaction loads and writes a single Player's document bundle and protocol sync counter for a whole command batch. Back up using a SQLite-aware online backup. An error rolls back the batch. **Reset Game Save** in the launcher confirms deletion and sends a same-origin JSON `POST /_fa/reset` with `{"confirm":"RESET"}`. The next launch seeds a new city. There is no save picker, import, export, resource editor or upload route.

## Admin Grants

Admins can add coins or gold and set City Level. Upstream stores the Player's money and XP as decimal strings on the `Profile` node in the universe document. The [starter bundle](https://github.com/wman810/millionaire-city-rebuilt/blob/b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c/apps/server/src/saveDefaults/starter.ts) also initializes two world companies. Their separate `DCCoins` values belong to the layout. The [Emulator's resource adjustment and free reward logic](https://github.com/wman810/millionaire-city-rebuilt/blob/b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c/apps/server/src/serverApp.ts) updates the Player's profile.

| Key | Profile field | Per grant | Maximum balance | Effect on company value |
| --- | --- | ---: | ---: | --- |
| `coins` | `DCCoins` | 1–10,000,000 | 100,000,000 | Add the same number of coins |
| `gold` | `DCCash` | 1–25,000 | 30,000 | Add the amount times `cashToCoins` from `settings.xml` (upstream default 60,000) |
| `level` | `level`, `exp` | Set to 1–235 | 235 | Unchanged |

Setting City Level resets XP to that level's `xpneed` in `rules/XPTable.xml`, even when lowering or reapplying the current level. It awards no rewards. The receipt records the old and new levels. Starter saves have only `exp`. When gameplay next changes XP, the adapter removes the explicit level so the emulator resumes deriving it from XP.

The 0.501 table has 351 rows, but the client's `UserDataFacade.securityUpdate` converts XP to a signed 32-bit integer for `expNow`. Level 235 starts at 2,135,905,480 XP. Level 236 requires 2,165,105,480 XP and would overflow on sync.

Gold uses the free portion of the upstream reward calculation. `DCCashPaid` stays unchanged and cannot exceed total gold. The adapter rejects grants if the resulting company value or the converted gold balance would exceed 2,000,000,000. This leaves headroom below the signed 32-bit limit. Company value is derived and cannot be granted directly.

The allowlist excludes direct XP edits, ranking, tutorials, first-action flags, quests, missions, polls and daily bonuses because they drive progression. It also excludes workers, buildings, plots, maps, contracts, timers, upgrades, investments, collectibles and inventory because they reference other state. Identity, Neighbors, sync counters, paid gold and raw save documents cannot be targeted. No item or character selectors are accepted.

The Core API revokes the active Title Session before signing `POST /_fa/internal/admin-grant`. Caddy returns 404 for all `/_fa/internal*` requests. The adapter verifies the separate Admin Grant signature and checks the strict shared body schema. Previously authorized Flash writes still streaming during the grant are rejected. Relaunch the Title to load the new balance.

The adapter uses the same `BEGIN IMMEDIATE` transaction as gameplay. It checks the existing bundle, ownership, profile balances and upstream world and game config invariants. Missing or incompatible saves return `404 GAME_SAVE_NOT_FOUND` without seeding or repairing them. The balance change and the `grant_receipts` row commit together. Receipts survive reset and restart. A retry returns the original result with `idempotentReplay: true`, even after deletion. A reused ID with a different actor, target, resource or amount returns 409. Back up the whole database to keep receipts and saves together.

## Local runner

Use Node 26, pnpm and Git from the repository root. Set the same `FA_GATEWAY_HMAC_SECRET` and `FA_DOMAIN` as the local Core API and configure the private assets as described above.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node titles/millionaire-city/local.mjs
```

The process binds only to `127.0.0.1`. Set `FA_MCITY_PORT` to override 5057 and `FA_MCITY_DATA_DIR` to override `~/.flash-arcade/millionaire-city`. By default the runner uses the `assets` subdirectory there. Set `FA_MILLIONAIRE_CITY_ASSETS` to point elsewhere. The runner builds the pinned source in OS temporary storage. Set `FA_MCITY_UPSTREAM` to an existing local Git checkout for offline startup.

Set `FA_TITLE_UPSTREAM_OVERRIDES=millionaire-city=http://127.0.0.1:5057` on a host-local Core API for probes and Admin Grants. A local HTTPS gateway must also proxy the Title origin to this listener and sign game requests. Direct unsigned access to `/launcher` is rejected. Missing assets or CDN configuration give a degraded `/health` and a 503 on authenticated launch. Restart after staging assets to load all rules.

## Verification

Run from the monorepo root with Node 26, pnpm and Git.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/millionaire-city/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only millionaire-city
```

The tests build the actual pinned command service and launcher from selected Git objects in a temporary directory, then exercise local HTTP and SQLite with text fixtures. By default this needs GitHub access. Set `FA_MCITY_UPSTREAM` to a local Git repository containing the pinned commit and source blobs for offline testing. The suite needs neither Docker nor private assets. Test the managed runner separately with provisioned assets before enabling the Title.
