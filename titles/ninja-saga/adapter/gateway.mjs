import { createServer, request } from "node:http";
import { verify, endpoints, evictionSignature, requireAccess, slug } from "./identity.mjs";
import { adminGrant } from "./grants.mjs";
import { active, launch, reset } from "./saves.mjs";
import manifest from "../title.manifest.json" with { type: "json" };

const targets = {
  php: "http://127.0.0.1:8080",
  pvp: "http://title-ninja-saga-pvp:3000",
  chat: "http://title-ninja-saga-chat:3002",
};

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function health(res, db, env, servers) {
  const probe = async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(1800), redirect: "error" });
    await response.body?.cancel();
    return response.ok;
  };
  const checks = {};
  const tests = {
    [db.engine ?? "mysql"]: async () =>
      (await db.query("SELECT COUNT(*) AS n FROM fa_launches, fa_grant_receipts WHERE 1 = 0")).length === 1,
    ...Object.fromEntries(Object.entries(servers).map(([key, url]) => [key, () => probe(url + (key === "php" ? "/up" : "/health"))])),
  };
  if (servers.php || env.FA_ASSET_CDN_BASE_URL) tests.assets = () => endpoints(env).cdn;
  await Promise.all(Object.entries(tests).map(async ([name, test]) => {
    const timeout = AbortSignal.timeout(2000);
    try {
      const failed = new Promise(resolve => timeout.addEventListener("abort", () => resolve(false)));
      checks[name] = await Promise.race([test(), failed]) ? "ok" : "error";
    } catch {
      checks[name] = "error";
    }
  }));
  const ok = Object.values(checks).every(state => state === "ok");
  const { repo, pinnedCommit } = manifest.upstream;
  json(res, ok ? 200 : 503, {
    status: ok ? "ok" : "degraded", titleSlug: slug, emulator: { repo, pinnedCommit },
    checks, timestamp: new Date().toISOString(),
  });
}

async function resetBody(req) {
  requireAccess(req.headers["content-type"]?.split(";")[0] === "application/json", 415);
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    requireAccess(raw.length <= 1024, 413);
  }
  try { return JSON.parse(raw); } catch { requireAccess(false, 400); }
}

function proxy(req, res, head, url, identity, sockets) {
  const headers = { ...identity.signed };
  // No client cookies, spoofed forwarding headers or HTTP method overrides.
  for (const name of ["content-type", "content-length", "accept"]) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  if (head) {
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
    for (const name of ["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol"]) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
  }
  // Node 26's global agent pools HTTP connections. Upgrades leave the pool.
  const upstream = request(url, { headers, method: req.method });
  upstream.on("error", () => {
    if (head || res.headersSent) res.destroy();
    else json(res, 502, { error: "Emulator unavailable" });
  });
  res.once("close", () => {
    if (head || !res.writableFinished) upstream.destroy();
  });
  upstream.on("response", response => {
    if (head) {
      response.destroy();
      return res.end("HTTP/1.1 403 Forbidden\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
    }
    // PHP's CLI server closes every response. Let Node frame the downstream
    // message independently so Caddy can reuse its gateway connection.
    const fields = { ...response.headers };
    for (const name of ["connection", "keep-alive", "proxy-connection", "transfer-encoding",
      "upgrade", "te", "trailer", "set-cookie", ...(fields.connection ?? "").split(",")]) {
      delete fields[name.trim().toLowerCase()];
    }
    res.writeHead(response.statusCode, { ...fields, "cache-control": "no-store" });
    response.on("error", () => res.destroy());
    response.pipe(res);
  });
  if (!head) return req.pipe(upstream);

  upstream.on("upgrade", (response, peer, initial) => {
    const close = () => { sockets.delete(res); res.destroy(); peer.destroy(); };
    for (const stream of [res, peer]) {
      stream.on("error", close);
      stream.on("close", close);
    }
    if (res.destroyed) return close();
    sockets.set(res, identity);
    const fields = response.rawHeaders.map((v, i) => v + (i % 2 ? "\r\n" : ": ")).join("");
    res.write("HTTP/1.1 101 Switching Protocols\r\n" + fields + "\r\n");
    if (initial.length) res.write(initial);
    if (head.length) peer.write(head);
    res.pipe(peer).pipe(res);
  });
  upstream.end();
}

export function gateway(db, env = process.env, servers = targets) {
  const sockets = new Map();
  async function evict(player, session) {
    const time = String(Math.floor(Date.now() / 1000));
    const headers = {
      "x-fa-timestamp": time, "x-fa-session-hash": session,
      "x-fa-signature": evictionSignature(session, time, env.FA_GATEWAY_HMAC_SECRET),
    };
    await Promise.all([servers.pvp, servers.chat].filter(Boolean).map(async origin => {
      const reply = await fetch(origin + "/_fa/internal/evict", {
        method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(1800),
      });
      if (reply.status !== 204) throw new Error("Realtime eviction unavailable");
    }));
    for (const [socket, owner] of sockets) {
      if (owner.player === player && owner.session === session) socket.destroy();
    }
  }
  async function handle(req, res, head) {
    const [path, search] = req.url.split("?");
    if (!head && path === "/health" && req.method === "GET") return health(res, db, env, servers);
    if (path.startsWith("/_fa/internal")) {
      requireAccess(!head && req.method === "POST" && req.url === manifest.adminGrants.endpoint, 404);
      return json(res, ...await adminGrant(db, req, env.FA_GATEWAY_HMAC_SECRET, evict));
    }
    const identity = verify(req.headers, env.FA_GATEWAY_HMAC_SECRET);
    const channel = /^\/(pvp|chat)(?:\/socket\.io)?\/?$/.exec(path)?.[1];
    if (head) requireAccess(channel && req.method === "GET" && req.headers.upgrade?.toLowerCase() === "websocket", 404);
    const launching = path === "/launch" && req.method === "GET";
    if (launching || (path === "/save/reset" && req.method === "POST")) {
      const result = launching
        ? await launch(db, identity, servers.php || env.FA_ASSET_CDN_BASE_URL ? endpoints(env) : {})
        : await reset(db, identity, await resetBody(req));
      for (const [socket, owner] of sockets) {
        if (owner.player === identity.player && (!launching || owner.session !== identity.session)) socket.destroy();
      }
      return json(res, 200, result);
    }
    const rpc = /^\/(?:amf|gateway\.php|(?:clan|crew)\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)$/i.test(path);
    requireAccess((rpc && req.method === "POST") || (channel && ["GET", "POST"].includes(req.method)), 404);
    await active(db, identity);
    requireAccess(servers[channel ?? "php"], 503);
    const url = new URL(channel ? "/socket.io/" : path, servers[channel ?? "php"]);
    if (channel) {
      const params = new URLSearchParams(search);
      for (const key of ["EIO", "transport", "sid", "t", "b64"]) {
        if (params.has(key)) url.searchParams.set(key, params.get(key));
      }
    } else if (/^\/(clan|crew)\//.test(path)) {
      const token = new URLSearchParams(search).get("token") ?? req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      if (token && token !== identity.signed["x-fa-session-id"]) identity.signed.authorization = "Bearer " + token;
    }
    proxy(req, res, head, url, identity, sockets);
  }
  const serve = (req, res, head) => {
    if (head) res.on("error", () => res.destroy());
    handle(req, res, head).catch(error => {
      const code = error.status ?? 503;
      if (head) res.end("HTTP/1.1 " + code + " Rejected\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
      else json(res, code, { error: code === 503 ? "Unavailable" : "Request rejected" });
    });
  };
  return createServer(serve).on("upgrade", serve);
}
