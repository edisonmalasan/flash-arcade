# Social Empires

Tier 1, v0.2 Desktop tracer bullet. The launcher supplies Flash Player 32 through
`ppapi-kiosk`. The Emulator is [AcidCaos/socialemperors at f642e0b](https://github.com/AcidCaos/socialemperors/tree/f642e0bae5a341f48e73b58f2e6d33a8436992c1)
(GPL-3.0). The image retains the upstream license. Game assets and runtime
binaries are distributed separately.

## Request and save boundaries

Caddy sends `/_fa/redeem` to the Core API, checks each Title Session with
`forward_auth`, and removes cookies before proxying to the Emulator. The WSGI
Game Adapter verifies the signed headers with the shared Python kit. The only
unsigned endpoint is the internal `GET /health`. It probes the save volume
and reports HTTP 200 or 503. CDN availability is outside this check.

The [overlay](patches/README.md) replaces the Flask entry point. Waitress runs
one process with 16 threads on `0.0.0.0:5051`. Keep **one process and one replica** per
`fa_social_empires_data` volume. Each command batch runs under the kit's
per-Player lock, then the kit flushes and atomically replaces
`/app/saves/<player-id>.save.json`. Include this volume in daily encrypted
off-box backups. The image runs as UID/GID 10001.

The browser may cache shared game assets privately for one day. Serve ETags
from the CDN so the proxy can answer conditional requests while streaming
assets. Local files use size and modification time. Version asset URLs when
replacing files that need to reach clients immediately. The adapter prepares
plain and gzip config at startup and requires revalidation on reuse. Restart
the adapter to pick up config changes. Player responses remain uncached.

Ruffle selects medium quality when the fitted stage exceeds 760 by 600
physical pixels at launch. At native size or smaller it selects high quality.
The adapter guards redundant `gotoAndStop` calls in `IsoElement.controlAnimation`
in memory for the pinned client SWF (never modifying stored assets). Set
`FA_SOCIAL_EMPIRES_FRAME_PATCH=0` to disable this optimization.

The signed Friend list selects existing saves by ID. NPC villages are also
visible. Arthur variants and quests stay directly visitable by their static
IDs. Friend visits expose a map and public Player fields and omit private
state and the Friend's own Neighbor list. The login page, picker, imports and
raw save downloads have no routes.

After platform approval, a trusted internal caller can post JSON
`{"confirmed":true}` to `/_fa/reset` with signed headers for the affected
Player. Caddy blocks both reset and health externally. The Core API's existing
reset approval flow still needs to call this hook. It currently records the
approval and cooldown only.

## Admin Grants

The Core API revokes the active Title Session before dispatching an Admin Grant.
Caddy returns 404 for public `/_fa/internal*` requests. The internal
`POST /_fa/internal/admin-grant` route verifies the kit's dedicated grant HMAC,
including the target, resource, amount and grant identifiers. The Core API
owns authorization and the audit reason. The shared signature omits the reason,
so the adapter uses it only for request validation.

The [manifest](title.manifest.json) sets these positive integer limits. They
are conservative operating limits chosen to leave room for subsequent rewards
in signed 32-bit client counters. Existing balances above a cap are never clipped.

| Resource key | Native balance | Per grant | Maximum resulting balance |
| --- | --- | ---: | ---: |
| `coins` (gold) | `maps[0].coins` | 1–100,000 | 10,000,000 |
| `wood` | `maps[0].wood` | 1–25,000 | 5,000,000 |
| `food` | `maps[0].food` | 1–25,000 | 5,000,000 |
| `stone` | `maps[0].stone` | 1–25,000 | 5,000,000 |
| `cash` | `playerInfo.cash` | 1–100 | 10,000 |
| `potion` | `privateState.potion` | 1–5 | 100 |

At `f642e0b`, `villages/initial.json` defines these counters and
`get_player_info.py` loads map zero. The cost and collection handlers in
`engine.py` identify the four local resources and empire-wide cash.
`command.py` purchases and spends graveyard potions independently of the unit
arrays. Grants update just the counter, avoiding the XP side effect of
collection and the cash cost of a potion purchase.

All other keys are excluded. XP, level, tutorial completion, missions, quest
state, bonus counters, timers and dragon, monster or rider steps advance
progress. Map selection, expansions, raw maps, items, gifts, purchases and
collections depend on related data. The pinned command handler lacks purchase
logic for mana and survival lives, and spell state depends on unlocks. Player
identity, raw private state and grant receipts are server-owned. Neither
`itemId` nor `characterId` is accepted except as null or absent.

The same per-Player lock serializes grants, gameplay and resets. A missing
save returns `404 GAME_SAVE_NOT_FOUND`. The adapter checks the owner, home
map and balance before committing the increment and a top-level
`_faAdminGrants` receipt in one atomic replacement. Receipts stay out of
gameplay responses and survive resets. A retry returns the original balances
with `idempotentReplay: true`. Reusing an ID for another actor, resource or
amount on that save returns 409.

## Run locally without Docker

Use Git and Python 3.13+ with pip from the repository root. Set
`FA_GATEWAY_HMAC_SECRET` to the same secret as the local Core API. For isolated
testing, this PowerShell example generates a secret if one is missing.

```powershell
if (!$env:FA_GATEWAY_HMAC_SECRET) {
  $env:FA_GATEWAY_HMAC_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
}
python titles/social-empires/run_local.py
```

Each launch fetches the pinned server from GitHub, applies the patch and installs
`waitress==3.0.2` and `jsonpatch==1.33` into a temporary `deps/` directory
using pip. Saves persist in `FA_DATA_DIR` (default `~/.flash-arcade/social-empires/saves`).

The server binds to `127.0.0.1` using `FA_PORT`, then `PORT`, then `5051`.
Check `http://127.0.0.1:5051/health` at the default port. Gameplay requires
signed gateway headers. The client uses `FA_TITLE_ORIGIN` when set, otherwise
`http://social-empires.play.localhost:<FA_EDGE_PORT>` if the edge port is set,
or the loopback listener for direct testing. Point `FA_ASSET_CDN_BASE_URL`
at the provisioned HTTPS CDN to load the client.

## External assets

1. Set `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET` (same value as the API) and
   `FA_ASSET_CDN_BASE_URL` (HTTPS) in the deployment environment. Compose
   derives `FA_TITLE_ORIGIN` from the domain.
2. Provision the four objects in [assets.manifest.json](assets.manifest.json)
   under the CDN base. Replace each `PENDING_PROVISION` with the trusted
   object's SHA-256 digest before relying on the sync check. The shared sync
   script fetches every declared object, including the optional fallback pack.
3. Publish the expanded SocialPoint tree at `social-empires/assets/`, retaining
   `flash/SELoader.swf`, `flash/SocialEmpires0926bsec.swf`, `swf/`, and
   `img/profile/1025.png`. Publish any extra mirrored files at
   `social-empires/fallback/` using the same relative paths. Extraction is a
   provisioning step. The authenticated same-origin proxy streams individual
   files, tries the fallback only on 404, and never forwards credentials.
4. Check paths with `node infra/scripts/sync-assets.mjs --dry-run`. Run again
   without `--dry-run` to download and verify the provisioned objects.

## Deployment

Use Compose with support for `!override` to replace the base bridge declaration
with the external network. Ensure `flash-arcade-internal` exists first. Run
from the repository root with the infrastructure file first for build context
resolution.

```sh
docker compose --env-file .env -f infra/docker-compose.yml -f titles/social-empires/docker-compose.title.yml config --quiet
docker compose --env-file .env -f infra/docker-compose.yml -f titles/social-empires/docker-compose.title.yml up -d --build title-social-empires
```

With the API, Caddy and CDN provisioned, launch through Desktop and verify
that `/play.html` loads both movies, commands persist across a relaunch, and
removing a Friend removes access on the next request.

## Verification

Run from the repository root. The Python suite uses the real WSGI routes,
adapter kit and temporary saves with a small command test double. It needs
only the standard library. Docker and Flash are unnecessary for these checks.

```sh
python -m unittest discover -s titles/social-empires/tests -p "test_*.py" -v
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node infra/scripts/validate-titles.mjs --run-tests --only social-empires
```
