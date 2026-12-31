# Torque Yard (`car-town` slot)

A clean-room HTML5 garage and quarter-mile tycoon. All cars, names, art and sound are original:
procedural Canvas 2D vectors and Web Audio synthesis. No manufacturer brands, no external assets,
no CDN. The player-facing name is **Torque Yard**; `car-town` is only the platform slug.

- Pin: `clean-room-v1` (MIT). There is no upstream Emulator, so `patches/` is empty.
- Runtime: Node 26, `node:http` and `node:sqlite` (WAL), no extra packages beyond the workspace's shared build.

## Run locally

```bash
pnpm --filter @flash-arcade/shared build
node titles/car-town/local.mjs        # http://127.0.0.1:5063
```

Without `FA_GATEWAY_HMAC_SECRET`, `local.mjs` signs in a loopback-only development Player with two
demo Friends. With the secret set, it accepts only requests signed by a gateway.
`FA_CAR_TOWN_PORT` (or `PORT`) and `FA_CAR_TOWN_DATA_DIR` (default `~/.flash-arcade/car-town`) override defaults.

## Play

- **Garage:** book jobs in the bays, collect Coins and XP, or rush a job for 1 Token. Bay 4 opens at level 4.
- **Showroom / Tune shop:** eight cars, paint and decals, Engine, Turbo and Tires to level 5.
- **Drag race:** GO on green, shift with the needle in the teal band. Race rivals or Friend ghosts.
- **Friends:** view a Friend's cars (read-only) and send one Tune-Up Tip per Friend per UTC day.
  The tip gives that Friend 25 Coins and costs the sender nothing.

## Trust model

The server owns balances, job timers, prices and race results (it replays the shift record with the
same simulation the browser animates). Reaction time and shift steps come from the client, so a
script can fake a perfect run; rewards are bounded by a 6 s race cooldown.

The social graph is only the signed `X-FA-Friend-Ids`. Visiting a non-Friend returns 404.

## Admin Grants

Admins can add `coins` or `tokens`. Setting `level` (Garage Level, 1–99) moves XP to the
start of that level without awarding Tokens. Existing cars, upgrades and jobs are preserved.
Receipts are durable, so replaying a `grantId` does not credit twice. A Player without a save gets
`404 GAME_SAVE_NOT_FOUND`. Direct edits to `xp`, `cars`, `upgrades`, `racesWon` and `jobs` are excluded.

`POST /api/reset` with `{"confirm":"RESET"}` replaces the save with a starter garage. Tips sent and
grant receipts survive the reset.

## Test

```bash
node --test titles/car-town/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only car-town
```
