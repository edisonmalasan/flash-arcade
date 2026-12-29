# FarmVille for Flash Arcade

This Tier 1, v1 Title uses [AcidCaos/farmvillage](https://github.com/AcidCaos/farmvillage/tree/2dc25ca24032041a8b68d299b861eb2d4d449653) at `2dc25ca24032041a8b68d299b861eb2d4d449653` (`GPL-3.0`). The image includes upstream's LICENSE. The client and archived assets remain external. Desktop launches use Flash Player 32 in the PPAPI kiosk at `/play.html`.

## Deployment

Build with the repository root as Docker context. Compose expects the existing external network `flash-arcade-internal`, `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET`, `FA_ASSET_CDN_BASE_URL` (HTTPS, port 443) and `FA_FARMVILLE_ASSETS` (an absolute host directory). The service runs as UID 10001. Mount the startup files read-only and grant that UID write access to the isolated `fa_farmville_data` volume at `/app/saves`. Run one replica and one Waitress process. The locks are process-local. Include the volume in daily encrypted off-box backups.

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
