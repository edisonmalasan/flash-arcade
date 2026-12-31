# Flash Arcade — Shared Game Adapter Contract & Integration Conventions

Every **Title** integration in Flash Arcade lives in its own isolated directory under `titles/<slug>/` and connects its **Emulator** to the platform strictly through this **Game Adapter** contract.

> **Required reading before implementing a Title:** [GLOSSARY.md](../GLOSSARY.md), [title-catalog.md](./title-catalog.md), and all ADRs in [docs/adr/](./adr/).

---

## 1. Per-Title Directory Layout (Zero-Conflict Boundary)

Each **Title** owns ONLY `titles/<slug>/`. Do **not** modify root shared files (`apps/api`, `apps/web`, `infra/docker-compose.yml`, `infra/caddy/Caddyfile`, or `docs/title-catalog.md`) inside a **Title** branch — the core platform discovers `titles/*/title.manifest.json` and imports `titles/*/Caddyfile.snippet` automatically.

```text
titles/<slug>/
├── title.manifest.json       # Required. Validated by @flash-arcade/shared TitleManifestSchema
├── assets.manifest.json      # Required. External R2/CDN asset list + SHA-256 verification metadata
├── Dockerfile                # Required. Builds from pinned upstream commit/tag + patches + adapter
├── docker-compose.title.yml  # Required. Internal-only service(s) on `flash-arcade-internal` network
├── Caddyfile.snippet         # Required. Subdomain `<slug>.play.{$FA_DOMAIN}` route with forward_auth
├── adapter/                  # Required. Thin in-fork Game Adapter implementation
├── patches/                  # Required. Minimal documented patch set / overlay notes against upstream
├── tests/                    # Required. Automated verification tests runnable without Docker daemon
└── README.md                 # Required. Upstream commit pin, license, architecture notes, test instructions
```

### Hard Repository Boundaries (ADR 0003 & ADR 0005)
1. **No copyrighted game binaries or proprietary runtimes in Git:** Never commit `.swf`, `.warc`, `.warc.gz`, `.exe`, `.dll`, `.msi`, `.apk`, or `.air` files. Declare them in `assets.manifest.json` so they are fetched from external storage (`FA_ASSET_CDN_BASE_URL` / R2) at build/deploy/runtime.
2. **No public container ports:** `docker-compose.title.yml` must **never** declare a `ports:` mapping for the **Emulator** or its database. Attach services only to the external `flash-arcade-internal` network (plus an optional title-private DB network) and expose container ports internally via `expose:` only.
3. **Isolated data stores (ADR 0006):** Every **Title** uses its own database, schema, or locked persistent volume (`fa_<slug_underscore>_data`), never sharing tables with another **Title** or the core platform database.

---

## 2. Authentication, Launch Ticket & Verified Header Contract (ADR 0005 & ADR 0009)

### End-to-End Flow
1. **Hub issues a Launch Ticket:** Authenticated **Player** clicks Play (`POST /api/titles/:slug/launch`) → `apps/api` checks availability (`Online`, or `Maintenance` with `Admin`/`Moderator` role) and returns a single-use **Launch Ticket** (60 s TTL in Redis) plus the launch URL:
   - `Web`: `https://<slug>.play.<domain>/_fa/redeem?ticket=<ticket>`
   - `Desktop`: `flasharcade://launch?title=<slug>&ticket=<ticket>&origin=https://<slug>.play.<domain>`
2. **Origin-scoped Title Session redemption:** Caddy forwards `/_fa/redeem` on `<slug>.play.<domain>` directly to `apps/api` (`GET /api/gateway/redeem?title=<slug>&ticket=<ticket>`). `apps/api` consumes the single-use **Launch Ticket**, **invalidates any previous Title Session** for `(playerId, titleSlug)` in Redis, sets an origin-scoped `HttpOnly; Secure; SameSite=Lax` cookie (`fa_title_session`), and redirects (`302`) to the **Title**'s entry path (default `/` or configured `entryPath`).
3. **Every game request passes Caddy `forward_auth`:** Caddy calls `apps/api` (`GET /api/gateway/forward-auth`) with the original host/URI and `fa_title_session` cookie. `apps/api` verifies:
   - The **Title Session** is active in Redis (not superseded by a newer tab/device and not revoked by a ban),
   - The **Player** is not banned and has verified email,
   - The **Title** is currently `Online` (or `Maintenance` and the **Player** is `Admin`/`Moderator`).
