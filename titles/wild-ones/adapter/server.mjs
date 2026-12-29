import { createServer } from "node:http";
import { connect } from "node:net";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { bridge } from "./bridge.mjs";
import { gamePage } from "./page.mjs";
import { Launches } from "./store.mjs";

function probe(game) {
  return new Promise((resolve, reject) => {
    const tcp = connect(game);
    tcp.once("connect", () => { tcp.destroy(); resolve(); });
    tcp.once("error", reject);
    tcp.setTimeout(1500, () => tcp.destroy(new Error("TCP timeout")));
  });
}

async function health(store, game) {
  const [storage, tcp] = await Promise.allSettled([store.ping(), probe(game)]);
  const state = result => result.status === "fulfilled" ? "ok" : "error";
  const checks = { storage: state(storage), tcp: state(tcp) };
  const { repo, pinnedCommit } = manifest.upstream;
  return {
    status: Object.values(checks).every(check => check === "ok") ? "ok" : "degraded",
    titleSlug: manifest.slug, emulator: { repo, pinnedCommit }, checks,
    timestamp: new Date().toISOString()
  };
}

async function body(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") return;
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) return;
  }
  try { return JSON.parse(raw); } catch { return; }
}

export function adapter({ secret, store, game, accept, origin, cdnBase }) {
  if (!secret || new URL(origin).origin !== origin || !origin.startsWith("https://")) {
    throw new Error("Missing gateway secret or invalid Title origin");
  }
  const base = new URL(cdnBase);
  if (base.protocol !== "https:" || base.search || base.hash || base.username || base.password) {
    throw new Error("Expected HTTPS CDN base URL");
  }
  const cdn = base.href.replace(/\/$/, "") + "/wild-ones";
  const launches = new Launches(store);
  const verify = req => verifyGatewayHeaders(req.headers, { expectedTitleSlug: manifest.slug, secret }).identity;
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    const send = (status, data) => res.writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(data));
    try {
      const path = req.url.split("?")[0];
      const get = req.method === "GET";
      if (get && path === "/health") {
        const result = await health(store, game);
        return send(result.status === "ok" ? 200 : 503, result);
      }
      const identity = verify(req);
      if (!identity) return send(401);
      if (req.headers.origin && req.headers.origin !== origin) return send(403);
      if (get && path === "/play") {
        const live = await launches.change(identity);
        if (!live) return send(403);
        return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(gamePage(live, origin, cdn));
      }
      if (get && (path === "/gamewo-v26.swf" || /^\/(assets|images)\/[\w.\-/%]+$/.test(path))) {
        const asset = new URL(cdn + path);
        if (!asset.href.startsWith(cdn + "/") || /%(?!20)|\.\.|\.(php|zip)$/i.test(path)) return send(404);
        return res.writeHead(302, { location: asset.href }).end();
      }
      const live = launches.current(identity);
      if (!live) return send(403);
      if (get && path === "/api/profile") return send(200, await store.read(live));
      if (get && path === "/api/friends") return send(200, await store.friends(identity));
      if (req.method === "POST" && path === "/api/invites") {
        const recipient = (await body(req))?.recipient;
        if (live !== launches.current(identity) || recipient === identity.playerId ||
            !identity.friendIds.includes(recipient)) return send(403);
        return send(await store.invite(live, recipient) ? 204 : 409);
      }
      if (req.method === "POST" && path === "/save/reset") {
        if ((await body(req))?.confirmed !== true) return send(400);
        if (live !== launches.current(identity)) return send(403);
        return send(await launches.change(identity, true) ? 204 : 403);
      }
      return send(404);
    } catch (error) {
      console.error("Wild Ones request failed", error.name);
      send(503);
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const identity = verify(req);
    const live = identity && launches.current(identity);
    if (!live || req.url.split("?")[0] !== "/socket" || req.headers.origin !== origin) {
      return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
    accept(req, socket, head, stream => {
      if (launches.current(identity) !== live) return stream.destroy();
      bridge(stream, live, identity.friendIds, game);
    });
  });
  return server;
}
