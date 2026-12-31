# tetris-battle: BLOCK BATTLE // STACK ARENA

Clean-room Native HTML5 Canvas stacker arena. Pin: `clean-room-v1`. License: MIT.
No external assets, no third-party packages, no third-party art, audio or branding.
The slug and catalog name exist only to match the platform catalog route.

## Run locally

```sh
pnpm --filter @flash-arcade/shared build
node titles/tetris-battle/local.mjs     # http://127.0.0.1:5064
```

Without `FA_GATEWAY_HMAC_SECRET`, `local.mjs` signs every request as one local player
(loopback only). With the secret set, it requires real signed gateway headers.
Saves live in `~/.flash-arcade/tetris-battle` (`FA_TETRIS_BATTLE_DATA_DIR`, port
`FA_TETRIS_BATTLE_PORT`).

## Play

| Action | Keys |
| --- | --- |
| Move / soft drop | Left, Right, Down |
| Rotate clockwise / counter | Up or X / Z |
| Hard drop | Space |
| Hold | C or Shift |
| Pause | Esc or P |

Touch buttons cover the same actions.

- **2-Min Arena Battle:** rivals rank 1-20, or a mutual Friend's ghost replay. Most KOs wins, lines sent break ties.
- **Sprint 40L:** clear 40 lines as fast as possible.
- **Friends Leaderboard:** self plus `X-FA-Friend-Ids` only.

A rival match spends 1 energy. At 0 energy it still plays, but awards half coins and no stars.
3 stars unlock the next rival rank.

## Trust model

Identity comes only from signed `X-FA-*` headers. Balances are held on the server.
Match results are reported by the browser: the server bounds and de-duplicates them but
cannot prove them, so records are friendly-competition grade.

## Admin Grants

Admins can add `coins`, `energy` or `tickets` to an existing save. Setting `level`
(Arena Rank, 1–20) resets cumulative stars to three per completed rank. For example,
rank 4 starts at 9 stars. Direct edits to `rank`, `stars`, `wins`, `losses`, `kos`,
`bestSprintMs` and `highScore` are excluded.

## Test

```sh
node --test titles/tetris-battle/tests/*.test.mjs
```
