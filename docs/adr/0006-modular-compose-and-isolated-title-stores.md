# Modular Docker Compose and isolated per-title data stores

The 10 preservation **Emulators** span Python, Node, Bun, and PHP across four database engines (PostgreSQL, MySQL, MongoDB, SQLite/JSON) alongside ~17+ GB of static SWF and Archive.org WARC assets (*FarmVille* alone downloads ~17 GB). We will deploy Flash Arcade via modular Docker Compose on VPS or bare-metal hosts with isolated per-**Title** data stores matching each **Emulator**'s native engine (separate databases/schemas/credentials or locked persistent volumes with daily off-box backups), and serve heavy static game assets from S3-compatible object storage (such as Cloudflare R2) behind a CDN.

## Considered Options

- **Kubernetes with managed cloud databases per Title:** Adds substantial operational complexity and fixed monthly cost mismatched to a free, non-commercial portal.
- **Migrate every Emulator onto one unified PostgreSQL schema:** Requires rewriting MongoDB (*Wild Ones*), MySQL/Laravel (*Ninja Saga*), and binary saves (*Pet Society*), breaking upstream mergeability.

## Consequences

- Each **Title** can be backed up, placed into `Maintenance`, scaled, or retired independently without database schema coupling to other **Titles**.
- Provisioning and CI/CD pipelines must manage external asset bucket syncing separately from container image builds.
