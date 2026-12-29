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

## Verification

Run from the repository root with Node 26.

```sh
pnpm install --frozen-lockfile
pnpm --filter @flash-arcade/shared build
node --test titles/ninja-saga/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only ninja-saga
```

The standard suite uses real HTTP and upgrade connections, SQLite with the slot constraints from the migration, and loopback substitutes for the private services. Set `FA_NS_LARAVEL` to an absolute patched upstream app directory to include [the extended test](tests/laravel.mjs). It runs a fresh temporary SQLite migration, PHP 8.2, binary SabreAMF calls, native guild routes and both Socket.IO packages with the native authentication queries. See [patch verification](patches/README.md) for setup.

Before opening the Title, test the Compose stack with MySQL and a provisioned Desktop bundle. Launch two Friends and an unrelated Player. Check asset loads, public matchmaking, private room admission, chat and Clan/Crew access. Relaunch one Player and confirm the old client loses both transports.
