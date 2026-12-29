# Wild Ones for Flash Arcade

Tier 2, v1. The Web Client Runtime is Ruffle WASM. The Docker build checks out the server sources and dependency locks from [the active fork](https://github.com/tayyipayazkarakuran/wild-ones-turkiye-private-server/tree/94c6a6b94e5b0b86f115f7b0e915ac6b79c1cdb1) at `94c6a6b94e5b0b86f115f7b0e915ac6b79c1cdb1` (`94c6a6b`).

The active fork is **unlicensed**. Its package metadata does not establish a repository license. The original 2011 reference at `krutt/Wild-Ones` redirects to [drwcx/Wild-Ones](https://github.com/drwcx/Wild-Ones). That repository lacks a LICENSE file and has an MIT header in app.js. Flash Arcade treats this Title as strictly non-commercial preservation under ADR 0004. Rights to the client and art remain separate. The Title can be taken Offline independently.

## Request and save boundaries

Caddy redeems Launch Tickets at the Core API and blocks public health probes. It removes incoming X-FA headers, runs forward_auth on HTTP and WebSocket upgrades, and removes cookies before proxying. The adapter verifies the shared gateway HMAC and Title slug again. Only the verified Player ID selects a Game Save. The gateway supplies the display name separately from the signed payload. Caddy's header replacement and the private network are required.

* GET `/play` rotates a five-minute random snum, closes previous bridges and serves FlashVars. The upstream web entry point, password forms, bcrypt, wo_session and save imports are absent. Keep **one web replica and one TCP replica**. Active sockets and per-Player launch queues live in memory. After a web restart, reload the page.
* Ruffle socketProxy maps the movie's legacy socket host aliases and the Title host to same-origin `wss://wild-ones.play.<domain>/socket`. Only the adapter connects to `title-wild-ones-game:8000`. It rebuilds the POST preamble and parses six-digit byte lengths across message boundaries. Lobby logIn requires the current snum. The engine issues a separate room ticket scoped to the launch for start_server_connect. Established matches can outlive the lobby token.
* GET `/api/profile` reads the caller's inventory. POST `/save/reset` with JSON `{"confirmed":true}` replaces it with the native starter profile. Reload after the 204 response. The unique Player ID stays fixed while a new numeric engine ID prevents late writes to the reset Game Save. Back up the dedicated `fa_wild_ones_mongo_data` volume daily with encrypted off-box retention per ADR 0013.
* GET `/api/friends` lists only current Friends who have launched this Title. Create a named room in the movie, select a Friend in the page header and choose Invite to room. POST `/api/invites` accepts a recipient Player ID. The adapter gets the room name from the engine's owner ticket. Invitations appear beside the sender in the recipient's menu for the ticket's remaining lifetime (up to ten minutes). Enter that name in the movie's Join dialog. The engine checks Friend membership on named joins and again on game connection. Public quick play, leaderboard lookups and bot.controller.js remain available.
* Internal GET `/health` checks MongoDB and TCP readiness. Asset delivery needs a separate browser smoke test.

## Provision and deploy

1. Stage authorized files outside Git at `${FA_ASSET_CDN_BASE_URL}/wild-ones/` using the paths in `assets.manifest.json`. Verify the v26 digest against the manifest. Record and verify the remaining pack digests at provisioning time. PENDING_PROVISION entries have no verified digest yet. Keep the optional legacy movies offline.
2. Publish Ruffle 0.4.1 with its matching JS chunks, license notices and WASM files served as application/wasm. Permit HTTPS CORS reads from the Title origin. Serve gamewo-v26.swf and the case-sensitive assets and images trees, including the legacy preview GIF aliases and empty midgrounds expected by the pinned web server. The adapter redirects those requests without forwarding identity fields or query parameters. Only publish static game resources on this CDN.
3. Set `FA_WILD_ONES_ASSETS` to the absolute host path of a read-only mirror containing `assets/json/*.dat` and `images/` from the same release. The engine validates map files locally and decodes terrain masks. Configure `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET` and the HTTPS `FA_ASSET_CDN_BASE_URL` in the deployment environment.
4. Build from the repository root. The Compose file uses its own directory as the relative path base. With the platform network running, use `docker compose -f titles/wild-ones/docker-compose.title.yml up -d --build`. Only the web service joins flash-arcade-internal on 5058. MongoDB 8.2 and the TCP engine share a Title-private network. No ports are published.

## Verification

Run from the repository root with Node 26.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/wild-ones/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only wild-ones
```

The standalone tests use real HTTP, upgrade requests and loopback TCP. They substitute a duplex stream for the WebSocket codec after upgrade and in-memory collections for MongoDB. For a deployment smoke test, launch two Friends and a non-Friend through the gateway, exercise public and named rooms, then relaunch the first Player and check that the old socket closes.
