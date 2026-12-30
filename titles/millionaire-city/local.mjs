import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadEmulator } from "./adapter/game.mjs";
import { createAdapter } from "./adapter/server.mjs";
import { build } from "./patches/build.mjs";

const env = process.env;
const secret = env.FA_GATEWAY_HMAC_SECRET;
if (!secret?.trim()) throw new Error("Set FA_GATEWAY_HMAC_SECRET to the Core API's local secret.");
const port = Number(env.FA_MCITY_PORT ?? 5057);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid FA_MCITY_PORT");
const data = resolve(env.FA_MCITY_DATA_DIR || join(homedir(), ".flash-arcade", "millionaire-city"));
const assetRoot = resolve(env.FA_MILLIONAIRE_CITY_ASSETS || join(data, "assets"));
mkdirSync(data, { recursive: true });

// Upstream reads the rule tables during module initialization.
env.FA_MCITY_ASSETS = assetRoot;
const output = mkdtempSync(join(tmpdir(), "mc-engine-"));
try {
  build(output);
  const game = await loadEmulator(output);
  const server = createAdapter({
    game, secret, assetRoot, domain: env.FA_DOMAIN || "flasharcade.local",
    dbPath: join(data, "millionaire-city.sqlite"), cdn: env.FA_ASSET_CDN_BASE_URL,
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Millionaire City listening on http://127.0.0.1:${server.address().port}`);
  });
} finally {
  rmSync(output, { recursive: true, force: true, maxRetries: 3 });
}
