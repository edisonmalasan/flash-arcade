# Flash Arcade

A unified, strictly non-commercial web arcade platform and companion Desktop Launcher for playing classic Flash / Facebook-era preservation **Titles** online with one **Player** identity, mutual **Friends**, isolated per-**Title** save persistence, and progress-safe **Admin Grants**.

## Repository Map

| Path | Responsibility |
| --- | --- |
| `packages/shared/` | Shared TypeScript types, Zod schemas, HMAC-SHA256 gateway & Admin Grant signer/verifier, Launch Ticket types, and shared retro arcade design tokens (`tokens.css`). |
| `apps/api/` | Fastify + TypeScript Core Platform API (`auth`, `catalog`, `friends`, `Launch Ticket` broker, Caddy `forward_auth`, `Health Poller`, `Admin Grants`, PostgreSQL 17 SQL migrations, Redis 7 ephemeral store, SMTP client, and sliding-window rate limits). |
| `apps/web/` | React + Vite Web Hub (arcade floor spotlight, cabinet grid, Online/Maintenance/Offline LEDs, Delivery Channel badges, signup/verify/login, Friends, Profile, Title launch view, and Admin Panel with Availability, Stale Session Revocation, Safe Grants, and Audit History). |
| `apps/launcher/` | Tauri v2 + React + Rust Companion Desktop Launcher plus origin-locked `ppapi-kiosk` runner, SHA-256 verified Client Runtime inspector (`Flash Player 32` PPAPI/Projector, `Adobe AIR 51.1`), and `flasharcade://` deep-link handler. |
| `infra/python-adapter-kit/` | Shared Python HMAC verification, locked atomic save storage, and Admin Grant helpers used by Tier 1 & Pet Society Python adapters. |
| `infra/` | Production `docker-compose.yml`, `Dockerfile.api`, `Dockerfile.web` (+ SPA `nginx.web.conf`), `Dockerfile.caddy` (with `caddy-dns/cloudflare`), `caddy/Caddyfile`, and operational scripts (`dev-arcade.mjs`, `dev-edge-proxy.mjs`, `sync-assets.mjs`, `validate-titles.mjs`, `compose-merge.mjs`, `backup-saves.sh`). |
| `titles/<slug>/` | All 10 integrated Flash **Title** adapters, minimal upstream patch sets, manifests, Dockerfiles, isolated Compose definitions, Caddy subdomain snippets, local runners, and automated test suites. |
| `GLOSSARY.md` | Canonical domain vocabulary (`Player`, `Title`, `Game Save`, `Emulator`, `Game Adapter`, `Client Runtime`, `Delivery Channel`, `Launch Ticket`, `Title Session`, `Friend`, `Neighbor`, `Admin Grant`). |
| `docs/` | [Title Catalog](docs/title-catalog.md), [Game Adapter Contract](docs/game-adapter-contract.md), [Operator Runbook](docs/operator-runbook.md), and Architectural Decision Records (`docs/adr/0001`–`0013`). |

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

Open **`http://localhost:8080/`** in your browser. For the Desktop Launcher web shell:

```bash
pnpm dev:launcher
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
