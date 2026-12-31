import { mongoStore } from "./store.mjs";
import { adapter } from "./server.mjs";

export async function webServer(options, db, profile, { WebSocketServer, createWebSocketStream }) {
  const store = mongoStore(db, profile);
  await store.init();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  sockets.on("headers", headers => headers.push("Cache-Control: no-store"));
  return adapter({
    ...options, store,
    accept(req, socket, head, ready) {
      sockets.handleUpgrade(req, socket, head, ws => {
        ws.on("message", (_, binary) => { if (!binary) ws.terminate(); });
        ready(createWebSocketStream(ws));
      });
    }
  });
}
