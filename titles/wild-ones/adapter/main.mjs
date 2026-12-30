import { MongoClient } from "mongodb";
import * as ws from "ws";
import profile from "../../../shared/profile.js";
import { webServer } from "./runtime.mjs";

const env = process.env;
const mongo = new MongoClient(env.MONGO_URI, { serverSelectionTimeoutMS: 1500 });
await mongo.connect();
const localHttp = env.FA_LOCAL_HTTP === "true";
const server = await webServer({
  origin: env.TITLE_ORIGIN, cdnBase: env.FA_ASSET_CDN_BASE_URL,
  secret: env.FA_GATEWAY_HMAC_SECRET,
  game: { host: env.GAME_HOST, port: Number(env.GAME_PORT) },
  ...(localHttp ? { local: { lobbyOnly: false } } : {})
}, mongo.db(env.DB_NAME), profile, ws);
server.listen(5058, "0.0.0.0");
