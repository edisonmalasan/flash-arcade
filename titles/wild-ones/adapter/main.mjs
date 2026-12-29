import { MongoClient } from "mongodb";
import { WebSocketServer, createWebSocketStream } from "ws";
import profile from "../../../shared/profile.js";
import { mongoStore } from "./store.mjs";
import { adapter } from "./server.mjs";

const env = process.env;
const mongo = new MongoClient(env.MONGO_URI, { serverSelectionTimeoutMS: 1500 });
await mongo.connect();
const store = mongoStore(mongo.db(env.DB_NAME), profile);
await store.init();

const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
adapter({
  store, origin: env.TITLE_ORIGIN, cdnBase: env.FA_ASSET_CDN_BASE_URL,
  secret: env.FA_GATEWAY_HMAC_SECRET,
  game: { host: env.GAME_HOST, port: Number(env.GAME_PORT) },
  accept(req, socket, head, ready) {
    sockets.handleUpgrade(req, socket, head, ws => {
      ws.on("message", (_, binary) => { if (!binary) ws.terminate(); });
      ready(createWebSocketStream(ws));
    });
  }
}).listen(5058, "0.0.0.0");
