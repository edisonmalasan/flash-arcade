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
   before parsing game input. Internal grants use their own HMAC. Only
   the internal health probe is unauthenticated.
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

## Progress-safe Admin Grants

Core revokes the active Title Session and signs an internal JSON
`POST /_fa/internal/admin-grant`. The adapter uses the shared
`verifyAdminGrantHeaders` and strict request schema. Player credentials
alone cannot authorize this endpoint. Public `/_fa/internal*` returns 404.

| Key | Balance in the existing main yard | Per grant | Maximum resulting balance |
| --- | --- | --- | --- |
| `shiny` | Shiny in `credits` | 1–1,000 | 1,000,000, unlocked Players only |
| `r1` | Twigs in `resources.r1` | 1–100,000 | Lower of 25,000,000 and available storage |
| `r2` | Pebbles in `resources.r2` | 1–100,000 | Same |
| `r3` | Putty in `resources.r3` | 1–100,000 | Same |
| `r4` | Goo in `resources.r4` | 1–100,000 | Same |

These are conservative adapter limits. BYM's `save.model.ts` stores a
nonnegative integer for credits and JSONB for materials. `BASE.as` loads
Shiny with an AS3 `int` conversion and sends resource deltas plus capacities.
The adapter accepts only nonnegative stored integers within signed 32-bit
range. It rejects invalid or overflowing changes without clipping.

For materials we take the lower of the saved `rNmax` and the permanent
capacity from `BASE.CalcResources` and `YARD_PROPS.as`. Each material gets
10,000 plus 7,500 per level-one storage silo (building type 6), doubling per
level through level 10. Unfinished silos, packing, buffs and outposts add
no grant headroom. A yard without a layout reserves 1,600 each for the
initial Twigs and Pebbles deposited by Flash. A grant never increases a cap.

**Excluded state** includes XP, points, base value, level, stats, tutorial,
quests, achievements, events and rewards. Buildings, layout, damage, stored
harvests, monsters, housing, champions, research, inventory, purchases,
Shiny locks, alliances, attacks, protection, outposts and world cells remain
under native gameplay control. Inferno materials are excluded because
`createInfernoSave` replaces `iresources` with uncapped starter values and
`infernoModeBuild` and `infernoSave` copy balances between yards. No item,
character, raw JSON or arbitrary field selection is accepted.

The transaction takes the gameplay Player lock and a grant ID lock, then
locks the linked User and main Save rows. Both owner IDs must match.
Missing yards return `404 GAME_SAVE_NOT_FOUND` without creating a save.
After validation the adapter retires the projector session, removes both
tokens and closes registered chat. PostgreSQL updates just the selected
scalar and inserts the receipt in `bym.fa_grant_receipt` in one commit.
Concurrent retries return the original balances with `idempotentReplay: true`,
even after reset. Reusing an ID for a different operation returns 409.
Core owns the audit reason, which is outside the shared signature. If a
write fails after revocation, the Player may need to relaunch.

## Local development without Docker

Build the shared package first. Set `FA_GATEWAY_HMAC_SECRET` to match the
local Core process. From the repository root, start the Node 26 harness with

```sh
pnpm --filter @flash-arcade/shared build
node titles/backyard-monsters/local.mjs
```

This binds to `127.0.0.1:5054` by default. Override `PORT` for a separate
instance and `FA_BYM_LOCAL_DB` for the SQLite test store (default
`fa-bym-local.sqlite` in the OS temporary directory). Tokens live in memory.
The harness runs the real adapter checks and grant logic with test handlers
for `/api/v1/player/getinfo` and `/base/load`. After signed launch, send
`{"type":"build","baseid":"0"}` to the latter to create a test yard.
Health reports SQLite and memory. Use the native service for gameplay and chat.

For the full Emulator, supply dedicated local `DB_NAME`, `DB_USER`,
`DB_PASSWORD`, `REDIS_URL`, `FA_BYM_JWT_SECRET` and the gateway secret.
PostgreSQL defaults to `127.0.0.1:5432`. The database user must be able
to create the schema and `pg_trgm`. Stop the harness first. With Git
and npm available, run

```sh
npm exec --yes --package=bun@1.4.2 -- bun titles/backyard-monsters/native.mjs
```

The runner prepares the pinned server under the OS temporary directory,
applies the overlay and runs it on loopback. Reserve ports 3001 for Koa
and 3010 for internal chat. Set `BASE_URL` to the Title origin when using
the local gateway. Set `FA_ASSET_CDN_BASE_URL` for actual Desktop launches.
Both runners use a non-resolving asset placeholder when it is unset.

## Deployment and external assets

The launch payload points directly at the asset CDN. The adapter only
redirects authenticated fallback requests for the two SWFs, `/assets/` and
`/gamestage/`. Browsers may reuse that location privately for five minutes.
Launch, gameplay, health and administrative responses stay uncached.

Configure the following on the **asset origin** under `/backyard-monsters/`.
The title proxy never sees the file bodies and cannot validate them.

- Give the versioned game SWF a long lifetime only if its URL changes with
  every build. Give the replaceable loader and extracted assets a short
  lifetime such as `Cache-Control: public, max-age=300, must-revalidate`.
- Serve file validators and return a bodyless 304 for matching
  `If-None-Match` requests. A validator must change when the file changes.
- Enable gzip for compressible text such as XML, JSON and language files
  with `Vary: Accept-Encoding`. Skip already compressed SWFs, images and
  audio. Keep the existing Flash access policy and byte-range support.

To check a deployment, request a file directly without credentials, then
repeat the GET with its ETag. Check both SWFs and a language file. The
second response should be 304. Check the CDN separately from the private
redirect, which has no knowledge of the current asset contents.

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

The Node tests use in-memory doubles and transactional SQLite, including
receipt failure and restart checks. For a full native smoke test use
**disposable** PostgreSQL and Redis instances with the local settings above
and run

```sh
npm exec --yes --package=bun@1.4.2 -- bun titles/backyard-monsters/native.mjs --smoke
```

This creates Players, writes and resets a yard, and tests native HTTP,
WebSocket revocation, all five grants and concurrent replay. It bypasses
Caddy and requires no SWFs. The smoke test leaves records in the test DB.
