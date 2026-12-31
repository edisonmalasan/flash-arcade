import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { Forbidden } from "./social.mjs";
import { restaurantQueue } from "./store.mjs";
import { grantResponse } from "./grants.mjs";
import { lookup } from "./assets.mjs";
import { acceptsGzip, assetResponder } from "./cache.mjs";
import manifest from "../title.manifest.json" with { type: "json" };

const page = readFileSync(new URL("./game.html", import.meta.url));
const compressedPage = gzipSync(page);
const { repo, pinnedCommit } = manifest.upstream;

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

async function probe(check) {
  let timer;
  try {
    await Promise.race([check(), new Promise((_, reject) => {
      timer = setTimeout(reject, 3000);
    })]);
    return "ok";
  } catch {
    return "error";
  } finally {
    clearTimeout(timer);
  }
}

async function readRpc(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new RangeError("RPC too large");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

export function createAdapter({ secret, store, files, checkAssets }) {
  if (!secret?.trim()) throw new Error("FA_GATEWAY_HMAC_SECRET is required");
  const queue = restaurantQueue();
  const serveAsset = assetResponder();
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const [path] = req.url.split("?", 1);
    const { method, headers } = req;
    try {
      if (method === "GET" && path === "/health") {
        const [storage, assets] = await Promise.all([probe(store.check), probe(checkAssets)]);
        const ok = storage === "ok" && assets === "ok";
        return json(res, ok ? 200 : 503, {
          status: ok ? "ok" : "degraded", titleSlug: manifest.slug,
          emulator: { repo, pinnedCommit }, checks: { storage, assets },
          timestamp: new Date().toISOString(),
        });
      }

      if (path.startsWith("/_fa/internal")) {
        if (method !== "POST" || path !== manifest.adminGrants.endpoint) {
          return json(res, 404, { ok: false, code: "NOT_FOUND", message: "Not found" });
        }
        return json(res, ...await grantResponse(req, secret, queue, store));
      }
      const auth = verifyGatewayHeaders(headers, { expectedTitleSlug: manifest.slug, secret });
      if (!auth.ok) return json(res, 401, { error: auth.code });
      const actor = auth.identity;
      const tab = headers["x-rc-tab"];
      if (path === "/__api/game/claim") {
        if (method === "POST" && headers["x-rc-claim"] === "1") {
          const active = await queue([actor.playerId], () => store.claim(actor));
          return json(res, 200, { ok: true, tab: active });
        }
        if (method === "GET") {
          await store.current(actor, tab);
          return json(res, 200, { ok: true, active: true });
        }
        throw new Forbidden();
      }
      if (method === "POST" && path === "/__api/game/reset") {
        if (headers["x-rc-confirm"] !== "RESET") throw new Forbidden();
        await queue([actor.playerId], () => store.reset(actor, tab));
        return json(res, 200, { ok: true });
      }
      const rpc = /^\/g\/(?:rpc|billing|fbfeed)\/([a-f0-9]{32})(?:\/|$)/.exec(path);
      if (method === "POST" && rpc) {
        const body = await readRpc(req);
        const result = await queue([actor.playerId, ...actor.friendIds],
          () => store.rpc(actor, rpc[1], body));
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        return res.end(result);
      }
      if (/^\/g\/(?:rpc|billing|fbfeed)\//.test(path)) throw new Forbidden();
      if (method === "GET" && path === "/game.html") {
        const gzip = acceptsGzip(headers["accept-encoding"]);
        res.setHeader("Vary", "Accept-Encoding");
        if (gzip) res.setHeader("Content-Encoding", "gzip");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(gzip ? compressedPage : page);
      }
      if (method === "GET" && path === "/crossdomain.xml") {
        res.writeHead(200, { "Content-Type": "application/xml" });
        return res.end('<cross-domain-policy><site-control permitted-cross-domain-policies="none"/></cross-domain-policy>');
      }
      const image = /^\/__api\/profile-image\/(\d{1,10})\/(\d{1,5})\.png$/.exec(path);
      if (method === "GET" && image) {
        const png = await store.image(actor, image[1], Number(image[2]));
        if (!png) return json(res, 404, { error: "Not found" });
        res.writeHead(200, { "Content-Type": "image/png" });
        return res.end(png);
      }
      // Never let basename aliases under reserved routes reach the static cache.
      const file = method === "GET" && !/^\/(?:_fa|__api|health)(?:\/|$)/.test(path) && lookup(files, path);
      if (file) return await serveAsset(file, headers, res);
      json(res, 404, { error: "Not found" });
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error instanceof Forbidden) return json(res, 403, { error: "Forbidden" });
      if (error instanceof RangeError) return json(res, 400, { error: "Invalid request" });
      console.error("Restaurant City request failed", error?.code ?? error?.name);
      json(res, 500, { error: "Request failed" });
    }
  });
}
