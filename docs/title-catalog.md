# Flash Arcade — Target Title Catalog & Upstream Repositories

Reference record of all 13 target **Titles**, their upstream open-source preservation **Emulators** (or fan-remake references for Tier 3), verified repository licenses, runtime stacks, and planned **Delivery Channels**.

> **Note:** Flash Arcade keeps each **Emulator** in its own isolated container built from a pinned commit or thin fork (`docs/adr/0003-isolated-emulators-and-external-assets.md`), operating under a strictly non-commercial public portal posture (`docs/adr/0004-non-commercial-public-portal-posture.md`).

---

## Tier 1 — AcidCaos Python Emulator Family (`GPL-3.0`)

| Title | Target Wave | Status | Upstream Repository | Verified License | Stack & Persistence | Client Runtime & Delivery Channels | Integration Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Empires & Allies** | **v0.1** (Tracer Bullet — Web) | **Integrated & Verified (Wave 1)** (`titles/empires-and-allies`) | https://github.com/AcidCaos/raisetheempires (`2065a43`) | `GPL-3.0` | Python, Flask, Flask-SocketIO, Flask-SQLAlchemy, Py3AMF; SQLite WAL (`save.db`) | `Ruffle WASM` (custom 9-slice build + patched SWF + AMF shims) on `Web`; `Flash Player 32` (PPAPI) on `Desktop` | Merged on `main`. Signed `X-FA-*` gateway middleware ahead of Flask sessions, stable UUID→numeric ID mapping, SQLite WAL + per-Player locks, read-only Friend-filtered Neighbor visits, save-picker/editor/import disabled, `/health` probe. |
| **Social Empires** | **v0.2** (Tracer Bullet — Desktop) | **Integrated & Verified (Wave 1)** (`titles/social-empires`) | https://github.com/AcidCaos/socialemperors (`f642e0b`) | `GPL-3.0` | Python, Flask/Waitress; locked atomic JSON (`saves/*.save.json`) | `Flash Player 32` (PPAPI HTML host) on `Desktop` | Merged on `main`. Signed `X-FA-*` WSGI adapter, untrusted `USERID`/`user_key` stripping, batch-locked atomic JSON saves, bounded item ID allocations, public-only Friend visits + NPCs, CDN-restricted asset proxy, `/health` probe. |
| **Social Wars** | v1 | **Integrated & Verified (Wave 1)** (`titles/social-wars`) | https://github.com/AcidCaos/socialwarriors (`c3fceeb`) | `GPL-3.0` | Python, Flask/Waitress; locked atomic JSON (`saves/*.save.json`) | `Flash Player 32` (PPAPI HTML host) on `Desktop` (broken in Ruffle: `ruffle#24594`) | Merged on `main`. Signed `X-FA-*` adapter, batch-locked atomic JSON saves with rollback, Friend-filtered Neighbors preserving General Mike + all 23 quest villages, startup SWFs on Title origin + CDN assets, `/health` probe. |
| **FarmVille** | v1 | Pending (Wave 2) | https://github.com/AcidCaos/farmvillage (`2dc25ca`) | `GPL-3.0` | Python, Flask, Py3AMF; atomic flat JSON (`saves/*.save.json`) | `Flash Player 32` (PPAPI HTML host) on `Desktop` (experimental/incomplete in Ruffle) | AMF0/AMF3 + `ExternalInterface`. Auto-downloads ~17 GB of Archive.org WARCs; offload extracted assets to R2/CDN. Add write locking, lock down `/proxy` SSRF, and filter `neighbor_uids()` to **Friends**. |

---

## Tier 2 — Heterogeneous Open-Source Emulators

