import { loadEmulator } from "./game.mjs";
import { createAdapter } from "./server.mjs";

const game = await loadEmulator("/app/emulator");
const local = process.env.FA_LOCAL_HTTP === "true";
createAdapter({
  game,
  secret: process.env.FA_GATEWAY_HMAC_SECRET,
  domain: process.env.FA_DOMAIN,
  dbPath: "/data/millionaire-city.sqlite",
  assetRoot: "/assets",
  cdn: process.env.FA_ASSET_CDN_BASE_URL,
  local,
  publicUrl: local ? process.env.PUBLIC_URL || null : null,
  hubOrigin: process.env.FA_HUB_ORIGIN || null,
}).listen(5057, "0.0.0.0");
