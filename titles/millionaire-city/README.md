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

The managed `ppapi-kiosk` runner supplies PepperFlash 32.0.0.371. Pass the following option with the expanded Title origin when launching this Title.

```text
--facebook-shim-origin=https://millionaire-city.play.${FA_DOMAIN}
```

The kiosk supports this argument. The shared Tauri spawn plan currently omits it, so the launcher integration owner must add it before an end-to-end Desktop rollout. Without it the kiosk will not redirect Facebook requests. Never point the shim at the hub or a separate listener.

After `/_fa/redeem`, the gateway redirects to `/launcher`. The runner rewrites Graph and legacy API traffic to `/_fb_shim/graph.facebook.com/*` and `/_fb_shim/api.facebook.com/*` on that same origin. Both require gateway authentication. The shim returns only the current Player, empty friend lists and a placeholder picture. The only visits are the upstream advisor slot 100 (Ronald or Cindy according to boss genre) and Sheik at 101. The original empty friend and neighbor lists and login advisor IDs are preserved.

## Game Saves

Caddy strips inbound identity headers, copies the signed gateway headers and removes cookies and authorization before proxying. The adapter verifies the shared HMAC before processing requests. The Player UUID supplies the external ID and legacy FlashVars token placeholders. These values grant no access. The numeric profile slot 1 is local to each SWF. It never selects a database row.

Run one process and one replica. The `fa_millionaire_city_data` volume contains `/data/millionaire-city.sqlite`. A synchronous WAL transaction loads and writes a single Player's document bundle and protocol sync counter for a whole command batch. Back up using a SQLite-aware online backup. An error rolls back the batch. **Reset Game Save** in the launcher confirms deletion and sends a same-origin JSON `POST /_fa/reset` with `{"confirm":"RESET"}`. The next launch seeds a new city. There is no save picker, import, export, resource editor or upload route.

## Verification

Run from the monorepo root with Node 26, pnpm and Git.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/millionaire-city/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only millionaire-city
```

The tests build the actual pinned command service and launcher from selected Git objects in a temporary directory, then exercise local HTTP and SQLite with text fixtures. By default this needs GitHub access. Set `FA_MCITY_UPSTREAM` to a local Git repository containing the pinned commit and source blobs for offline testing. The suite needs neither Docker nor private assets. Test the managed runner separately with provisioned assets before enabling the Title.
