# Flash Arcade

A unified, strictly non-commercial web arcade platform, Windows Desktop App (`FlashArcade-Setup.exe`), and bundled Native Android App (`FlashArcade.apk`) for playing classic Flash / Facebook-era preservation **Titles** online with one **Player** identity, mutual **Friends**, isolated per-**Title** save persistence, and progress-safe **Admin Grants**.

## Repository Map

| Path | Responsibility |
| --- | --- |
| `packages/shared/` | Shared TypeScript types, Zod schemas, HMAC-SHA256 gateway & Admin Grant signer/verifier, Launch Ticket types, and shared retro arcade design tokens (`tokens.css`). |
| `apps/api/` | Fastify + TypeScript Core Platform API (`auth`, `catalog`, `friends`, `Launch Ticket` broker, Caddy `forward_auth`, `Health Poller`, `Admin Grants`, PostgreSQL 17 SQL migrations, Redis 7 ephemeral store, SMTP client, and sliding-window rate limits). |
| `apps/web/` | React + Vite Web Hub + PWA (Versus Select arcade floor, `/downloads` Get Apps route for `FlashArcade-Setup.exe` & `FlashArcade.apk`, Online/Maintenance/Offline LEDs, Delivery Channel badges, Cloudflare Turnstile signup/verify/login, Friends, Profile, Title launch view, and Admin Panel with Availability, Stale Session Revocation, Safe Grants, and Audit History). |
| `apps/launcher/` | Tauri v2 + React + Rust Desktop App (`FlashArcade-Setup.exe`) sharing the Web Hub UI plus origin-locked `ppapi-kiosk` runner, SHA-256 verified Client Runtime manifest inspector (`Flash Player 32` PPAPI/Projector, `Adobe AIR 51.1`), and `flasharcade://` deep-link handler. |
| `apps/android/` | Bundled Capacitor + Android Gradle App (`FlashArcade.apk`) with Flash Arcade login, Cross-Title Friends, fullscreen landscape Ruffle WebView + virtual touch controls (*Empires & Allies*, *Restaurant City*, *Wild Ones*), native HARMAN Adobe AIR companion handoff (*Ninja Saga*, *Backyard Monsters*), and strict PC-Desktop-Only gating for Flash 32 PPAPI Titles (*Social Empires*, *Social Wars*, *FarmVille*, *Pet Society*, *Millionaire City*). |
| `infra/python-adapter-kit/` | Shared Python HMAC verification, locked atomic save storage, and Admin Grant helpers used by Tier 1 & Pet Society Python adapters. |
| `infra/` | Production `docker-compose.yml`, `Dockerfile.api`, `Dockerfile.web` (+ SPA `nginx.web.conf`), `Dockerfile.caddy` (with `caddy-dns/cloudflare`), `caddy/Caddyfile`, and operational scripts (`dev-arcade.mjs`, `dev-edge-proxy.mjs`, `sync-assets.mjs`, `validate-titles.mjs`, `compose-merge.mjs`, `backup-saves.sh`). |
| `titles/<slug>/` | All 10 integrated Flash **Title** adapters, minimal upstream patch sets, manifests, Dockerfiles, isolated Compose definitions, Caddy subdomain snippets, local runners, and automated test suites. |
| `GLOSSARY.md` | Canonical domain vocabulary (`Player`, `Title`, `Game Save`, `Emulator`, `Game Adapter`, `Client Runtime`, `Delivery Channel`, `Launch Ticket`, `Title Session`, `Friend`, `Neighbor`, `Admin Grant`). |
| `docs/` | [Title Catalog](docs/title-catalog.md), [Game Adapter Contract](docs/game-adapter-contract.md), [Operator Runbook](docs/operator-runbook.md), and Architectural Decision Records (`docs/adr/0001`–`0014`). | |

## Quick Start (One-Command Local Stack)

```bash
pnpm install
pnpm build
pnpm dev:arcade
```

`pnpm dev:arcade` automatically starts:
1. Real **PostgreSQL 17** (`127.0.0.1:55432`, auto-migrated via `apps/api/drizzle/0001_initial.sql`),
2. **Core API** (`http://127.0.0.1:4000`, seeded with `arcade_admin` and `player_one`),
3. **Dev Edge Proxy** (`http://localhost:8080`, mirroring Caddy's `*.play.localhost` subdomain routing, `forward_auth`, and public blocking of `/health`, `/_fa/internal*`, `/api/gateway/*`, `/api/internal/*`),
4. Ready local **Title** backends (`--all-titles` boots all 10 simultaneously; `--titles slug1,slug2` selects a subset).

Open **`http://localhost:8080/`** in your browser. For the Desktop App or Android App web previews:

```bash
pnpm dev:launcher
pnpm dev:android
```

### Local Docker Testing Stack (No Domain / No Cloudflare Required)

If you prefer testing the full containerized stack locally via Docker Desktop (`postgres`, `redis`, `api`, `web`, stock `caddy:2.9-alpine` on `:8080`, plus provisioned playable Titles such as **Empires & Allies** and **Wild Ones**):

```bash
pnpm docker:local:up
# Open http://localhost:8080/
# Stop containers:
pnpm docker:local:down
```

## External Asset Provisioning (ADR 0003)

No copyrighted `.swf`, `.warc.gz`, `.exe`, `.dll`, `.apk`, or `.air` binaries are stored in Git. Manage external assets and SHA-256 verification with:

```bash
pnpm assets:status
pnpm assets:provision <slug|all> --from <path-to-folder-or-archive>
pnpm assets:verify
```

See [docs/operator-runbook.md](docs/operator-runbook.md) for the full per-**Title** asset checklist, expected hashes, Cloudflare R2 upload workflow, Desktop Launcher Windows build prerequisites, and production Docker Compose deployment guide.

## Verification Suite

```bash
pnpm build
pnpm typecheck
pnpm test
pnpm test:infra
pnpm test:python-kit
pnpm validate:titles:test
cargo check --manifest-path apps/launcher/src-tauri/Cargo.toml --tests
```
