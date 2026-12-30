# BYM Refitted overlay

The Docker build checks out server source at `4be7fb2`, bundles the shared
gateway verifier and Admin Grant schemas and copies `adapter/` to `server/src/fa/`
and `title.manifest.json` to `server/src/`. From the pinned
`server/` directory it runs `bun /app/patches/apply.mjs` once. Each edit
checks for a matching source anchor. Reapply to a clean checkout when testing
a new pin.

- Server startup initializes the isolated schema, installs gateway checks
  before body parsing and wraps native routes inside the Player transaction.
  The Bun listeners replace raw Flash policy and unguarded chat listeners.
- Router registration removes account management, public bulk API, debug
  and native Friend mutation routes. The login controller retains BYM's
  game-info response with the adapter-issued JWT. Native error responses
  omit stack traces.
- Request-local Friend IDs replace BYM's persistent graph for list, gift,
  mail picker and map lookups. Direct Neighbors use that projection instead
  of filling empty slots from random saves.
- Transfer and migration queries require owner matches. Wild-monster expiry
  only applies to tribe saves. Map URLs use the public Title origin.
- Outpost loot locks the defender's main yard before reading its resources.
  This keeps an attack from writing back a stale copy during an Admin Grant.

The application runs the patched TypeScript through Bun so MikroORM can
discover its native TypeScript migrations. The build also bundles the entry
point as a check on the patched import graph.
