# Cross-player save isolation, off-box backups, and no user save imports

AcidCaos **Emulators** were designed for local single-player play and do not server-validate every client currency, timer, or command payload, while accepting arbitrary user-uploaded local saves introduces trivial balance exploits and deserialization/RCE attack surfaces (`Py3AMF`, JSON/SQLite blobs). We will enforce strict cross-**Player** **Game Save** isolation at the **Game Adapter** boundary alongside edge rate limits, anomaly logging, admin rollback/reset/ban tools, and automated daily encrypted off-box backups (14–30 day retention); we will permanently block user-uploaded **Game Save** imports, defer optional read-only **Game Save** export to post-v0, and avoid rewriting AcidCaos game logic for full server-authoritative anti-cheat in v0.

## Considered Options

- **Allow user Save Imports for AcidCaos Titles:** Lets returning AcidCaos users migrate local saves, but opens the portal to hacked max-level imports and crafted payload exploits.
- **Rewrite AcidCaos Emulators for full server-authoritative anti-cheat in v0:** Eliminates client resource tampering in casual social **Titles**, at the cost of massive scope explosion and permanent fork divergence from upstream AcidCaos repos.

## Consequences

- No **Player** can read, corrupt, or overwrite another **Player**'s **Game Save**, even if a single **Player** tampers with their own AcidCaos client traffic.
- Competitive Tier 2 **Titles** (*Backyard Monsters*, *Wild Ones*, *Ninja Saga*) continue relying on their **Emulators**' native server-side validation.
- Banned **Players**' **Game Saves** are retained for 30 days for appeal handling before deletion.
