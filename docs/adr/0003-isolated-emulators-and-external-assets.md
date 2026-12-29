# Isolated emulator containers and out-of-Git asset storage

No target **Emulator** can be exposed safely untouched behind a public multi-user platform (AcidCaos **Emulators** trust client-supplied user IDs and lack write locks; *Restaurant City* hardcodes domain checks in AS3; *Ninja Saga* bakes server URLs into its SWF), yet the **Emulators** span incompatible licenses (`GPL-3.0`, `MIT`, `PolyForm Noncommercial`, and unlicensed repos) and include ~17+ GB of copyrighted SWFs, Archive.org WARCs, and proprietary Flash/AIR binaries. We will keep `flash-arcade` as a clean platform monorepo (hub, auth/gateway, launcher, **Game Adapters**, deployment manifests, and minimal patch sets), run each **Emulator** in its own container built from a pinned upstream commit or thin fork, and store all game SWFs, WARC archives, and native runtime binaries outside Git in external asset storage.

## Considered Options

- **Vendor / hard-fork all Emulators into one monorepo:** Tangles copyleft and non-commercial licenses across the platform codebase, bloats Git with gigabytes of assets, and makes pulling upstream fixes painful.
- **Run completely untouched upstream containers behind a reverse proxy:** Cannot close passwordless spoofing, missing write locks, or hardcoded client domain locks.

## Consequences

- Each **Emulator** keeps a clean license boundary at the container/repo level and can rebase onto upstream bugfixes.
- Deployment and local dev require an asset provisioning step (object storage / private mirror) separate from `git clone`.
