# Empires & Allies

Tier 1, v0.1. This Game Adapter targets [Raise the Empires](https://github.com/AcidCaos/raisetheempires/commit/2065a43feaac21febbd4b376f783905ba012213b) at `2065a43` (GPL-3.0). The Web entry is `/ruffle.html`. The PPAPI kiosk can load `/home.html` on the same authenticated origin for Flash Player 32.

## Request and save lifecycle

Caddy handles Launch Ticket redemption through the API. After forward authentication, it forwards the eight gateway headers and strips `Cookie` and `Authorization` before proxying to the Title. The outer WSGI middleware checks the signature, slug, required headers and timestamp before Flask opens a session. It discards cookies and query parameters. Player routes cover the host pages, assets, AMF, stats acknowledgements, balances and explicit reset. The overlay disables Socket.IO debug reporting.

Authenticated static files have a one-day private browser cache. The adapter negotiates gzip for text and WASM, validates the selected ETag and retains up to 16 MiB of compressed data per worker. Byte ranges use the original files. Host pages, AMF, health, management endpoints and errors use `no-store`. When swapping assets at the same URLs, allow for that one-day lifetime or clear the browser cache.

Ruffle selects low quality on page load for saves with at least 1,000 world objects. Smaller islands retain the pinned defaults of high on desktop and medium on coarse pointers. Use `/ruffle.html?quality=high` to override the choice for a session.

One threaded Gunicorn worker owns the per-Player reentrant locks. Keep one replica per volume. The lock spans the full Flask load, dispatch and successful AMF save. The adapter stores native MessagePack state with the upstream BattleContext hooks in `/data/save.db` on `fa_empires_and_allies_data`. Its own `saves` table maps each unique Player UUID to a stable numeric client ID above the NPC range. Session renewal preserves that ID. The schema starts empty and does not import local Flask sessions.

Player-owned Neighbors come from indexed lookups of accepted Friend IDs with existing saves. Static islands come from the pinned Emulator. Other Players' snapshots are read-only. Visiting works, but upstream tending and PvP changes to someone else's island are discarded. Identity and Friend data for ExternalInterface use Jinja JSON encoding. Both AMF endpoints bind the actor after upstream Ruffle normalization and validate direct world visits against the current projection.

To reset, send an authenticated same-origin `POST /_fa/reset` with `X-Confirm-Reset: empires-and-allies`. This clears only the caller's state, returns 204 and preserves the numeric ID. Reload the page to initialize the island again. Back up the volume daily using SQLite's online backup API and retain encrypted copies off-box per ADR 0013.

The internal `GET /health` runs a rolled-back SQLite write and returns 200 or 503. Caddy returns 404 publicly. The probe checks storage only.

## Admin Grants

The API audits the operation and revokes the target's Title Session before sending a signed JSON `POST /_fa/internal/admin-grant`. Caddy blocks public access to `/_fa/internal*`. The adapter checks the shared HMAC, requires canonical UUIDs and accepts only the keys below. A Player session cannot authorize a grant. The API owns the audit reason, which the shared signature omits.

The gameplay lock serializes in-flight requests with grants. One SQLite `BEGIN IMMEDIATE` transaction writes the updated MessagePack blob and an `admin_grants` receipt. The adapter edits plain maps without invoking migrations, quest handlers or the battle decoder. A retry returns the original balances and `idempotentReplay: true`, even after restart or reset. Reusing the ID for another actor, target, key or amount returns 409. Back up the journal with the saves.

The signed Player route `GET /_fa/balances` returns only the caller's persisted balances under `balances`. Both routes return `404 GAME_SAVE_NOT_FOUND` until `UserService.initUser` creates an island, including after reset. Opening a page alone only reserves a numeric ID. An invalid save returns 409. Relaunch through the hub after a grant.

### Player level at 2065a43

Set `level` to an absolute value from 1 through 85. The adapter writes `player.level` and resets `player.xp` to the corresponding cumulative threshold in `gamesettings-converted.json`, even for a downgrade or the same level. Level 1 starts at 0 XP and level 85 at 234,419 XP. The receipt records the old and new levels. The balances route exposes only the level for this pair.

The grant skips rewards and leaves energy, quests and inventory untouched. On reload the Emulator can apply unlocks such as the Titan Lab at 1,881 XP. Lowering the level does not undo prior unlocks. For subsequent quest level-ups above 66, the overlay uses the state machine's fallback energy cap of 46.

### Additive balances at 2065a43

All amounts are positive integers. These limits leave headroom below the signed AS3 maximum of 2,147,483,647 enforced by `keep_save_values_in_range`. Paths are relative to `user_object.userInfo`.

| Key | Storage | Maximum addition | Maximum resulting balance |
| --- | --- | ---: | ---: |
| `coins` | `world.resources.coins` | 1,000,000 | 100,000,000 |
| `wood`, `oil` | `world.resources[key]` | 100,000 | 10,000,000 |
| `aluminum`, `copper`, `gold`, `iron`, `uranium` | `world.resources[key]` | 10,000 | 1,000,000 |
| `cash` (Empire Points) | `player.cash` | 500 | 10,000 |
| `energy` | `player.energy` and `world.resources.energy` | 25 | Both must fit `player.energyMax` and 46 |
| `mana` (Element Z) | `player.mana.value` | 5 | Native cap, at most 20 |

`state_machine.py` debits both energy counters, but `game_settings.replenish_energy` regenerates only the Player counter. Add the same delta to both without changing their difference or regeneration timestamp. The pinned energy table tops out at 46. The Element Z cap follows `empires-server.py:mana_cap` and the pinned settings. It starts at level 20, then rises by one every four levels within the experiment variant's limit. The starter save contains 100 mana. The adapter preserves it and rejects additional mana above the cap.

### Exclusions

- Direct XP grants, social ranks, tutorials, seen flags, quests, campaign, unlocks, buildings, fleets, battles and backups are excluded. Keep identity, resource order, caps, experiments, timers and purchase history unchanged.
- Inventory and token edits can satisfy `inventoryCount` during login or bypass `inventoryAdded` events. This includes blueprints, villain tokens and gated items. Several building parts already refill to their cap on login. No item or character selectors are supported.
- Ammo has client regeneration and quest prompts. Bombing Run fuel is client-reported and tied to rounds. Bounty bonds and promotional counters lack a verified independent credit path. None are grantable. The manifest lists excluded fields and the adapter denies all undeclared keys.

## External assets and deployment

1. Mirror the files and directory trees in [assets.manifest.json](assets.manifest.json) under `${FA_ASSET_CDN_BASE_URL}/empires-and-allies/2065a43/`. Use the pin's complete custom 9-slice Ruffle bundle, patched Web SWF, Desktop tracer2 SWF, settings XML and game asset tree. Keep the Ruffle license files. The paths ending in a slash are prefixes.
2. Sync that prefix to a directory outside Git, preserving relative paths. Set `FA_EA_ASSET_DIR` to its absolute host path. It must contain `assets/` and `templates/js/ruffle/`, readable by UID 10001. Compose mounts both read-only. The Emulator needs `assets/29oct2012/en_US.xml` at startup. The client loads assets on the Title origin. No runtime download or CDN credentials are required inside the container.
3. The manifest pins the SHA-256 checksums of both SWFs from the upstream commit. Verify the mirrored files before deployment. Directory entries use `PENDING_PROVISION` until the operator verifies a per-file checksum inventory and records its digest.
4. Set the same `FA_GATEWAY_HMAC_SECRET` as the API, configure `FA_DOMAIN` and start the core stack first so the external network `flash-arcade-internal` exists. The Compose alias `ea-gateway` avoids redefining the core bridge driver when files are merged. Run from the repository root.

```sh
docker compose -f infra/docker-compose.yml -f titles/empires-and-allies/docker-compose.title.yml up -d --build title-empires-and-allies
```

## Local play without Docker

Use Python 3.11 for the pinned Emulator. Run from the repository root. This one-time PowerShell setup uses Git with `--revision` support and uv. The source checkout and environment stay in the OS temp directory. Set `FA_EA_ASSET_DIR` to an external asset tree as above. The local runner also accepts the pinned checkout itself as the asset root if it already contains the required files.

```powershell
$ea = Join-Path $env:TEMP 'fa-ea-2065a43'
git clone --depth=1 --filter=blob:none --no-checkout --revision=2065a43feaac21febbd4b376f783905ba012213b https://github.com/AcidCaos/raisetheempires.git "$ea/src"
git -C "$ea/src" sparse-checkout set --no-cone '/*.py' '/*.json' '/*.ini' '/requirements.txt' '/allies/' '/templates/css/' '/templates/img/' '/templates/home.html' '/templates/ruffle.html' '/templates/js/empires.js'
git -C "$ea/src" checkout --detach HEAD
uv venv --python 3.11 "$ea/venv"
Get-Content "$ea/src/requirements.txt" | Where-Object { $_ -notmatch '^(libscrc|pyinstaller|pytest|setuptools)' } | Set-Content "$ea/runtime.txt" -Encoding ascii
uv pip install --python "$ea/venv/Scripts/python.exe" -r "$ea/runtime.txt" 'setuptools<81'
```

With the API's `FA_GATEWAY_HMAC_SECRET` in the environment, start the loopback server. Use `FA_EA_SOURCE` for another clean checkout. The runner stages the overlay in a temporary directory and preserves the source. Set `FA_DATA_DIR` to a persistent directory to keep local saves beyond OS temp cleanup. An explicit `FA_SAVE_DB` takes precedence.

```powershell
$env:PYTHONUTF8 = '1'
$env:PORT = '5050'
& "$env:TEMP/fa-ea-2065a43/venv/Scripts/python.exe" titles/empires-and-allies/local.py
```

Set `FA_TITLE_UPSTREAM_OVERRIDES=empires-and-allies=http://127.0.0.1:5050` for a local API. Use a gateway on the Title origin that forwards signed headers on every page, asset and AMF request. Direct access to `/ruffle.html` without signed headers returns 401. Check `http://127.0.0.1:5050/health` directly. Add `--smoke` to the Python command to use a disposable database and test Flask, AMF0/3, Neighbor visits, native grant replay and reloading the credited island.

## Verification

The contract suite uses Python's standard library and the shared adapter kit. Run from the repository root.

```sh
python -m unittest discover -s titles/empires-and-allies/tests -p "test_*.py" -v
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node infra/scripts/validate-titles.mjs --run-tests --only empires-and-allies
```

For the optional Flask and Py3AMF smoke test, run the following from the root with the image and assets available. It uses a temporary database, a test-only secret and Flask's in-process client.

```sh
docker compose -f infra/docker-compose.yml -f titles/empires-and-allies/docker-compose.title.yml run --rm --no-deps -v "$PWD/titles/empires-and-allies/tests:/checks:ro" -e PYTHONPATH=/game title-empires-and-allies python /checks/smoke.py
```

## Updating the overlay

[patches/apply.py](patches/apply.py) runs in the sparse checkout during the image build. It removes the desktop startup, cookie session interface, editor, save selection, debug handlers and all-save queries. It redirects `get_zid`, `get_saves` and `store_session` before the battle and quest modules import them. It retains the player embeds, `rteFixAmf0`, absolute Ruffle `app_url` and `normalize_ruffle_amf`. When changing pins, review the patch anchors, Player and Neighbor call sites, template hooks and asset paths, then repeat both test suites.
