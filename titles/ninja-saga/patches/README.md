# Overlay and AIR provisioning at ecf9012

## Server

The Docker source stage checks out only the required paths under `Database/Laragon/ninjasage`. Run `apply.mjs` once in that directory on a clean source tree. It checks each edit against the pinned text and fails on missing matches.

* `Gateway.php` runs before Laravel routing and native Clan/Crew token lookup. It verifies signed headers again and locks the canonical row for the request. Native tokens must match that row and an owned character.
* `AmfPolicy.php` replaces the upstream scan for any matching numeric argument. SabreAMF retains decoding, response encoding and argument unwrapping. The policy uses each reflected service signature to bind character, account and session arguments, including packed calls. It filters native social records before reads. The public opponent view omits private balances.
* Three migrations add identity and slot constraints, seed the game catalog once and persist grant receipts independently of character deletion. The overlay supplies the missing event image default for upstream gacha migrations. The upstream Composer lock includes Symfony 8 packages requiring PHP 8.4. The build removes Filament, its provider, the admin seed and development dependencies, then resolves Laravel 12 on PHP 8.2. Transitive PHP versions may change on rebuild. Both Node services use upstream npm locks.
* The adapter handles grants directly under the Laravel user row lock. Each realtime service accepts signed internal eviction requests only for the specified session digest. The PvP battle patch cancels a forced disconnect without calling the ranking writer.
* The event seeder deletes rows inside the catalog migration transaction to avoid MySQL's implicit commit on truncate. The AMF character response reads tokens from the owning account, matching the account selection screen.
* `realtime.mjs` checks the signed handshake and binds each Engine.IO sid to its original Player and session. It replaces client credentials in PvP `System.auth` and chat `auth` before upstream validation. Password-protected and private/friend rooms require mutual Friends. Public matchmaking uses the native queue. The overlay removes the raw Flash policy listener on port 843.

For the extended test, prepare a separate temporary sparse checkout at the full pin listed in the Title README. Use the paths in the Dockerfile. With the working directory set to `Database/Laragon/ninjasage`, run the following using absolute paths and a PHP 8.2 CLI with PDO SQLite, mbstring and Composer. The commands below use a POSIX shell.

```sh
node "$ARCADE/titles/ninja-saga/patches/apply.mjs"
mkdir -p storage/app/private/game_data
cp public/game_data/56/*.json storage/app/private/game_data/
cp public/game_data/56/*.json public/game_data/
composer update --no-dev --no-scripts --no-interaction --prefer-dist
npm ci --prefix pvp-server --omit=dev --ignore-scripts
npm ci --prefix chat-server --omit=dev --ignore-scripts
export FA_NS_LARAVEL="$PWD"
cd "$ARCADE"
node infra/scripts/validate-titles.mjs --run-tests --only ninja-saga
```

## External Adobe AIR 51.1 client and QoL Tools

1. Work outside the repository with an authorized copy of the custom Desktop client. Preserve the `NSCUSTOM.exe`, `Adobe AIR/Versions/1.0/`, `META-INF/`, icons and `mimetype` layout. Verify that `META-INF/AIR/application.xml` uses the AIR 51.1 namespace and names `NinjaSage.swf` as its content.
2. The pinned `QoL Tools/CustomClientBuilder.py` handles naming and icons. The separate `ninjasage_patcher.py` concerns the runtime and package metadata. Neither script sets the primary SWF server URL. Use the authorized editable client build to change the embedded server origin to `https://ninja-saga.play.<domain>` before packaging. Point AMF to `/amf` or `/gateway.php`, Clans to `/clan/` and Crews to `/crew/`. Remove direct IPs, separate guild hosts and local password prompts.
3. Redeem the single-use Launch Ticket at the Title origin's `/_fa/redeem`. Follow the redirect to `/launch` in the same isolated cookie jar. For a native runner using JSON redemption, pass its Title Session as the gateway bearer on every request, including upgrades, and send guild tokens in the POST body. Keep these credentials off URLs and the CDN. The native `session_key` from launch is only for the Emulator protocol.
4. Use `SystemLogin.checkVersion` for the CDN and WSS endpoints. Configure the client transport paths as `/pvp/socket.io/` and `/chat/socket.io/`, with namespaces `/pvp`, `/global-chat` and `/clan-chat`. Socket.IO paths and namespaces are separate options. The adapter also accepts the base `/pvp` and `/chat` transport paths. Use Engine.IO 4 for PvP. Chat also accepts legacy Engine.IO 3.
5. Rebuild and sign the authorized AIR package. Stage its files and the SWF packs from `assets.manifest.json` under `FA_ASSET_CDN_BASE_URL/ninja-saga/`. Keep exact casing and upstream's singular `mission/` directory. Include `game_data/56/` and `static/lib/` for data requests. Verify SHA-256 against the provisioned pack inventory and exercise an actual AIR launch before publishing. Never commit client files or proprietary runtimes.