4. **Verified Signed Internal Headers:** On `200 OK`, `apps/api` returns signed headers that Caddy copies to the upstream **Emulator** container:

| Header | Required | Description |
| --- | --- | --- |
| `X-FA-Player-Id` | Yes | Canonical Flash Arcade **Player** UUID (immutable identity key for **Game Save** lookup). |
| `X-FA-Player-Name` | Yes | Canonical Flash Arcade **Player** username/display handle. |
| `X-FA-Player-Role` | Yes | `Player`, `Moderator`, or `Admin`. |
| `X-FA-Title-Slug` | Yes | Slug of the **Title** handling this request (must match this container's own slug). |
| `X-FA-Session-Id` | Yes | Active **Title Session** ID (unique per active launch). |
| `X-FA-Friend-Ids` | Yes | Comma-separated canonical `player_id`s of the **Player**'s accepted mutual **Friends** (empty string if none). |
| `X-FA-Timestamp` | Yes | Unix epoch seconds (integer string) when the gateway signed this request. |
| `X-FA-Signature` | Yes | Lowercase hex `HMAC-SHA256(FA_GATEWAY_HMAC_SECRET, canonicalPayload)`. |

### Canonical HMAC Payload
Every **Game Adapter** MUST verify `X-FA-Signature` using constant-time comparison and reject requests where:
- any required `X-FA-*` header is missing,
- `X-FA-Title-Slug` does not match this **Title**'s configured slug,
- `|now - int(X-FA-Timestamp)| > 300` seconds (configurable skew tolerance, default 300 s), or
- the HMAC signature does not match:

```text
canonicalPayload = "<timestamp>.<titleSlug>.<playerId>.<sessionId>.<role>.<friendIdsCsv>"
signature        = hex(hmac_sha256(FA_GATEWAY_HMAC_SECRET, canonicalPayload))
```

Reference implementations already exist in:
- TypeScript / Node: `packages/shared/src/headers-node.ts` (`@flash-arcade/shared/node` → `signGatewayHeaders`, `verifyGatewayHeaders`)
- Python (stdlib only): `infra/python-adapter-kit/flash_arcade_adapter/auth.py` (`sign_gateway_headers`, `verify_gateway_headers`)

### Untrusted Client Identity Stripping (Mandatory)
Every **Game Adapter** MUST treat all client-supplied identity inputs as untrusted and override or discard them with `X-FA-Player-Id`:
- Query/form/JSON fields (`USERID`, `userid`, `uid`, `fb_sig_user`, `user_key`, `account`, `dname`, `snum`),
- Client cookies (`session_id`, `rc_session`, `wo_session`, etc.),
- AMF envelope user IDs (`uid`, `session_key`, etc.),
- Any save-picker UI routes (`/new.html`, save switcher endpoints) MUST be disabled or locked to the authenticated **Player**'s single canonical **Game Save**.
- Arbitrary user save upload/import routes MUST NOT be exposed (ADR 0013).

### Protocols Beyond Standard HTTP (WebSocket, Socket.IO, Standalone Projector / AIR)
- **Browser WebSocket-to-TCP (e.g., *Wild Ones*):** Terminate WebSocket upgrade behind Caddy on `<slug>.play.<domain>/socket`, validated by `forward_auth` with the `fa_title_session` cookie; bridge only to the internal **Emulator** TCP port and bind the socket session to verified `X-FA-Player-Id`.
- **Standalone Projector / Adobe AIR (e.g., *Backyard Monsters*, *Ninja Saga*):** When a native **Client Runtime** cannot attach browser cookies directly to API/AMF calls, its launcher-side handshake redeems the **Launch Ticket** via `POST /api/gateway/redeem` (JSON mode) or `<slug>.play.<domain>/_fa/redeem` to obtain a short-lived **Title Session** bearer/game token managed exclusively by the **Game Adapter** and mapped back to the verified `player_id` and single active **Title Session**.

---

## 3. Friend-to-Neighbor Projection Contract (ADR 0002 & ADR 0010)

Every **Title** declares its `socialProjectionMode` in `title.manifest.json`:

- **`friend_filtered`**: The **Emulator** supports multi-user **Neighbors** / **Friends** (AcidCaos family, *Backyard Monsters*, *Restaurant City*, *Wild Ones*, *Ninja Saga*). The **Game Adapter** MUST scope player-owned **Neighbors** strictly to `X-FA-Friend-Ids` (plus static NPCs where the game expects NPCs, and public matchmaking/leaderboards where native to competitive games like *Wild Ones*/*BYM*/*Ninja Saga*). Never return all unrelated saves on the server as a **Player**'s **Neighbors**.
- **`solo_cloud_save`**: The upstream **Emulator** is single-player only (*Pet Society*, *Millionaire City*). The **Game Adapter** isolates one canonical cloud **Game Save** per `X-FA-Player-Id` and serves static NPC **Neighbors** only, without cross-player visits.

For **Emulators** that need **Friend** usernames/profiles (beyond IDs in `X-FA-Friend-Ids`), the **Game Adapter** can query the internal Core API endpoint `GET http://api:4000/api/internal/players/:playerId/friends` authenticated with `X-FA-Internal-Secret: <FA_GATEWAY_HMAC_SECRET>`.

---

## 4. Health Probe Contract (`/health`)

Every **Title** container MUST expose an internal-only `GET /health` endpoint (bypassing player `forward_auth` on the internal Docker network, NOT publicly routable through Caddy unless explicitly proxied internally) returning HTTP `200` when healthy or `503` when degraded/unhealthy, with JSON matching `AdapterHealthResponseSchema` in `@flash-arcade/shared`:

```json
{
  "status": "ok",
  "titleSlug": "empires-and-allies",
  "emulator": {
    "repo": "https://github.com/AcidCaos/raisetheempires",
    "pinnedCommit": "2065a43"
  },
  "checks": {
    "storage": "ok",
    "assets": "ok"
  },
  "timestamp": "2026-12-30T01:00:00.000Z"
}
```

---

## 5. `title.manifest.json` Required Fields

Validated automatically by `pnpm validate:titles` against `TitleManifestSchema` (`packages/shared/src/catalog.ts`):

```json
{
  "slug": "empires-and-allies",
  "name": "Empires & Allies",
  "tier": 1,
  "wave": "v0.1",
  "upstream": {
    "repo": "https://github.com/AcidCaos/raisetheempires",
    "pinnedCommit": "2065a43",
    "license": "GPL-3.0"
  },
  "runtime": {
    "clientRuntimes": ["Ruffle WASM", "Flash Player 32"],
    "deliveryChannels": ["Web", "Desktop"],
    "desktopRunner": "ppapi-kiosk"
  },
  "social": {
    "projectionMode": "friend_filtered",
    "multiCharacterSlots": false
  },
  "service": {
    "composeService": "title-empires-and-allies",
    "internalHost": "title-empires-and-allies",
    "internalPort": 5050,
    "healthPath": "/health",
    "entryPath": "/ruffle.html",
    "persistenceEngine": "sqlite-wal"
  },
  "testing": {
    "command": "python -m unittest discover -s titles/empires-and-allies/tests -p \"test_*.py\" -v"
  }
}
```

---

## 6. `Caddyfile.snippet` Standard Pattern

Every **Title** provides `titles/<slug>/Caddyfile.snippet` following this exact structure:

```caddyfile
<slug>.play.{$FA_DOMAIN} {
  import tls_wildcard

  handle /_fa/redeem* {
    reverse_proxy api:4000 {
      header_up X-FA-Title-Slug <slug>
    }
  }

  handle /health {
    respond "Not Found" 404
  }

  handle /_fa/internal* {
    respond "Not Found" 404
  }

  handle {
    forward_auth api:4000 {
      uri /api/gateway/forward-auth
      header_up X-FA-Title-Slug <slug>
      copy_headers X-FA-Player-Id X-FA-Player-Name X-FA-Player-Role X-FA-Title-Slug X-FA-Session-Id X-FA-Friend-Ids X-FA-Timestamp X-FA-Signature
    }
    reverse_proxy title-<slug>:<internalPort>
  }
}
```

---

## 7. Automated Verification Requirements (Definition of Done)

Every **Title** thread MUST ensure `pnpm validate:titles:test` passes cleanly on its worktree, including automated tests in `titles/<slug>/tests/` that verify:
1. Missing, expired, wrong-slug, or tampered `X-FA-*` HMAC headers are rejected (`401`/`403`).
2. Client-supplied identity fields (`USERID`, `user_key`, cookies, AMF/RPC user IDs) are ignored/overridden by verified `X-FA-Player-Id`.
3. Cross-**Player** **Game Save** isolation holds (Player A cannot read or overwrite Player B's save, and single canonical save / reset invariants hold).
4. **Friend**-to-**Neighbor** projection works (only accepted `X-FA-Friend-Ids` + NPCs appear for `friend_filtered` **Titles**, or NPCs-only + isolated cloud saves for `solo_cloud_save` **Titles**).
5. `/health` returns valid `AdapterHealthResponseSchema` JSON (`200` when healthy, `503` when storage check fails).
6. **Admin Grants**: HMAC signature/timestamp/slug/body verification works, every declared safe grant updates the persisted **Game Save** atomically with locking/transactions, replaying the same `grantId` is idempotent (no double credit), out-of-bounds/unknown/excluded fields are rejected without mutating the save, and active-session safety holds.
7. No prohibited binary/asset files (`.swf`, `.warc`, `.exe`, `.dll`, `.apk`) exist in Git and `assets.manifest.json` parses cleanly.

---

## 8. Progress-Safe Admin Grant Contract

An **Admin Grant** lets an `Admin` safely add explicitly declared resources, currencies, energy, tokens, or safe items to a specific **Player**'s **Game Save** without corrupting progression, tutorials, quest flags, or active sessions.

### 8.1 Capability Declaration (`title.manifest.json`)
Every **Title** declares an `adminGrants` object validated by `TitleAdminGrantsConfigSchema` (`packages/shared/src/admin-grants.ts`):

```json
"adminGrants": {
  "supported": true,
  "endpoint": "/_fa/internal/admin-grant",
  "activeSessionPolicy": "revoke_before_grant",
  "requiresCharacterId": false,
  "resources": [
    {
      "key": "coins",
      "label": "Coins",
      "kind": "currency",
      "minAmount": 1,
      "maxAmount": 1000000,
      "maxTotalBalance": 999999999,
      "requiresItemId": false,
      "requiresCharacterId": false,
      "description": "Adds standard Coins safely without modifying XP, level, or quest flags."
    }
  ],
  "excludedFields": ["xp", "level", "tutorial_step", "quest_flags"],
  "safetyNotes": "Serialized through SQLite WAL transaction; active Title Session revoked before write."
}
```

Rules:
- Only declare fields proven safe after inspecting the **Emulator**'s real save format, database schema, and client invariants.
- List intentionally excluded fields in `excludedFields` and document them in `titles/<slug>/README.md`. Examples include raw XP, tutorial markers, quest flags and binary inventory data.
- Resources default to `mode: "add"`. Admin Level Configuration uses `mode: "set"` on a declared `level` resource. The amount is the absolute target. Social Wars and Social Empires synchronize XP with levels 1–99. Backyard Monsters synchronizes yard points with levels 1–56. Keep level excluded on other Titles.
- Every `resource` MUST set tight `minAmount` and `maxAmount` bounds (and `maxTotalBalance` where overflow could corrupt AS3 32-bit integers or binary structures).

### 8.2 Internal Endpoint & HMAC Authentication Boundary
- **Endpoint:** `POST /_fa/internal/admin-grant` (internal Docker network only; `Caddyfile.snippet` MUST explicitly block public `/_fa/internal*` requests with `404`).
- **Signed Headers (mandatory):**
  - `X-FA-Admin-Grant-Id`: UUID generated by `apps/api` (also the idempotency key).
  - `X-FA-Admin-Actor-Id`: Canonical UUID of the `Admin` **Player** executing the grant.
  - `X-FA-Title-Slug`: Target **Title** slug (must match this container's slug).
  - `X-FA-Timestamp`: Unix epoch seconds (integer string; reject if `|now - ts| > 300`).
  - `X-FA-Signature`: Lowercase hex `HMAC-SHA256(FA_GATEWAY_HMAC_SECRET, canonicalPayload)`.
- **Canonical HMAC Payload** (identical in `@flash-arcade/shared/node` and `infra/python-adapter-kit`):

```text
admin-grant.<timestamp>.<titleSlug>.<grantId>.<adminPlayerId>.<targetPlayerId>.<resourceKey>.<amount>.<itemId>.<characterId>
```

where omitted/null `itemId` and `characterId` serialize as empty strings `""`.

- **Request Body (`InternalAdminGrantRequestSchema`):**
  `{ grantId, titleSlug, targetPlayerId, adminPlayerId, resourceKey, amount, itemId, characterId, reason }`
  Adapters MUST verify that `grantId`, `titleSlug`, and `adminPlayerId` in headers match the body AND verify the signature over the body fields.

- **Response Body (`InternalAdminGrantResponseSchema`):**
  - `200 OK`: `{ ok: true, grantId, idempotentReplay, titleSlug, targetPlayerId, resourceKey, amountApplied, itemId, characterId, beforeBalance, afterBalance, message }`
  - `4xx/5xx`: `{ ok: false, code, message }` (e.g. `UNAUTHORIZED`, `INVALID_SIGNATURE`, `UNKNOWN_RESOURCE`, `AMOUNT_OUT_OF_BOUNDS`, `BALANCE_CAP_EXCEEDED`, `GAME_SAVE_NOT_FOUND`, `ACTIVE_SESSION_CONFLICT`, `INVALID_ITEM_ID`, `CHARACTER_NOT_FOUND`).

### 8.3 Locking, Idempotency & Active-Session Safety
1. **Write Locking & Transactions:** Apply grants using the same per-**Player** lock / atomic temp-file rename / DB transaction used by normal gameplay writes so concurrent gameplay and grants cannot race or truncate a save.
2. **Idempotency (`grantId`):** Record applied `grantId`s (in a DB table or atomic save/sidecar journal) so retrying the exact same `grantId` returns `200 OK` with `idempotentReplay: true` and does **not** credit the resource a second time.
3. **Active-Session Safety:**
   - `revoke_before_grant` (default): `apps/api` revokes the target **Player**'s active **Title Session** for that **Title** before calling `/_fa/internal/admin-grant`, preventing a stale open Flash client from flushing outdated balances over the grant; the **Player** simply reloads with the updated balance.
   - `reject_if_active`: `apps/api` (and/or the **Game Adapter** for live stateful TCP/WebSocket sockets) rejects with `409 ACTIVE_SESSION_CONFLICT` while the **Player** is connected.
   - `safe_live_merge`: Only allowed when the **Emulator** performs atomic server-side SQL increments and the client never overwrites balances with stale client totals.
4. **Missing Game Save Behavior:** If the target **Player** has never created a **Game Save** in the **Title**, either return `404 GAME_SAVE_NOT_FOUND` (strongly recommended whenever creating a raw save would bypass tutorials/character creation) or initialize an authentic, tutorial-safe starter save first. Never create partial or corrupted saves.
