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

## Progress-safe Admin Grants

Grants apply to existing MongoDB `users` documents. At 94c6a6b, `shared/profile.js` initializes gold to 200 and treats to 15. The lobby purchases in `game/handler.js` and match settlement in `game/slot.js` use these independently of XP. Both currency ceilings leave room for subsequent rewards within signed AS3 32-bit integers. A grant exceeding a limit fails in full.

| Resource | Per grant | Maximum resulting balance |
| --- | ---: | ---: |
| Gold (`gold`) | Add 1–10,000,000 | 100,000,000 |
| Treats (`treats`) | Add 1–10,000,000 | 100,000,000 |
| Player Level (`level`) | Set 1–999 | 999 |

The engine derives Player Level from XP. New saves store zero for both fields and start at playable level 1. The receipt reports the level derived from the previous XP because match rewards can leave the stored level stale. Setting a level replaces both fields and discards progress within the level, even when setting the same level. It does not award items or change pets or stats.

The first 100 XP thresholds in `adapter/levels.mjs` come from the v26 `assets/json/Levels.dat` catalog. The pinned `shared/levels.js` adds 5,580 XP per level after level 100 (167,497 XP). Level 999 starts at 5,183,917 XP. At 5,189,497 XP the engine jumps directly to 1001, so 999 ends the contiguous admin range. Recheck these thresholds when changing the catalog or server pin.

There is no standalone coins field. Pet gold tracks earnings. Stat points and the compact st field are coupled to stat allocation. The allowlist excludes both, plus raw XP, tutorials, quests, login streak, skills, pets, combat stats, medals, weapons, durability, food, inventory, maps, flags, memberships, promotions, gift timers, match state and transaction history. See `adminGrants.excludedFields` in the Title manifest. No item or character IDs are accepted.

The Core API audits requests and checks the Title Session under `reject_if_active`. Caddy blocks public `/_fa/internal*`. Internal POST `/_fa/internal/admin-grant` verifies the shared Admin Grant HMAC and strict request schema. A missing save returns 404. The adapter also returns 409 while any bridge for the target is open. Closing a tab may leave the Core Title Session active until revoked or expired.

Lobby and game clients cache balances. Disconnect removes clients without an unconditional profile flush, but `persistLobbyPlayer` can start asynchronous whole-profile saves and match settlement has a snapshot fallback. The patch compares the last grant marker on those writes. An old snapshot cannot overwrite a newer credit. Normal purchase debits and match rewards use atomic increments. The adapter queues grants with launches and resets and blocks upgrades during the write.

A single journaled MongoDB update checks the numeric profile ID, prior balance (both level and XP for level changes) and unused grant ID. It increments the currency or sets level and XP, appends a receipt and advances the marker. A unique sparse index prevents reuse across Players. Exact retries return the original before/after values even after a reset, which retains receipts. Conflicting retries return 409. Keep one web replica.

## Local Node 26 runner

From the repository root, set `FA_GATEWAY_HMAC_SECRET` to the same development secret as the Core API and run

```sh
pnpm --filter @flash-arcade/shared build
node titles/wild-ones/local.mjs
```

The runner uses Git and npm to stage only the pinned server code and dependencies outside Git. By default it starts a real loopback MongoDB 8.2.1 with persistent WiredTiger storage. The first run downloads the MongoDB distribution unless you set `MONGO_URI` to a dedicated instance. Use a separate database for testing. The local database name defaults to `wild_ones_local` and can be changed with `DB_NAME`.

* `FA_WILD_ONES_DATA_DIR` defaults to `fa-wild-ones-local` under the OS temporary directory. Use an absolute writable path outside the repository. Optionally point `FA_WILD_ONES_UPSTREAM` to a Git checkout containing the pinned commit.
* HTTP listens on 127.0.0.1 with `FA_WILD_ONES_PORT` defaulting to 5058. The private TCP port is ephemeral unless set with `FA_WILD_ONES_GAME_PORT`. The dev edge defaults to `http://wild-ones.play.localhost:8080`. Set `FA_EDGE_PORT` or `TITLE_ORIGIN` to match your setup. Launch via the hub so the edge signs HTTP and socket requests.
* With no `FA_WILD_ONES_ASSETS`, the local page explicitly shows a lobby-only diagnostic. It uses a real WebSocket, TCP login and native profile and only permits login and ping. Health confirms storage and TCP connectivity. For gameplay, set `FA_WILD_ONES_ASSETS` to the external tree described below. Without a CDN URL the same directory must also contain `gamewo-v26.swf` and the complete `ruffle/` distribution. Local HTTP uses ws and production HTTPS uses wss.
* In a second shell with the same local settings, run `node titles/wild-ones/tests/live.mjs` against a disposable runner. It creates a random Player and exercises missing-save handling, native login, socket conflicts, both grants, replay and a fresh login. This directly checks the internal adapter with test signatures. Only the Core API provides administrator authorization and audit logging.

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
