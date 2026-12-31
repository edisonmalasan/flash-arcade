# Pet Society

Tier 2, v1, Desktop only. The `ppapi-kiosk` runner hosts Flash Player 32 at
`https://pet-society.play.<domain>/index.html`. The image builds the GPL-3.0
[DexterX12/mascotsociety Emulator](https://github.com/DexterX12/mascotsociety/tree/1c6de796c53d36a701b2783eb84e47e7e23b4bdb)
at `1c6de79` and includes its license. Keep client assets and the runtime outside Git.

## Identity and Game Saves

Caddy forwards Launch Ticket redemption to the API, blocks public health probes,
and authenticates game requests on the private network. The Game Adapter verifies
the gateway HMAC before reading the RPC body. Caddy clears incoming `X-FA-*`
headers and seeds an empty Friend list before forward authentication because
it skips empty response headers. The Title origin comes from deployment
configuration. The HTML and INIT response use a session-specific digest so Flash
never receives the raw Title Session cookie value.

The verified Player UUID selects `/app/saves/<player_id>/profile.pet` on
`fa_pet_society_data`. A deterministic numeric UID fits Playfish's 31-bit field
and is used only in FlashVars and the protocol. Query parameters, cookies,
client session strings, target IDs and Friend IDs cannot select a Game Save.
In `solo_cloud_save` mode the two NPCs from the pinned seed are the only
eligible Neighbors in each Player's own binary profile.

Run **one replica and one Waitress process**. A per-Player reentrant lock covers
decode, the entire RPC batch, serialization, flush, fsync and atomic replacement.
Unchanged bytes skip the write. Failures discard the request-local model.
Back up the volume daily with encrypted off-box retention per ADR 0013.
An authenticated `POST /_fa/reset` with `X-Confirm-Reset: pet-society` replaces
the caller's save with a fresh seed. There is no save picker, upload, import
or download route. The internal `GET /health` tests storage replacement and
loader presence and returns 200 or 503. It does not probe the remote CDN.

## Progress-safe Admin Grants

The Core API revokes the active Title Session before sending a signed JSON
`POST /_fa/internal/admin-grant`. This matters because the client's SAVE request
contains absolute balances. Reload the Title after a grant. Caddy returns 404
for all public `/_fa/internal*` requests. The adapter verifies the dedicated
Admin Grant HMAC, timestamp, slug, actor and operation against the body.
The Core API owns the audit reason. It is outside the signed payload and never
selects a field. No item or character selectors are supported.

| Key | Native fields | Operation | Maximum total |
| --- | --- | ---: | ---: |
| `coins` | `Profile.user.credits` | Add 1–10,000,000 | 100,000,000 |
| `cash` | `Profile.cash` | Add 1–10,000,000 | 100,000,000 |
| `coin_shovels` | `Profile.user.coinShovels` | Add 1–10,000 | 100,000 |
| `cash_shovels` | `Profile.user.cashShovels` | Add 1–10,000 | 100,000 |
| `level` | `Profile.user.petLevel` and `Profile.user.petPoints` | Set 1–100 | 100 |

At the pinned revision, `profile.py` writes Cash first, then house data, the
Player's `UserInfo` and the NPC array. The Playfish codec in
`utils/pets/rpc_request.py` and `rpc_response.py` stores the other three
balances under `SCORE_AND_STATS`. All four use unsigned 31-bit variable-length
integers (0 through 2,147,483,647). The digging handler also returns both
currency balances as signed intvar32 and both shovel counts as uintvar31.
The limits above are conservative adapter policy. The seed already has
1,000,150 Coins and 100,000 Cash. Neither shovel count requires an inventory
object, a map change or a purchase receipt in these handlers.

The same stats block encodes Paw Points as a uintvar31 followed by a zero-based
uint8 level. The client displays the stored level plus one. The seed has 222
points and a stored level of 3, so its displayed level is 4. Admin grants and
receipts use displayed levels. Setting a level also resets points to its exact
threshold, even for the current level. This does not grant level-up rewards.
When updating the client, check the thresholds in `adapter/grants.py` against
the `level_rewards` resource (currently `assets/fUgiaQyt6G`).

Direct Paw Points and XP grants are disabled. Cooking and recipe data are
excluded. Recycling and sticker balances have paired lifetime totals.
Wins, spending, race allowances and daily profits
are historical or time-limited counters. The adapter also leaves achievements,
tutorials, quests, completed sets, profile flags, properties, identity, NPCs,
pet traits, care meters, inventory, furniture, room counts and plot bounds alone.
Raw profile imports remain disabled.

The same Player lock protects grants, gameplay and resets. The adapter rejects
missing, foreign, truncated or non-round-tripping saves with
`404 GAME_SAVE_NOT_FOUND`. It decodes the full profile, checks ownership and
the seed's field mask, and verifies that reversing only the selected balance
or the level and points pair restores every original byte. It never patches
a fixed binary offset.

Back up the **whole save volume**, including `.grants/`. A single pending
receipt records the operation and both file hashes before the atomic save
replacement. Publishing the receipt under its grant UUID completes the write.
An I/O failure triggers rollback. After an interruption, startup compares the
save hash to both recorded versions, finalizes or discards the pending receipt,
and stops on an ambiguous result. Replays return the original balances with
`idempotentReplay: true` across restarts and resets. Reusing a grant UUID for a
different operation returns 409.

## Local runner

Run from the repository root with Python 3.11+, pip, Git and network access.
Set `FA_GATEWAY_HMAC_SECRET` in the shell to the local Core API secret.
The runner fetches only the pinned Python source, license, seed and three
verified server catalogs. The checkout and Python dependencies are temporary.
The save directory persists.

```powershell
$env:PORT = "5055"
$env:FA_DATA_DIR = Join-Path $env:LOCALAPPDATA "FlashArcade\pet-society\saves"
$env:PUBLIC_URL = "http://pet-society.play.localhost:8080"
python titles/pet-society/run_local.py
```

Waitress binds to `127.0.0.1`. The example public URL targets the development
edge proxy. Omit `PUBLIC_URL` for direct signed localhost requests.
Without external assets the runner supports RPC and grant checks, reports
degraded health and returns 503 for the loader. For Desktop play set
`FA_PET_SOCIETY_STATIC_DIR` to the authorized external directory with
`loader.swf`, `res/` and `assets/`. Without a CDN setting the runner rewrites
the two XML files into temporary storage and serves local resources through
authenticated routes. Alternatively set `FA_ASSET_CDN_BASE_URL` and stage the
loader locally with the remaining resources on the CDN as below.

## External assets and deployment

1. Set `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET` and the HTTPS
   `FA_ASSET_CDN_BASE_URL` shared with the platform. Use an authorized external
   asset set matching the pinned revision. Stage the case-sensitive `static/res/`
   and `static/assets/` trees under `<cdn-base>/pet-society/res/` and
   `<cdn-base>/pet-society/assets/` respectively. Preserve any referenced
   `new/` entries. Configure the CDN's Flash cross-domain policy to permit
   the Title origin. Keep the loader and resource SWFs outside the image.
2. Both original XML manifests point to localhost. Set the CDN variable in the
   provisioning shell and run the following command from the repository root.
   Use separate input and staging paths outside the checkout.

   ```sh
   python titles/pet-society/prepare_manifests.py /external/static/res /staging/pet-society/res
   ```

   Publish the generated `sdUOjb0FwR` and `iEZxrLoUmL` over the staged copies.
   The helper refreshes the resource-config byte count and prints SHA-256
   digests. Record deployment-specific digests for `PENDING_PROVISION` entries
   in the deployment manifest. Verify the loader and asset packs before use.
3. Set `FA_PET_SOCIETY_STATIC_DIR` to an absolute read-only staging directory
   containing `loader.swf` and the three catalogs under `assets/`.
   The image verifies catalog hashes before loading the zlib XML items
   (`YMtWIOks1W`) and collaborative items (`A5Ktfpl8gu`) plus plain XML rewards
   (`nioCoUxmRd`). Only the loader is served from this mount, at the authenticated
   Title origin. The binary endpoint is on that same origin at `/api`.
4. Build with repository-root context and attach to the existing
   `flash-arcade-internal` network. The service exposes only internal port 5055.

   ```sh
   docker compose -f titles/pet-society/docker-compose.title.yml up -d --build
   ```

## Verification

Run from the repository root. Host tests use the standard library and adapter kit.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
python -m unittest discover -s titles/pet-society/tests -p "test_*.py" -v
node infra/scripts/validate-titles.mjs --run-tests --only pet-society
python titles/pet-society/run_local.py --smoke
```

The last command and Docker build run `tests/native_smoke.py` against Flask,
the patched upstream codec, real seed and native handlers. This repeats the
grant tests on native saves and checks that changing the length of a balance
or Paw Points varint preserves every unrelated byte. The suite uses a synthetic
catalog entry and loader stub and needs no CDN credentials.
See [patch notes](patches/README.md) for the integration points and RPC limits.
