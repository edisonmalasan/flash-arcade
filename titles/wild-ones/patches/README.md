# Overlay for 94c6a6b

The source stage runs `node patches/apply.mjs` from the pinned checkout after copying `adapter/rooms.mjs`. Every substitution requires exactly one matching anchor. The build stops on drift.

- The web target supplies its own entry point in place of web/app.js. It installs only mongodb and ws from the upstream web lock. No login UI, auth cookies, registration or imports are routed.
- game/handler.js binds lobby and game login to the adapter launch ID. It records the owner on custom slots and enforces Friend membership when reserving a seat and when consuming a game ticket. Public slots retain the upstream auto fill policy.
- game/client/client.lobby.js and game/database.js propagate launch and owner metadata into the game ticket. Generic saves use the upstream mutable field filter. Purchase and match receipt handling stay native.
- game/client/client.lobby.js and game/client/client.game.js capture faLastGrant on the connection at profile load. Both snapshot update filters require that marker, including the forced match fallback. Null matches pre-grant saves. Receipt metadata stays outside the movie DTO.
- game/handler.js and shared/player-wire.js project public player records for join broadcasts and room rosters. Only the active pet and public stats travel to opponents. Server-created bots use their native controller and loadouts.

No SWF modification or game binary is part of this overlay.
