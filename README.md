# Flash Arcade

Flash Arcade is a non-commercial arcade for the Web, Windows and Android. One Player account connects your Friends and keeps a separate Game Save for each of the [13 playable Titles](docs/title-catalog.md). Ten use Flash or AIR and three are clean-room Native HTML5 games.

| Play on | Available games |
| --- | --- |
| Web Hub | 10 in the current tab at `/play/:slug` (7 Ruffle WASM and 3 Native HTML5). The Play Shell uses the Versus Select motion loader with Ruffle’s own splash disabled. |
| Windows Desktop App | 9 native launches via Flash Player 32 PPAPI, Flash Projector or Adobe AIR. FarmVille is PC Desktop Only. |
| Android | 12 of 13, with 10 in the landscape WebView and 2 via AIR companions (Ninja Saga and Backyard Monsters). Only FarmVille is locked. |

The [operator runbook](docs/operator-runbook.md) covers Account Recovery, Player Moderation and Admin Level Configuration (`mode: "set"`) for Social Empires, Social Wars and Backyard Monsters.

## Repository Map

| Path | Responsibility |
| --- | --- |
| `packages/shared/` | Shared TypeScript types, Zod schemas, HMAC-SHA256 gateway & Admin Grant signer/verifier, Launch Ticket types, and shared retro arcade design tokens (`tokens.css`). |
| `apps/api/` | Fastify + TypeScript Core Platform API (`auth`, `catalog`, `friends`, `Launch Ticket` broker, Caddy `forward_auth`, `Health Poller`, `Admin Grants`, PostgreSQL 17 SQL migrations, Redis 7 ephemeral store, SMTP client, and sliding-window rate limits). |
| `apps/web/` | React + Vite Web Hub and PWA with the Arcade Floor, Play Shell, `/downloads`, Friends, Profile, email verification and the Admin Panel. |
| `apps/launcher/` | Tauri v2 + React + Rust Desktop App (`FlashArcade-Setup.exe`) sharing the Web Hub UI with a `flasharcade://` handler and a Client Runtimes inspector for installation and SHA-256 checks. |
| `apps/android/` | Capacitor + Android Gradle App (`FlashArcade.apk`) with Friends, confirmed Game Save resets, Ruffle and Native HTML5 play with virtual controls, and HARMAN Adobe AIR companion handoff. |
| `infra/python-adapter-kit/` | Shared Python HMAC verification, locked atomic save storage, and Admin Grant helpers used by Tier 1 & Pet Society Python adapters. |
| `infra/` | Production `docker-compose.yml`, `Dockerfile.api`, `Dockerfile.web` (+ SPA `nginx.web.conf`), `Dockerfile.caddy` (with `caddy-dns/cloudflare`), `caddy/Caddyfile`, and operational scripts (`dev-arcade.mjs`, `dev-edge-proxy.mjs`, `sync-assets.mjs`, `validate-titles.mjs`, `compose-merge.mjs`, `backup-saves.sh`). |
| `titles/<slug>/` | All 13 Title implementations, manifests, isolated Compose definitions, local runners and tests. Flash/AIR integrations also include adapters and upstream patches. |
| `GLOSSARY.md` | Canonical domain vocabulary (`Player`, `Title`, `Game Save`, `Emulator`, `Game Adapter`, `Client Runtime`, `Delivery Channel`, `Launch Ticket`, `Title Session`, `Friend`, `Neighbor`, `Admin Grant`). |
| `docs/` | [Title Catalog](docs/title-catalog.md), [Game Adapter Contract](docs/game-adapter-contract.md), [Operator Runbook](docs/operator-runbook.md), and Architectural Decision Records (`docs/adr/0001`–`0014`). |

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
4. Ready local **Title** backends. Use `--all-titles` to request all 13 or `--titles slug1,slug2` to select a subset.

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
