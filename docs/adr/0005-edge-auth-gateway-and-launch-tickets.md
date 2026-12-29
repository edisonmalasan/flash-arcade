# Edge auth gateway and launch tickets over private emulator network

Half of the target **Emulators** lack real multi-user authentication (AcidCaos **Emulators** trust client-supplied `USERID`, hardcoded `user_key`, or non-`HttpOnly` cookie swapping; *Pet Society* and *Millionaire City* are single-user), and native **Client Runtimes** do not share the web hub's browser cookie jar. We will centralize all **Player** authentication, sessions, rate limits, and bans in an Edge Auth Gateway in front of a private internal **Emulator** network, using short-lived, single-use **Launch Tickets** exchanged at each **Game Adapter** to bind game sessions strictly to the verified `player_id`.

## Considered Options

- **Sync credentials into each Emulator's native user table:** Duplicates auth and ban state across 5+ database schemas and still cannot secure passwordless **Emulators**.
- **External OIDC IdP wired directly into Emulators:** Heavyweight and mismatched to Flash AMF, binary RPC, and raw TCP socket protocols.

## Consequences

- No **Emulator** container exposes ports directly to the public internet; all HTTP, AMF, and WebSocket-to-TCP traffic terminates at the Edge Auth Gateway.
- Every **Game Adapter** must strip or override untrusted client identity fields (`USERID`, `user_key`, save-picker cookies) and trust only the verified identity from the gateway.
- Each **Player** may hold at most one active **Title Session** per **Title** (redeeming a new **Launch Ticket** invalidates the prior **Title Session** in Redis to prevent concurrent save corruption), and banning a **Player** immediately revokes all active platform sessions and **Title Sessions**.
