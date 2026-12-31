# FarmVille for Flash Arcade

This Tier 1, v1 Title uses [AcidCaos/farmvillage](https://github.com/AcidCaos/farmvillage/tree/2dc25ca24032041a8b68d299b861eb2d4d449653) at `2dc25ca24032041a8b68d299b861eb2d4d449653` (`GPL-3.0`). The image includes upstream's LICENSE. The client and archived assets remain external. Desktop launches use Flash Player 32 in the PPAPI kiosk at `/play.html`.

## Deployment

Build with the repository root as Docker context. Compose expects the existing external network `flash-arcade-internal`, `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET`, `FA_ASSET_CDN_BASE_URL` (HTTPS, port 443) and `FA_FARMVILLE_ASSETS` (an absolute host directory). The service runs as UID 10001. Mount the startup files read-only and grant that UID write access to the isolated `fa_farmville_data` volume at `/app/saves`. Run one replica and one Waitress process. The locks are process-local. Include the volume in daily encrypted off-box backups.

### Server performance and caches

The single Waitress process has 16 workers. Signed static GETs share a 64 MiB,
2,048-entry memory cache. Concurrent misses for the same representation share
one fetch. Browsers can reuse successful responses privately for one day and
revalidate with ETags. Plain text assets of at least 1 KiB can use HTTP gzip.
The Flash client still receives the native compressed config bytes. Play,
gateway, health, administrative and error responses use `no-store`.

The first launch builds a disposable SQLite item index beside the generated
items JSON. A changed JSON size or modification time triggers a rebuild.
Local archive mode keeps the indexed CDX and extracted files under
`FA_DATA_DIR/warc-cache`. When replacing a pack at the same URLs, stop the
server, clear its generated configuration cache and the corresponding WARC
cache, and clear the kiosk's HTTP cache. Keep the Player save files intact.

### Provision assets once, outside the checkout

1. Use the authorized external mirror described in [assets.manifest.json](assets.manifest.json). The four Archive.org `original-farmville` WARC packs total about 17 GB. Stage the archives in private storage. Record and verify SHA-256 digests during provisioning. Directory entries need a per-file checksum inventory. `PENDING_PROVISION` means a release digest has yet to be supplied. The service does not verify the mirror's inventory at runtime.
2. Publish the extracted objects from the archive tree `zynga1-a.akamaihd.net/farmville/assets/hashed/assets/` under `$FA_ASSET_CDN_BASE_URL/farmville/assets/` in R2/CDN. Preserve path case, relative directories and original bytes. Serve objects directly without redirects. The service requests individual objects up to 64 MiB and never downloads archives.
3. Sync the remaining manifest entries from the mirror's `farmville/` prefix into `FA_FARMVILLE_ASSETS`. Its top level should contain `patched/`, `embeds/`, `xml/`, `assethash/` and `img/`. Include the complete v855038 and v855098 configuration trees. Keep the compressed config bytes intact. The original preloader URL serves the modified preloader on the Title origin.
4. Recreate the container after changing the pack to refresh the generated settings cache. Internal `GET /health` reports storage writability, local startup files, successful config initialization and CDN URL configuration. It returns 503 on failure. It does not probe every remote object. Caddy returns 404 for the public probe.

## Request and persistence boundaries

Caddy redeems Launch Tickets through the core API. It strips incoming gateway headers, runs forward auth, copies the signed context and drops cookies before sending requests to `title-farmville:5053`. The WSGI adapter verifies the signature and canonical Player UUID before routing or decoding AMF. A missing Friend header only verifies when the gateway signed an empty list. The adapter ignores query, form and cookie identity. It builds a fresh AMF header and renders the native template from the same verified identity.

[The build overlay](patches/apply.py) keeps the upstream command loop, starter farm, migrations and social serializers. It removes upstream startup, Flask routes, global saves, the save picker and cross-Player writes. The public route set is explicit. No imports are exposed. The arbitrary URL proxy always returns 403 to authenticated callers. Mounted bootstrap files and fixed-origin CDN requests keep Flash on one origin.

The kit's `LockedAtomicJsonSaveStore` serializes a complete AMF batch and response encoding under one Player lock. A successful batch uses a flushed temporary file and atomic replace. Temporary object IDs survive between batches and are cleared on `initUser`. Neighbor reads snapshot only accepted Friends with existing farms and the static AcidCaos village before acquiring the writer lock. A visit exposes the world and public metadata. Helping can reward the visitor but cannot persist changes to the host.

To explicitly reset the active Player's single Game Save, send an authenticated empty `POST /_fa/reset` with `X-Confirm-Reset: farmville`, then relaunch. There is no target selector. Reset replaces the current farm with the pinned starter state.

## Admin Grants

The Core API revokes the active Title Session before sending a signed JSON
`POST /_fa/internal/admin-grant` directly to the service. Caddy blocks
`/_fa/internal*` with 404. The adapter verifies the shared grant HMAC,
timestamp, slug, actor and grant identifiers, checks the reason length and
rejects item or character selectors. The Core API owns the audit reason.
Missing, malformed or mismatched farms return `404 GAME_SAVE_NOT_FOUND`.
Launch once to create the authentic starter farm.

The following limits come from [the Title manifest](title.manifest.json).
All amounts are positive integers. Caps leave headroom below signed AS3
integer overflow for subsequent gameplay. The native fields are relative to
`userInfo.player` in the pinned `villages/initial.json`.

| Resource key | Native field | Per grant | Maximum balance |
| --- | --- | --- | --- |
| `gold` | `gold` | 1–10,000,000 | 100,000,000 |
| `cash` | `cash` | 1–10,000,000 | 100,000,000 |
| `fuel` | `energy` | 1–50 | Lesser of 50 and `energyMax` |
| `turbo_chargers` | `energyManager.turboChargers` | 1–10,000 | 100,000 |
| `level` | `xp` | Set level 1–100 | Level 100 |

Upstream `engine.py` applies coins, cash and Turbo Charger rewards by
incrementing just these counters. Coin and cash balances can satisfy native
quest prerequisites on reload. The grant itself runs no reward, quest or
purchase handlers. `commands.init_user` mirrors fuel into the AMF response's
top-level `energy`. The starter farm holds 45 of 50. The pinned equipment
handler currently skips fuel consumption. Grants exceeding any cap fail in
full without changing the save.

FarmVille derives Farmer Level from XP. Setting a level replaces XP with the
starting threshold from v855098, from 0 XP at level 1 to 1,387,500 XP at
level 100. This discards progress within the level even when setting the
current level. It awards no Farm Cash. Invalid XP or a conflicting stored
level returns `409 INVALID_GAME_SAVE`. Direct XP grants are disabled.

Tutorial flags, first-day state, action counts, quest progress, achievements
and mastery follow native transitions. Plots, object IDs, world summaries,
crafting, inventory and gift-box entries carry linked state. Irrigation water
also consumes a gift, and Pigo tokens are gift-box items. Feature credits,
lottery tickets, avatar unlocks and other feature options lack a verified
standalone balance update. Energy capacity, identity, Neighbors and purchase
history stay untouched.

The same per-Player lock protects gameplay, grants and reset. Each successful
grant stores its original balance and operation under `_fa_grants[grantId]`
in the same atomic replace as the change. Level receipts record both the
old and new levels. Reset preserves these private
receipts while replacing gameplay state. A retry for the same Player returns
the original balances with `idempotentReplay: true` even after restart or
reset. Changing the actor, amount or resource for that receipt returns 409.
Receipts are removed from the in-memory farm during AMF processing. Back up
and restore the complete save including its receipts.

## Local run without Docker

Use Python 3.11+ with pip and Git. From the repository root, set
`FA_GATEWAY_HMAC_SECRET` to the same value as the local Core API in the
process environment. Then run the following in PowerShell.

```powershell
$env:FA_PORT = "5053"
$env:FA_DATA_DIR = Join-Path $HOME ".flash-arcade/farmville/saves"
python titles/farmville/run_local.py
```

The runner binds only to `127.0.0.1`, prepares the pinned source and Python
dependencies in an OS temporary directory, and keeps saves outside that
directory. `FA_PORT` takes precedence over `PORT`. The default is 5053.
Do not share the same save directory with another process.

Without `FA_FARMVILLE_ASSETS`, the runner fetches just the five server config
files alongside the source. Signed play, AMF and grant requests can be tested
on loopback. `GET /health` returns 503 until the complete startup pack and CDN
configuration are available. For Desktop playback, set `FA_FARMVILLE_ASSETS`
and `FA_ASSET_CDN_BASE_URL` as described above, set `PUBLIC_URL` to the Title
origin served by the edge (for example `http://farmville.play.localhost:8080`),
and launch through the gateway so requests carry verified identity.

## Verification

From the repository root, the contract suite uses Python's standard library and the shared kit. It substitutes a JSON test codec for Py3AMF.

```sh
python -m unittest discover -s titles/farmville/tests -p "test_*.py" -v
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node infra/scripts/validate-titles.mjs --run-tests --only farmville
```

For an additional test of native Jinja rendering, AMF0 and AMF3, use a separate temporary source directory with the Dockerfile's sparse checkout and runtime dependencies. From that directory, apply the overlay once and run the smoke test with the absolute path to the provisioned pack. It uses the five server config files under `xml/` and disposable saves. It does not start Flash or contact the CDN.

```sh
python "$REPO/titles/farmville/patches/apply.py"
python "$REPO/titles/farmville/tests/smoke_upstream.py" "$FA_FARMVILLE_ASSETS"
```
