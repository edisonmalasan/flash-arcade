# Flash Arcade

A unified platform where registered players discover, launch, and play preserved classic web games with shared identity and cross-title social relationships.

## Language

**Player**:
A registered person on Flash Arcade with a single platform identity.
_Avoid_: User, account

**Title**:
A playable game entry in the Flash Arcade catalog, carrying an availability state (`Online`, `Maintenance`, or `Offline`).
_Avoid_: Game, app

**Game Save**:
A **Player**'s single canonical persisted state inside a specific **Title**; any native multi-character slots exist inside that save rather than as separate saves.
_Avoid_: Game account, profile, save file

**Emulator**:
A third-party preservation codebase that implements a **Title**'s server and client protocol.
_Avoid_: Backend, private server

**Game Adapter**:
The integration boundary that connects a **Title**'s **Emulator** to Flash Arcade's **Player** identity, **Friend** graph, persistence, and availability checks.
_Avoid_: Wrapper, fork, plugin

**Client Runtime**:
The execution environment on a **Player**'s device required to run a **Title**.
_Avoid_: Flash engine, game player

**Delivery Channel**:
A player-facing platform surface through which a **Title** is offered (`Web`, `Desktop`, or `Android`).
_Avoid_: Platform, device, target

**Launch Ticket**:
A short-lived, single-use credential issued to an authenticated **Player** to start a **Title** session across a **Client Runtime** or **Title** origin boundary.
_Avoid_: Handoff token, deep-link token, game token

**Title Session**:
The single active authenticated session for a **Player** inside a specific **Title**, minted by redeeming a **Launch Ticket**; starting a new one invalidates any prior session for that **Player** and **Title**.
_Avoid_: Game cookie, tab session

**Friend**:
A mutual platform-level relationship between two **Players** on Flash Arcade.
_Avoid_: Buddy, connection

**Neighbor**:
An in-game visitable world, base, or space inside a **Title**, owned by a **Friend**, another **Player**, or a non-player character.
_Avoid_: Friend (when referring to in-game worlds), ally

**Admin Grant**:
An audited, progress-safe addition of explicitly declared resources or items applied by an administrator to a specific **Player**'s **Game Save** inside a **Title**.
_Avoid_: Cheat, save edit, top-up, gift hack
