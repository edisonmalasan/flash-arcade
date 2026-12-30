// Run Torque Yard on loopback. With FA_GATEWAY_HMAC_SECRET set, it expects a real signing gateway
// (for example the local edge proxy). Without it, a local development Player is signed in for you.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { signGatewayHeaders } from "../../packages/shared/dist/headers-node.js";
import { createAdapter } from "./adapter/server.mjs";
import { seedDemoFriends } from "./adapter/demo.mjs";

const env = process.env;
const port = Number(env.FA_CAR_TOWN_PORT || env.PORT || 5063);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid FA_CAR_TOWN_PORT");
const data = resolve(env.FA_CAR_TOWN_DATA_DIR || join(homedir(), ".flash-arcade", "car-town"));
const devMode = !env.FA_GATEWAY_HMAC_SECRET?.trim();
const secret = devMode ? randomBytes(32).toString("hex") : env.FA_GATEWAY_HMAC_SECRET;
const dbPath = join(data, "car-town.sqlite");
const server = createAdapter({ secret, dbPath });

if (devMode) {
  const friendIds = seedDemoFriends(dbPath);
  server.prependListener("request", (req) => {
    // Loopback Host only, so a DNS-rebinding page cannot borrow the development identity.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "") || req.url.startsWith("/_fa/")) return;
    const signed = signGatewayHeaders({
      playerId: "00000000-0000-4000-8000-000000000001", playerName: "Local Driver", playerRole: "Player",
      titleSlug: "car-town", sessionId: "local-dev", friendIds,
    }, secret);
    for (const [name, value] of Object.entries(signed)) req.headers[name.toLowerCase()] = value;
  });
}

server.listen(port, "127.0.0.1", () => {
  console.log(`Torque Yard: http://127.0.0.1:${server.address().port}${devMode ? "  (local development Player)" : ""}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
