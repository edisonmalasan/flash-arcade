# TypeScript core platform stack with PostgreSQL, Redis, and Caddy

Flash Arcade's platform layer spans a web hub, core identity/catalog/**Friend** API, **Launch Ticket** broker, Edge Auth Gateway, and Tauri desktop launcher frontend, while sitting in front of heterogeneous **Emulator** containers on wildcard subdomains. We will build the core platform as a **pnpm TypeScript monorepo** (`apps/web` with React + Vite, `apps/api` with Fastify + Drizzle ORM + Zod, `apps/launcher` with Tauri v2 + React, and `packages/shared`), backed by **PostgreSQL** (canonical **Players**, **Friends**, **Titles**, and moderation/audit logs), **Redis** (sessions, single-use **Launch Tickets**, rate limits, and availability heartbeats), and **Caddy** as the edge reverse proxy (automatic wildcard TLS and `forward_auth` routing to internal **Emulator** containers).

## Considered Options

- **Next.js full-stack monolith + separate Vite SPA for Tauri:** Reduces one deployable container, but couples Caddy's `forward_auth` hot path to Next.js and diverges Web Hub tooling from the Tauri launcher UI.
- **SvelteKit full-stack + Svelte 5 Tauri launcher:** Viable alternative, not chosen in favor of React ecosystem alignment.
- **Python Core API (FastAPI) + TypeScript Frontend + Nginx/Traefik:** Shares a language with Python **Emulators**, but splits the platform itself across two languages and requires extra plumbing for wildcard TLS and `forward_auth`.
- **Go Edge Auth Gateway / Core API + TypeScript Frontend:** Minimizes gateway memory footprint, at the cost of splitting platform schemas, auth logic, and UI across Go and TypeScript.

## Consequences

- Platform types, React UI components, validation schemas, and API contracts are shared directly across `apps/web`, `apps/api`, and `apps/launcher`.
- Keeping `apps/api` standalone isolates Caddy's latency-sensitive `forward_auth` and `/health` polling paths from frontend deployments.
- Caddy's DNS-01 wildcard certificate support and `forward_auth` simplify onboarding each new `<title-slug>.play.<domain>` **Title** container.
