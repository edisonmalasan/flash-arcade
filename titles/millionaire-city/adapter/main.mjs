import { loadEmulator } from "./game.mjs";
import { createAdapter } from "./server.mjs";

const game = await loadEmulator("/app/emulator");
createAdapter({
  game,
  secret: process.env.FA_GATEWAY_HMAC_SECRET,
  domain: process.env.FA_DOMAIN,
  dbPath: "/data/millionaire-city.sqlite",
  assetRoot: "/assets",
  cdn: process.env.FA_ASSET_CDN_BASE_URL,
}).listen(5057, "0.0.0.0");
