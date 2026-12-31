# Neon Nights Club

An original, clean-room isometric nightclub management game in plain HTML5 Canvas and Web Audio
(ADR 0004). No third-party art, music, code or runtime assets.

| | |
| --- | --- |
| Version pin | `clean-room-v1` (there is no upstream Emulator) |
| License | MIT |
| Internal port | 5062 |
| Social | `friend_filtered` |
| Storage | SQLite WAL, volume `fa_neon_nights_club_data` |

## Play locally

```sh
pnpm install
pnpm --filter @flash-arcade/shared build
node titles/neon-nights-club/local.mjs
```

Open http://127.0.0.1:5062. Without `FA_GATEWAY_HMAC_SECRET` this is solo mode: the runner signs a
local Player for loopback requests. With the secret set, signed gateway headers are required.
The save lives in `~/.flash-arcade/neon-nights-club` (`FA_NEON_NIGHTS_CLUB_DATA_DIR` overrides it;
`FA_NEON_NIGHTS_CLUB_PORT` or `PORT` changes the port).

## How it plays

- Guests leave tips. Click the gold coins (or press C).
- Buy, move, upgrade and sell dance tiles, speakers, bars, VIP booths, laser rigs and bouncers.
  More appeal means faster tips, a bigger crowd and a faster hype meter.
- Each of the four synthesized tracks favours one item type (+50% appeal for it).
- A full hype meter triggers a 20 second Hype Drop with double tips. A VIP pass fills the meter.
- Friends' clubs can be visited read-only. A Guest Set earns the visiting DJ 30 coins, once per
  Friend per 24 hours. The host's save is never written.

## Trust model

The server owns coins, tips, hype, cooldowns and layout. The browser sends intents only, so a
modified client cannot mint coins. Identity and Friends come only from the signed `X-FA-*` headers.
Friend names are read from their own club saves; a Friend without a club is listed without a name.

## Admin Grants

Admins can add `coins` or `vip_passes` to an existing club. Setting `level` (Club Level, 1–99)
moves XP to the start of that level and leaves item upgrades intact. Repeating a `grantId`
returns the original receipt. Direct edits to `xp`, `hype`, `layout`, `tracksUnlocked` and
`totalGuests` are excluded.

## Tests

```sh
node --test titles/neon-nights-club/tests/*.test.mjs
node infra/scripts/validate-titles.mjs --run-tests --only neon-nights-club
```
