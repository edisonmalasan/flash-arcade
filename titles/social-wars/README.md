# Social Wars

Tier 1, wave v1. The Emulator is [AcidCaos/socialwarriors at c3fceeb](https://github.com/AcidCaos/socialwarriors/tree/c3fceeb1f8e93734a293b9bc25ae6025656f6822)
(GPL-3.0). Desktop uses Flash Player 32 through `ppapi-kiosk`. Ruffle hangs
while loading buildings ([ruffle#24594](https://github.com/ruffle-rs/ruffle/issues/24594)).

## Request and save handling

Caddy routes Launch Ticket redemption to the Core API. It authenticates game
requests, copies the signed gateway headers and removes cookies before proxying
to `title-social-wars:5052`. Only the internal `GET /health` bypasses signature
verification. The public health path returns 404.

The [overlay](patches/README.md) runs the upstream command engine under a
standard-library WSGI adapter served by Waitress. It uses the verified Player ID
for FlashVars, commands and the single canonical Game Save. The legacy `user`
field on `get_player_info.php` selects a read-only visit. Both the Neighbor list
and direct visits require a current accepted Friend or a static village. Friend
visits omit private state. General Mike and quest maps use the pinned fixtures.

Run **one process and one replica** per volume. The shared Python adapter kit
holds a per-Player reentrant lock through each update, flushes a temporary JSON
file and replaces the original atomically. Back up `fa_social_wars_data` daily
to encrypted off-box storage per ADR 0013. The only reset operation is an
authenticated `POST /_fa/reset` with header `X-Confirm-Reset: social-wars`.
It overwrites only the caller's Game Save. No save picker or import is mounted.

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
