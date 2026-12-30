import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { signGatewayHeaders } from "../../packages/shared/dist/headers-node.js";
import { createAdapter } from "./adapter/server.mjs";

const env = process.env;
const configured = env.FA_GATEWAY_HMAC_SECRET?.trim();
const secret = configured || randomBytes(32).toString("hex");
const port = Number(env.FA_TETRIS_BATTLE_PORT || env.PORT || 5061);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
const data = resolve(env.FA_TETRIS_BATTLE_DATA_DIR || join(homedir(), ".flash-arcade", "tetris-battle"));
mkdirSync(data, { recursive: true });

const server = createAdapter({ secret, dbPath: join(data, "tetris-battle.sqlite") });

// Solo development only: with no platform secret there is no gateway, so sign one local player.
if (!configured) {
  const [handle] = server.listeners("request");
  server.removeListener("request", handle);
  server.on("request", (req, res) => {
    // Loopback Host check stops DNS-rebinding pages from borrowing the local identity.
    if (/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) {
      const signed = signGatewayHeaders({
        playerId: "00000000-0000-4000-8000-000000000001", playerName: "Local Player",
        playerRole: "Player", titleSlug: "tetris-battle", sessionId: "local", friendIds: [],
      }, secret);
      for (const [name, value] of Object.entries(signed)) req.headers[name.toLowerCase()] = value;
    }
    handle(req, res);
  });
}

server.listen(port, "127.0.0.1", () => {
  console.log(`Block Battle listening on http://127.0.0.1:${server.address().port}`);
});
