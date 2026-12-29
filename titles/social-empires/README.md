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
one threaded process on `0.0.0.0:5051`. Keep **one process and one replica** per
`fa_social_empires_data` volume. Each command batch runs under the kit's
per-Player lock, then the kit flushes and atomically replaces
`/app/saves/<player-id>.save.json`. Include this volume in daily encrypted
off-box backups. The image runs as UID/GID 10001.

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
