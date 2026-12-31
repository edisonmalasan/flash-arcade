# Social Wars

Tier 1, wave v1. The Emulator is [AcidCaos/socialwarriors at c3fceeb](https://github.com/AcidCaos/socialwarriors/tree/c3fceeb1f8e93734a293b9bc25ae6025656f6822)
(GPL-3.0). Desktop uses Flash Player 32 through `ppapi-kiosk`. Web uses the
shared Ruffle build. Dense bases can still stall while loading buildings
and updating animated units ([ruffle#24594](https://github.com/ruffle-rs/ruffle/issues/24594)).

Ruffle chooses its renderer automatically. Forcing the legacy `webgl` backend
on nightly 2026-12-30 caused missing terrain. At launch the adapter selects
high quality up to the original 1090 × 600 physical pixels and medium quality
above that size. This reduces antialiasing work without resizing the HUD.
The movie retains its own frame rate.

When comparing Ruffle builds, use an isolated copy of a populated village,
close Daily News and zoom out fully. Record frame intervals and a browser
CPU profile both while assets load and once requests stop. On nightly
2026-12-30 the slow frames were dominated by AVM2 `goto_and_stop` calling
`run_inner_goto_frame`, especially MovieClip construction and frame scripts.
After verifying the SHA-256 of the staged `Basesec_1.5.4.swf`, the adapter
applies [patches/frame_seeks.py](patches/frame_seeks.py) in memory to skip
repeated `gotoAndStop` seeks when `currentFrame === destination` (still
calling `stop()`) in `IsoElement.setGraphic`, `IsoBuilding.setGraphic`,
`TowerDelegate`, `BunkerDelegate`, `FarmDelegate`, `SiloDelegate`, and
`FactoryDelegate`. The movie URL in `/play.html` appends a 16-character
ETag version query so cached clients pick up the current bytes. Set
`FA_SOCIAL_WARS_FRAME_PATCH=0` to serve the unmodified movie. On a 1,007-item
dense base under headless Chromium with Ruffle 2026-12-30 (zoomed out, 40 s
combined window), the patch raised FPS from 0.36 to 0.77 (median frame time
2,662.7 ms to 1,001.1 ms; p95 5,807.6 ms to 3,179.5 ms) and reduced
`MovieClip::construct_frame` + `run_frame_scripts` + `run_local_frame_scripts`
from 84.3% to 22.7% of CPU samples. Check terrain, units and HUD text when
testing another renderer.

## Request and save handling

Caddy routes Launch Ticket redemption to the Core API. It authenticates game
requests, copies the signed gateway headers and removes cookies before proxying
to `title-social-wars:5052`. Only the internal `GET /health` bypasses signature
verification. The public health path returns 404.

The adapter permits private browser caching of static assets for one day.
Use a new URL when replacing an asset that must update immediately. Game
configuration is revalidated on each request. The adapter keeps plain and
gzip JSON in memory and rebuilds both when the upstream darts schedule rolls
over. Player data, launch pages, admin operations and errors use `no-store`.

The [overlay](patches/README.md) runs the upstream command engine under a
standard-library WSGI adapter served by Waitress. It uses the verified Player ID
for FlashVars, commands and the single canonical Game Save. The legacy `user`
field on `get_player_info.php` selects a read-only visit. Both the Neighbor list
and direct visits require a current accepted Friend or a static village. Friend
visits omit private state. General Mike and quest maps use the pinned fixtures.

Run **one process and one replica** per volume. Docker and the local launcher
both use 16 Waitress threads in that process. The shared Python adapter kit
holds a per-Player reentrant lock through each update, flushes a temporary JSON
file and replaces the original atomically. Back up `fa_social_wars_data` daily
to encrypted off-box storage per ADR 0013. The only reset operation is an
authenticated `POST /_fa/reset` with header `X-Confirm-Reset: social-wars`.
It overwrites only the caller's Game Save. No save picker or import is mounted.

## Admin Grants

The Core API revokes the target's Title Session before sending a signed
`POST /_fa/internal/admin-grant`. Caddy returns 404 for public
`/_fa/internal*` requests. Only the internal Admin Grant signature is accepted.
The shared HMAC binds the operation, actor and target. The Core API audits
the reason separately. The adapter validates its length and never uses it to
select a balance.

The [manifest](title.manifest.json) supplies all limits. These six fields
are independent integer balances in the pinned `villages/initial.json` and
receive deltas in `engine.py` under `apply_resources`.

| Resource | Save location | Per grant | Maximum resulting balance |
| --- | --- | ---: | ---: |
| Cash | `playerInfo.cash` | 1–100 | 10,000 |
| Gold, wood, oil, steel | `maps[0]` under each resource name | 1–5,000 each | 20,000 each |
| Mana | `privateState.mana` | 1–25 | 1,000 |

The home map ceiling follows `globals.BASE_RESOURCE_LIMITS` in
`config/main.json`, independent of any depot upgrades. A single grant is
at most the smallest 5,000-unit resource pack. Cash and mana limits are
conservative adapter choices, well below signed 32-bit limits. Mana grants
stop at five standard purchases of five units each. Grants never clamp a
larger existing balance or create a missing village. A missing Game Save
returns `404 GAME_SAVE_NOT_FOUND` until the Player first launches the Title.

The adapter excludes XP, level, tutorial completion, goals, mission and quest
state, research, unlocks and timers because these track progression. Energy
starts at 50 while the regular maximum is 30 and regeneration is timed.
Map items, stores, inventory, collections, magic unlocks, heroes, units and
attack or spying packs have separate ownership, cooldown or placement rules.
There is no separate coins balance. Identity fields, other maps, character
and item selectors and all unlisted resources are rejected.

The same per-Player lock serializes commands, resets and grants. One atomic
replacement writes the balance and the private top-level `_fa_grants`
receipt. A retry returns the original before and after balances with
`idempotentReplay: true`, even after restart or reset. Reusing the ID for a
different operation on the same save returns 409. Receipts stay out of client
responses. The adapter drops the upstream `flash_debug` absolute balance
snapshot so an in-flight request cannot overwrite a grant. Normal command
deltas still apply. The Player relaunches to see the updated balance.

## Local server without Docker

Use Python 3.11+ with pip and Git. Set `FA_GATEWAY_HMAC_SECRET` to the same
value used by the local Core API. From the repository root in PowerShell run

```powershell
$env:PORT = "5052"
$env:FA_DATA_DIR = Join-Path $env:LOCALAPPDATA "FlashArcade\social-wars\saves"
python titles/social-wars/run_local.py
```

The launcher fetches the pinned sparse checkout, applies the patch and
installs Waitress and jsonpatch in an OS temporary directory on each start.
It requires network access and leaves the Python installation unchanged.
Saves persist in `FA_DATA_DIR` (default `titles/social-wars/saves`).
The default bind address is `127.0.0.1`. Set `PUBLIC_URL` if the client uses
a different origin. For a local Core API, set
`FA_TITLE_UPSTREAM_OVERRIDES=social-wars=http://127.0.0.1:5052` on the API.

Check `GET http://127.0.0.1:5052/health`. With pending assets the service
reports 503 with `storage: ok` and `assets: error`. Signed API requests still
work. For Desktop playback, provision the CDN below and set
`FA_ASSET_MANIFEST` to a local copy of the asset manifest containing verified
hashes. Both entry movies must load for healthy status.

## External assets and deployment

1. Provision the two movies and two data packs listed in
   [assets.manifest.json](assets.manifest.json) under
   `${FA_ASSET_CDN_BASE_URL}/social-wars/`. Keep all binaries outside Git.
   Record lowercase SHA-256 digests in place of `PENDING_PROVISION` before
   building the deployment image. Verify the packs against those digests and
   extract them at the same CDN prefix, preserving the upstream `assets/`
   directory layout without its leading `assets/` component.
2. Serve the extracted files over HTTPS. Configure the CDN's Flash cross-domain
   policy to permit the Title host. The adapter downloads and verifies the two
   entry movies at startup and serves them on the Title origin so dynamic calls
   share the Title Session. The remaining static requests use the CDN directly.
   A movie digest mismatch stops startup. Missing movie digests or unwritable
   storage yield degraded health (503). Health does not probe individual CDN files.
3. Start the core stack to create `flash-arcade-internal`. Set `FA_DOMAIN`,
   `FA_GATEWAY_HMAC_SECRET` (same as the Core API) and `FA_ASSET_CDN_BASE_URL`
   in the root `.env`. Compose sets `PUBLIC_URL` to the HTTPS Title origin.
   Run from the repository root and reload Caddy to include the snippet.

```sh
docker compose --env-file .env -f titles/social-wars/docker-compose.title.yml up -d --build
```

## Verification

The Python suite uses temporary villages, a test command callback and the same
WSGI entry point as the container. It needs no Flask, Docker, network or SWFs.
From the repository root run

```sh
python -m unittest discover -s titles/social-wars/tests -p "test_*.py" -v
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node infra/scripts/validate-titles.mjs --run-tests --only social-wars
```
