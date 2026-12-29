# Platform-owned friend graph with incremental per-title projection

Upstream **Emulators** disagree sharply on social state: AcidCaos **Emulators** expose every save on the server as a **Neighbor**, multi-user **Emulators** (*Backyard Monsters*, *Restaurant City*, *Wild Ones*, *Ninja Saga*) keep separate in-game friend tables, and single-player **Emulators** (*Pet Society*, *Millionaire City*) have no multi-user **Neighbor** model at all. Flash Arcade will own the canonical **Friend** graph at the platform level and project it into **Titles** whose **Emulators** support server-side **Neighbors**, while initially hosting single-player **Emulators** as cloud-saved solo **Titles** with NPC **Neighbors**.

## Considered Options

- **Decoupled platform-only friends:** Leaves in-game **Neighbors** unrelated to a **Player**'s Flash Arcade **Friends** (and exposes unrelated strangers in AcidCaos **Titles**).
- **Full cross-player rewrite for all 13 Titles upfront:** Requires reverse-engineering and rewriting binary protocols for *Pet Society* and *Millionaire City* before shipping.

## Consequences

- AcidCaos **Game Adapters** must filter **Neighbor** queries against the **Player**'s Flash Arcade **Friends** (plus NPCs) rather than returning every **Game Save** on the server.
- Single-player **Emulators** still need multi-tenant **Game Save** storage per **Player**, even without live **Neighbor** visits.
