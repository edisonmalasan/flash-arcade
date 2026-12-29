# Pet Society

Tier 2, v1, Desktop only. The `ppapi-kiosk` runner hosts Flash Player 32 at
`https://pet-society.play.<domain>/index.html`. The image builds the GPL-3.0
[DexterX12/mascotsociety Emulator](https://github.com/DexterX12/mascotsociety/tree/1c6de796c53d36a701b2783eb84e47e7e23b4bdb)
at `1c6de79` and includes its license. Keep client assets and the runtime outside Git.

## Identity and Game Saves

Caddy forwards Launch Ticket redemption to the API, blocks public health probes,
and authenticates game requests on the private network. The Game Adapter verifies
the gateway HMAC before reading the RPC body. Only a signed empty Friend list
can survive omission of the empty header. The Title origin comes from deployment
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
returns 200 or 503. It does not probe the remote CDN.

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
```

The Docker build additionally runs `tests/native_smoke.py` against Flask,
the patched upstream codec, real seed and native handlers. This test uses a
synthetic catalog entry and loader stub, so it needs no CDN credentials.
See [patch notes](patches/README.md) for the integration points and RPC limits.
