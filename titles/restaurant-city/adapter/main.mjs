import { createRequire } from "node:module";
import { once } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createAdapter } from "./http.mjs";
import { createStore } from "./store.mjs";
import { checkAssets, indexAssets } from "./assets.mjs";

export async function start({ host, port, local = false }) {
  const require = createRequire(resolve("package.json"));
  const { prisma: db, databaseProvider } = require("./dist/db/client.js");
  const { ensureLoginAccount, ensureStarterFriends } = require("./dist/db/profile-store.js");
  const { ensureEconomyCatalog, latestStoredImage } = require("./dist/db/rpc-store.js");
  const { encodeArgbPng } = require("./dist/http-server.js");
  const { NPC_NETWORK_UIDS } = require("./dist/db/defaults.js");
  const { resetProfileToStarter } = require("./dist/moderation/snapshots.js");
  const { buildResponse } = require("./dist/rpc/index.js");

  if (databaseProvider !== "PostgreSQL") throw new Error("Restaurant City requires PostgreSQL");
  await ensureEconomyCatalog();
  await ensureStarterFriends();
  const npcs = process.env.RC_SEED_STARTER_FRIENDS === "true" ? NPC_NETWORK_UIDS : [];
  // Do not run the emulator's demo seed/repair loop on every profile read.
  process.env.RC_SEED_STARTER_FRIENDS = "false";
  const root = resolve("public");
  const files = await indexAssets(root);
  const server = createAdapter({
    secret: process.env.FA_GATEWAY_HMAC_SECRET,
    store: createStore({
      db, ensureLoginAccount, resetProfileToStarter, buildResponse, latestStoredImage, encodeArgbPng, npcs,
    }),
    files,
    checkAssets: () => checkAssets(root, process.env.FA_ASSET_CDN_BASE_URL, files, local),
  });
  server.listen(port, host);
  await once(server, "listening");
  console.log("Restaurant City listening at http://" + host + ":" + server.address().port);
  return async () => {
    await new Promise(resolve => server.close(resolve));
    await db.$disconnect();
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const close = await start({ port: 5056, host: "0.0.0.0" });
  process.once("SIGTERM", close);
}
