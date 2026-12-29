# Thin in-fork game adapters with hardened native persistence for v0

Integrating heterogeneous **Emulators** requires enforcing verified **Player** identity, filtering **Neighbors** to Flash Arcade **Friends**, enforcing a single canonical **Game Save** per **Player** per **Title** (replacing AcidCaos's multi-save picker), and closing concurrency bugs (such as unlocked in-memory JSON writes in *Social Empires*). We will place a thin, isolated **Game Adapter** module inside each pinned **Emulator** fork that trusts verified internal identity and **Friend** data from the Edge Auth Gateway, while keeping each AcidCaos **Emulator**'s native persistence hardened in place for v0 (single-writer SQLite WAL for *Empires & Allies*; mutex-locked atomic JSON files for *Social Empires*) with automated daily backups.

## Considered Options

- **Zero-patch external protocol-rewriting sidecar:** Avoids editing **Emulator** code, but breaks on binary AMF0/AMF3 quirks, cannot fix unlocked in-memory write races inside *Social Empires*, and cannot patch hardcoded client domain locks.
- **Immediate PostgreSQL migration for AcidCaos saves in v0:** Offers higher multi-worker write throughput upfront, but creates heavy fork divergence against upstream AcidCaos repos before player concurrency demands it.

## Consequences

- Upstream bugfixes from active **Emulators** (such as `AcidCaos/raisetheempires`) remain straightforward to rebase onto.
- AcidCaos containers run single-process per **Title** in v0 to preserve in-process lock invariants, with migration to PostgreSQL reserved as a per-**Title** scaling upgrade if needed.
- Removing AcidCaos's save-picker ensures every **Friend** maps unambiguously to one visitable **Neighbor** and prevents alt-save self-boosting (explicit "Reset Game Save" replaces manual save creation).
