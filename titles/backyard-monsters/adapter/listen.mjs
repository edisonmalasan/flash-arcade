import { initGateway, handleMessage, handleClose } from "../chat/chatGateway.js";

// Reuse the native chat handlers on both internal listeners. Koa only listens
// on loopback. Neither raw Flash sockets nor the upstream policy port are used.
export function startChatServer(adapter, port) {
  initGateway();
  const hostname = process.env.FA_BYM_BIND_HOST || "127.0.0.1";
  const websocket = {
    message: (ws, data) => adapter.chatMessage(ws, data, handleMessage),
    close: handleClose,
    idleTimeout: 120,
  };
  Bun.serve({ hostname, port: Number(process.env.CHAT_WS_PORT), fetch: adapter.upgrade, websocket });
  Bun.serve({
    hostname, port, websocket, maxRequestBodySize: 8 * 1024 * 1024,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/chat") || req.headers.has("upgrade")) {
        return adapter.upgrade(req, server);
      }
      const headers = new Headers(req.headers);
      headers.delete("connection");
      headers.delete("transfer-encoding");
      headers.delete("content-length");
      headers.set("host", new URL(process.env.BASE_URL).host);
      return fetch("http://127.0.0.1:3001" + url.pathname + url.search, {
        method: req.method, headers, body: req.body, redirect: "manual",
      });
    },
  });
}
