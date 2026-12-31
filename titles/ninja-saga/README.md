# Ninja Saga for Flash Arcade

Tier 2, v1. The [MIT Emulator](https://github.com/pseudownload/Ninja-Saga-Private-Server/tree/ecf9012d885d1c89fd5f42791eed4f37f90f2edd) is pinned to `ecf9012` (`ecf9012d885d1c89fd5f42791eed4f37f90f2edd`). Desktop uses Adobe AIR 51.1 via the `adobe-air` runner. The upstream `application.xml` also declares mobile profiles for possible post-v0 Android delivery. The MIT license covers the Emulator code. Provision the runtime, client and game assets separately for non-commercial use.

## Deploy

1. Stage verified external files using [the AIR and QoL Tools instructions](patches/README.md). Set `FA_ASSET_CDN_BASE_URL` to the HTTPS storage root. The adapter appends `/ninja-saga/`. Replace each `PENDING_PROVISION` with a verified SHA-256 digest before distributing a bundle. Directory entries describe packs. Record each pack's digest and verify its file inventory during provisioning.
2. Start the core network and Caddy with the Title snippet. Supply the platform's `FA_DOMAIN` and `FA_GATEWAY_HMAC_SECRET`, an independent `FA_NINJA_SAGA_MYSQL_PASSWORD` and a Laravel `FA_NINJA_SAGA_APP_KEY` (`base64:` followed by 32 random bytes encoded as Base64). Never put deployment secrets in Git.
3. From the repository root run `docker compose -f titles/ninja-saga/docker-compose.title.yml up -d --build`. Use one replica of each service. Only `title-ninja-saga:5059` joins the platform network. MySQL 8.4, PvP on 3000 and chat on 3002 share the Title-private network. No host ports are published.
4. Start with an empty `fa_ninja_saga_mysql_data` volume. First startup runs Laravel migrations and seeds the native catalog once. Back up this volume daily with 14–30 days of encrypted off-box retention. Restore only as an operator. No Player import, save picker, registration, password login or Filament routes are exposed.

Node 26 fronts Laravel 12 and SabreAMF on loopback and supervises the Laravel scheduler for event and Crew phase updates. The PHP CLI server runs a single request worker. Check capacity with concurrent Players before scaling. The internal `GET /health` returns 200 or 503 for MySQL, PHP, PvP, chat and asset URL configuration. Caddy returns 404 for public probes. Health does not fetch or verify the CDN contents.

## Identity and native behavior

Caddy redeems the Launch Ticket at the Core API, strips incoming Flash Arcade headers and calls `forward_auth` for game traffic, including Engine.IO polling and WebSocket upgrades. The Game Adapter, Laravel and Engine.IO verify the gateway HMAC. An omitted Friend header is equivalent to an empty list only when its signature matches.

* `GET /launch` maps the signed Player UUID to one unique `users` row. Each Title Session has a random 32-hex native `session_key`. Repeating the same launch returns the same key. A different session rotates the key, revokes native Clan and Crew tokens and closes old bridges. Only a digest of the platform session is persisted. Previous launch digests prevent replay.
* Each Game Save has up to six native shinobi slots. The adapter uses upstream account type 1 for every Player to enable all six without payment. Registration chooses the lowest available slot under a user row lock. MySQL enforces the slot range and owner/slot uniqueness. Character selection, mutations and deletion check the actor against the signed owner. The native login call only returns the bound handshake.
* `POST /save/reset` requires JSON `{"confirmed":true}` on the signed Title origin. It clears that Player's characters and tokens, keeps the canonical row and requires a new Launch Ticket. A Clan or Crew master must transfer leadership before deleting that character or resetting (409).
* The signed Friend list projects to the current characters of those Players. Invites, recruitment and private duels require a Friend. Manage the underlying graph in Flash Arcade. Public matchmaking, public battle profiles, Clans, Crews, Shadow War and leaderboards stay available. Socket.IO checks the session and character on packets and every two seconds while idle. Friend changes reach an established socket on the next signed request for that Player and subsequent recheck.

## Progress-safe Admin Grants

Only the Core API calls `POST /_fa/internal/admin-grant` on the internal service. Caddy returns 404 for every public `/_fa/internal*` path. The adapter verifies the shared Admin Grant HMAC, timestamp and body identifiers separately from gameplay authentication. A signed Player request cannot grant resources.

At `ecf9012`, the Laravel migrations and `RewardGrantService` store four independent signed integer balances. The limits below are adapter policy. They leave room below the signed 32-bit ceiling for subsequent native rewards. The minimum is one whole unit.

| Resource | Native destination | Maximum per grant | Maximum resulting balance |
| --- | --- | ---: | ---: |
| `tokens` | `users.tokens` shared by all six slots | 1,000 | 100,000 |
| `gold` | `characters.gold` | 100,000 | 10,000,000 |
| `tp` | `characters.tp` unspent Talent Points | 500 | 50,000 |
| `ss` | `characters.ss` unspent Senjutsu stones | 500 | 50,000 |
| `level` | `characters.level` absolute target | 85 | 85 |
| `consumable` | `character_items.quantity` per item and character | 10 | 99 |

Omit `characterId` for tokens. All other resources require the decimal string ID of an existing character in the target Player's Game Save, independent of its slot number. Only `consumable` takes an `itemId`. The v56 library and native shop support three level-one battle supplies in category `item` — `item_01` Smoke Bomb, `item_02` Healing Scroll and `item_03` Chakra Scroll. The native table allows duplicate stacks. The adapter rejects duplicates, category mismatches, malformed balances and unknown items. It inserts a missing stack only after confirming ownership.

Setting `level` to 1–85 resets partial progress even when the level stays the same. Laravel's `Character::addXp()` uses cumulative XP. Level 1 starts at zero and every other level starts at the previous level's `x_p_s.character_xp` threshold. The XP catalog extends to 120, but `Character::getMaxLevel()` caps Genin (1), Chunin (3), Jounin (5) and Special Jounin (7) at 20, 40, 60 and 80 respectively. Other ranks cap at 85. If the target exceeds the current cap, the same transaction promotes to the lowest supporting named rank, up to Sannin (8). Lowering the level preserves rank. No exam progress, rewards or stat points change.

The allowlist excludes account type, identity and slots, independent XP and rank edits, class, prestige, exams, stat allocations, tutorials, quests, attendance and claim flags. These participate in native progression and rewards. Learning jutsu, spending TP or stones, unlocking Senjutsu, changing talents, equipping gear and acquiring pets remain native actions. Raw inventory edits, other item types, Clan/Crew balances, Shadow War state, PvP records and rankings are excluded. See [the manifest](title.manifest.json) for field names.

The Core API revokes the Title Session first. The adapter serializes retries by grant UUID, locks the same `users` row as Laravel gameplay and locks the selected character and item rows. A missing save returns `404 GAME_SAVE_NOT_FOUND`. A foreign or missing character returns `404 CHARACTER_NOT_FOUND`. No grant creates a user or character.

The transaction rotates the native key, clears the session binding and Clan/Crew tokens, and waits for signed eviction acknowledgements from both configured realtime servers before committing. A grant disconnect ends an active battle without recording a ranked forfeit. If an acknowledgement fails, the database rolls back. A transport may already have closed. Retry with the same grant UUID and request, then relaunch. The receipt survives character deletion, confirmed resets and restarts. An exact replay returns the original balances and `idempotentReplay: true` without revoking a new session. Conflicting UUID reuse returns 409.

## Local runner

Build the shared package as shown below. Set `FA_GATEWAY_HMAC_SECRET` to the local gateway's secret in your environment. From the repository root run

```sh
node titles/ninja-saga/local.mjs
```

The runner binds to `127.0.0.1:5059`. Override the port with `FA_NINJA_SAGA_PORT` and the data directory with `FA_NINJA_SAGA_DATA_DIR` (default `~/.flash-arcade/ninja-saga`, outside the checkout). The Node-only mode uses `adapter.sqlite` for local development. It supports health, signed launch, confirmed reset and internal grants without Docker or PHP. Launch creates an account with zero characters. Character creation needs Laravel. Authenticated game routes without an upstream return 503. Health reports SQLite and any configured asset URL.

To exercise the real AMF and guild routes, follow [the upstream setup](patches/README.md), set `FA_NS_LARAVEL`, `FA_DOMAIN` and `FA_ASSET_CDN_BASE_URL`, then run `node titles/ninja-saga/local.mjs --laravel`. It migrates a separate `laravel.sqlite`, starts PHP on loopback and adds PHP to the health checks. Both local modes use the same grant handler as production. Use Compose for MySQL, scheduled events, live PvP and chat. A working Desktop client also needs the separately provisioned AIR bundle and CDN.

## Verification

Run from the repository root with Node 26.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/ninja-saga/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only ninja-saga
```

The standard suite uses real HTTP and upgrade connections, SQLite with the slot constraints from the migration, and loopback substitutes for the private services. Set `FA_NS_LARAVEL` to an absolute patched upstream app directory to include [the extended test](tests/laravel.mjs). It runs a fresh temporary SQLite migration, PHP 8.2, binary SabreAMF calls, native guild routes and both Socket.IO packages with the native authentication queries. See [patch verification](patches/README.md) for setup.

Before opening the Title, test the Compose stack with MySQL and a provisioned Desktop bundle. Launch two Friends and an unrelated Player. Check asset loads, public matchmaking, private room admission, chat and Clan/Crew access. Grant one Player a Healing Scroll during a match. Verify both transports close, rankings stay unchanged and only the specified character receives the item on relaunch.
