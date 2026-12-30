// Host development entry point. Binds to loopback only.
//
// With FA_GATEWAY_HMAC_SECRET set, requests must arrive with signed gateway headers.
// Without it, this runs in solo mode: it signs a local Player's headers itself so the
// club is playable directly in a browser. Solo mode does not exist in the container.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { signGatewayHeaders } from "../../packages/shared/dist/headers-node.js";
import { createAdapter } from "./adapter/server.mjs";

const env = process.env;
const port = Number(env.FA_NEON_NIGHTS_CLUB_PORT || env.PORT || 5062);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
const data = resolve(env.FA_NEON_NIGHTS_CLUB_DATA_DIR || join(homedir(), ".flash-arcade", "neon-nights-club"));
const solo = !env.FA_GATEWAY_HMAC_SECRET?.trim();
const secret = solo ? randomBytes(32).toString("hex") : env.FA_GATEWAY_HMAC_SECRET;

const server = createAdapter({ secret, dbPath: join(data, "neon-nights-club.sqlite") });
if (solo) {
  server.prependListener("request", (req) => {
    // Refuse DNS-rebinding requests: only a loopback Host gets the local identity.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return;
    const signed = signGatewayHeaders({
      playerId: "00000000-0000-4000-8000-000000000001", playerName: "Local DJ", playerRole: "Player",
      titleSlug: "neon-nights-club", sessionId: "local", friendIds: [],
    }, secret);
    for (const [name, value] of Object.entries(signed)) req.headers[name.toLowerCase()] = value;
  });
}
server.listen(port, "127.0.0.1", () => {
  console.log(`Neon Nights Club${solo ? " (solo mode)" : ""} on http://127.0.0.1:${server.address().port}`);
});