| Title | Target Wave | Upstream Repository | Verified License | Stack & Persistence | Client Runtime & Delivery Channels | Integration Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **Backyard Monsters** | v1 | Server/Client: https://github.com/bym-refitted/backyard-monsters-refitted<br>Launcher ref: https://github.com/bym-refitted/backyard-monsters-refitted-launcher | `PolyForm Noncommercial 1.0.0` *(not GPL-3.0)* | TypeScript/Bun, Koa, MikroORM, PostgreSQL, Redis + decompiled AS3 | `Flash Player 32` (standalone Projector) on `Desktop` (broken in Ruffle: `ruffle#22654`); Android APK builds exist upstream (post-v0) | Full multi-user backend with JWTs, WebSocket chat, and TCP port 843 policy server. Strictly requires Flash Arcade's non-commercial posture. |
| **Pet Society** | v1 | https://github.com/DexterX12/mascotsociety | `GPL-3.0` | Python 3.11+, Flask; single binary save (`profile.pet`) | `Flash Player 32` (PPAPI HTML host) on `Desktop` | Single-player local **Emulator** using Playfish binary RPC (`/api`). Wrap with multi-tenant per-**Player** `profile.pet` storage as a cloud-saved solo **Title** with NPC **Neighbors** initially. |
| **Restaurant City** | v1 | Client: https://github.com/Dippys/Restaurant-City-client<br>Server: https://github.com/Dippys/Restaurant-City-Server *(archived)*<br>Ruffle fork: https://github.com/Dippys/ruffle | **Unlicensed** *(no `LICENSE` file)* | Node.js 20+, TypeScript (`node:http`), Prisma 7, PostgreSQL + decompiled AS3 | `Ruffle WASM` (pinned custom `Dippys/ruffle` build) on `Web`; `Flash Player 32` on `Desktop` | Multi-user backend with real streets/friends/swaps. Requires patching hardcoded domain check in `Engine.as` and replacing `rc_session` login with **Game Adapter** auth. |
| **Millionaire City** | v1 | https://github.com/wman810/millionaire-city-rebuilt *(archived)* | `MIT` *(excludes original game assets/Flash binaries)* | TypeScript, Node.js 20, Express 4, SQLite (`better-sqlite3`), Electron 10.4.7 | `Flash Player 32` (PPAPI HTML host + local HTTPS Facebook shim) on `Desktop` | Single-player local **Emulator** (`DEFAULT_USER_ID`, NPC neighbors). Wrap with per-**Player** save isolation as a cloud-saved solo **Title** initially; Desktop runner intercepts `graph.facebook.com`/`api.facebook.com`. |
| **Wild Ones** | v1 | Active Docker/Ruffle fork: https://github.com/tayyipayazkarakuran/wild-ones-turkiye-private-server<br>Original 2011 emulator: https://github.com/krutt/Wild-Ones *(redirects to https://github.com/drwcx/Wild-Ones)* | Active fork: **Unlicensed**<br>Original: no `LICENSE` file (`app.js` header notes MIT) | Node.js 24, Express, `ws`, MongoDB 8.2 + patched v26 AS3 SWF | `Ruffle WASM` (+ same-origin WebSocket-to-TCP proxy) on `Web` | Multi-user matchmaking, custom rooms, and server bots. Bridge Flash Arcade **Launch Ticket** to `wo_session` / short-lived `snum` FlashVar. |
| **Ninja Saga** | v1 | https://github.com/pseudownload/Ninja-Saga-Private-Server | `MIT` | PHP 8.2+, Laravel 12, Filament 4.5, SabreAMF, MySQL + Node.js Socket.IO v4 (`pvp-server`, `chat-server`) | `Adobe AIR 51.1` (`NSCUSTOM.exe`) on `Desktop` (mobile profiles exist in `application.xml` for post-v0 `Android`) | Full multi-user PvP, chat, clans, and up to 6 native character slots inside one **Game Save**. Primary server URL is baked into `NinjaSage.swf` and patched via `QoL Tools`. |

---

## Tier 3 — Non-Standard / Remake-Dependent Titles (Deferred Out of v0–v1)

No open-source Flash server **Emulators** exist for these three **Titles**. They are deferred out of v0–v1; Flash Arcade's catalog and **Game Adapter** contract will remain open to future unbranded clean-room `Native HTML5` implementations (avoiding third-party automotive OEM and Tetris trademarks).

| Title | Target Wave | Reference Fan Remake Repositories | Status & IP Risk Notes |
| --- | --- | --- | --- |
| **Car Town** | Deferred (post-v1) | https://github.com/zentoryny/Car-Town-ReMade *(Unity alpha, MIT)*<br>https://github.com/BorisTodor0v/Auto-Haven *(Godot, unlicensed)* | No open-source Flash server exists (community revivals are standalone WAMP/Flash bundles or closed web servers). High trademark risk from licensed OEM vehicle brands. |
| **Tetris Battle** | Deferred (post-v1) | https://github.com/ylsung/TetrisBattle *(Python/Pygame, MIT)*<br>https://github.com/oatrice/Tetris-Battle *(web/Android clone)* | No public Flash multiplayer server exists. Very high trademark/DMCA risk from The Tetris Company; any future catalog entry must be an unbranded clean-room stacker game. |
| **Neon Nights Club** *(Nightclub City-style)* | Deferred (post-v1) | https://github.com/riesources/Nightclub-City-Revive *(TypeScript/Phaser, unlicensed, procedural assets)*<br>https://github.com/RadGG14/Nightclub-City-Priv *(Unity prototype)* | No complete Flash server exists; clean-room HTML5/Phaser approach with original/procedural assets carries the lowest IP risk of Tier 3. |
