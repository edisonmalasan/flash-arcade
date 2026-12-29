# Backyard Monsters

Tier 2, wave v1. Desktop uses the Flash Player 32 standalone Projector through
`flash-projector`. Ruffle has a reported wgpu crash (ruffle#22654).

The Emulator is [BYM Refitted](https://github.com/bym-refitted/backyard-monsters-refitted/tree/4be7fb255297139f5eaf8dfeadaf811760d9e49a)
at `4be7fb2` (`4be7fb255297139f5eaf8dfeadaf811760d9e49a`).
The [companion launcher](https://github.com/bym-refitted/backyard-monsters-refitted-launcher)
is a protocol reference only.

**PolyForm Noncommercial 1.0.0 applies to the upstream Emulator.**
Operate strictly non-commercially under ADR 0004. No ads, paid perks,
subscriptions or commercial crowdfunding. The image retains the upstream
LICENSE at `/app/LICENSE`. Game assets and proprietary runtimes require
separate provisioning outside Git.

## Desktop launch

1. Desktop redeems the single-use Launch Ticket at
   `https://backyard-monsters.play.<domain>/_fa/redeem?ticket=…`. Retain
   `fa_title_session` in the wrapper's Title-only cookie jar. Follow the
   redirect to `GET /launch` once.
2. Caddy strips client-supplied gateway headers and calls Core forward auth.
   The Game Adapter checks the shared HMAC, Title slug and five-minute skew
   before parsing game input. Only the internal health probe is exempt.
3. Launch returns JSON with `serverUrl`, `token`, `language` (English, `en`),
   `loaderUrl`, `gameUrl`, `assetUrl` and `chatUrl`. Supply the first three
   parameters to the loader in memory. Keep credentials out of URLs and logs.
4. The external input wrapper must attach **both** the Title cookie for
   Caddy and `Authorization: Bearer <game JWT>` for BYM to Title-origin
   game calls, including `/init`, `/api/<version>/player/getinfo` and the
   `wss://…/chat` upgrade. Never send credentials to the CDN. The wrapper
   must bridge the Projector chat transport to WSS. No public TCP policy
   server or direct access to container ports is required.
5. Redis stores the one-hour game JWT at
   `user-token:game:<playerId>:<sessionId>`. Its native session claim uses
   a digest so Flash cannot recover the gateway bearer. Relaunch to renew.
   Replacing a session retires its key, invalidates old chat credentials and
   closes the registered socket. Chat frames recheck the current JWT.
   The native chat auth frame also needs the matching numeric user ID and
   the chat token from base load.

## Persistence and Friends

The signed Player UUID maps to a unique synthetic `<uuid>@player.invalid`
in the private BYM database. Its generated numeric ID owns the Game Save.
The username is display data. Password registration, local sign-in, Discord
login, save imports and native Friendship changes have no exposed routes.
The compatibility flag for map access is set after gateway and game checks.

A PostgreSQL transaction and advisory lock per Player serialize game requests,
creation and reset. BYM's partial unique index enforces one main yard.
Inferno and outposts belong to that same Game Save. Transfers check both
yards. A native attack on another Player must first pass BYM's attack
controller, then match a seven-minute Redis record for the attacker, Title
Session, yard, owner and native attack ID. Visits expose a limited scene.
Direct Friends, Neighbors and gift recipients use signed mutual Friends who
have launched the Title. NPCs and native competitive world maps remain separate.

To explicitly reset, send `POST /save/reset` with both credentials,
`Content-Type: application/json` and `{"confirm":"RESET"}`. Replace the game
JWT with the returned token and reload the default yard. Reset removes owned
yards, map cells, map progress, event progress and incoming gifts. The native
Player ID, alliance membership and mail remain. Back up the private volumes
before operational changes.

## Deployment and external assets

Set `FA_DOMAIN`, `FA_GATEWAY_HMAC_SECRET`, `FA_ASSET_CDN_BASE_URL`,
`FA_BYM_DB_PASSWORD` and an independent random `FA_BYM_JWT_SECRET`.
Provision the manifest's five artifacts and replace each `PENDING_PROVISION`
with its verified SHA-256 before distribution. Publish `gameloader.swf`,
`bymr-4be7fb2.swf` and the extracted static pack under
`${FA_ASSET_CDN_BASE_URL}/backyard-monsters/`. Configure the loader for the
versioned SWF and the CDN for the expected Flash access policy. The Desktop
runtime bundle must supply and verify the Projector and input wrapper.
The Title image contains the server and adapter only.

From the repository root with the external `flash-arcade-internal` network available, run

```sh
docker compose -f titles/backyard-monsters/docker-compose.title.yml up -d --build
```

Run one Title service instance. On first boot it creates the BYM schema and
applies migrations. PostgreSQL and Redis only join the private network and
persist to `fa_backyard_monsters_pg_data` and `fa_backyard_monsters_redis_data`.
Caddy routes HTTP and WebSocket upgrades to internal 5054. The same guarded
chat handler listens on internal 3010. Koa listens only on container loopback.
Internal `GET /health` checks PostgreSQL and Redis (200 or 503). Caddy returns
404 for public probes.

## Verification

Run from the repository root with Node 26 and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/backyard-monsters/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only backyard-monsters
```

The Node tests exercise the middleware with in-memory storage doubles.
For a live smoke test, run `bun titles/backyard-monsters/tests/live.mjs`
with Bun 1.4.2 in the same network namespace as a disposable local service.
Set `PORT` and its test-only `FA_GATEWAY_HMAC_SECRET`. The script creates
two temporary Players, writes and resets a yard, and tests native HTTP and
WebSocket controllers. It bypasses Caddy and requires no SWFs.
