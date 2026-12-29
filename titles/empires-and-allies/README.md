# Empires & Allies

Tier 1, v0.1. This Game Adapter targets [Raise the Empires](https://github.com/AcidCaos/raisetheempires/commit/2065a43feaac21febbd4b376f783905ba012213b) at `2065a43` (GPL-3.0). The Web entry is `/ruffle.html`. The PPAPI kiosk can load `/home.html` on the same authenticated origin for Flash Player 32.

## Request and save lifecycle

Caddy handles Launch Ticket redemption through the API and forwards the eight gateway headers. The outer WSGI middleware checks the signature, slug, required headers and timestamp before Flask opens a session. It discards cookies and query parameters. Only the host pages, asset paths, AMF gateways, stats acknowledgement and explicit reset are allowed. Socket.IO is initialized for Emulator logging, but its debug transport is closed to clients.

One threaded Gunicorn worker owns the per-Player reentrant locks. Keep one replica per volume. The lock spans the full Flask load, dispatch and successful AMF save. The adapter stores native MessagePack state with the upstream BattleContext hooks in `/data/save.db` on `fa_empires_and_allies_data`. Its own `saves` table maps each unique Player UUID to a stable numeric client ID above the NPC range. Session renewal preserves that ID. The schema starts empty and does not import local Flask sessions.

Player-owned Neighbors come from indexed lookups of accepted Friend IDs with existing saves. Static islands come from the pinned Emulator. Other Players' snapshots are read-only. Visiting works, but upstream tending and PvP changes to someone else's island are discarded. Identity and Friend data for ExternalInterface use Jinja JSON encoding. Both AMF endpoints bind the actor after upstream Ruffle normalization and validate direct world visits against the current projection.

To reset, send an authenticated same-origin `POST /_fa/reset` with `X-Confirm-Reset: empires-and-allies`. This clears only the caller's state, returns 204 and preserves the numeric ID. Reload the page to initialize the island again. Back up the volume daily using SQLite's online backup API and retain encrypted copies off-box per ADR 0013.

The internal `GET /health` runs a rolled-back SQLite write and returns 200 or 503. Caddy returns 404 publicly. The probe checks storage only.

## External assets and deployment

1. Mirror the files and directory trees in [assets.manifest.json](assets.manifest.json) under `${FA_ASSET_CDN_BASE_URL}/empires-and-allies/2065a43/`. Use the pin's complete custom 9-slice Ruffle bundle, patched Web SWF, Desktop tracer2 SWF, settings XML and game asset tree. Keep the Ruffle license files. The paths ending in a slash are prefixes.
2. Sync that prefix to a directory outside Git, preserving relative paths. Set `FA_EA_ASSET_DIR` to its absolute host path. It must contain `assets/` and `templates/js/ruffle/`, readable by UID 10001. Compose mounts both read-only. The Emulator needs `assets/29oct2012/en_US.xml` at startup. The client loads assets on the Title origin. No runtime download or CDN credentials are required inside the container.
3. The manifest uses `PENDING_PROVISION` until the operator supplies verified digests. Verify mirrored files against trusted SHA-256 values before deployment. For directory entries, verify a per-file checksum inventory and record the inventory digest.
4. Set the same `FA_GATEWAY_HMAC_SECRET` as the API, configure `FA_DOMAIN` and start the core stack first so the external network `flash-arcade-internal` exists. The Compose alias `ea-gateway` avoids redefining the core bridge driver when files are merged. Run from the repository root.

```sh
docker compose -f infra/docker-compose.yml -f titles/empires-and-allies/docker-compose.title.yml up -d --build title-empires-and-allies
```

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
