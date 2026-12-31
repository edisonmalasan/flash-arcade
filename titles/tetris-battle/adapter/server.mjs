import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { grant } from "./grants.mjs";
import { GameError, SHOP, Store } from "./storage.mjs";

const { slug, upstream: { repo, pinnedCommit } } = manifest;
// Compute validators once. These unversioned URLs must revalidate after a deploy.
function file(name, type) {
  const body = readFileSync(new URL(`./client/${name}`, import.meta.url));
  return serve(body, type, name !== "index.html");
}

function serve(body, type, cache = true) {
  const tag = '"' + createHash("sha256").update(body).digest("base64url") + '"';
  return (req, res) => {
    if (cache) {
      res.setHeader("Cache-Control", "private, no-cache");
      res.setHeader("ETag", tag);
      const tags = req.headers["if-none-match"]?.split(",").map(value => value.trim());
      if (tags?.some(value => value === "*" || value === tag || value === "W/" + tag)) {
        return res.writeHead(304).end();
      }
    }
    res.writeHead(200, { "Content-Type": type }).end(body);
  };
}
const STATIC = new Map([
  ["/", file("index.html", "text/html; charset=utf-8")],
  ["/style.css", file("style.css", "text/css; charset=utf-8")],
  ["/engine.js", file("engine.js", "text/javascript; charset=utf-8")],
  ["/app.js", file("app.js", "text/javascript; charset=utf-8")],
  ["/favicon.ico", serve(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 2"><path fill="#d6ff3f" d="M0 0h3v1H2v1H1V1H0z"/></svg>`, "image/svg+xml")],
]);

async function readJson(req, limit) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new GameError(415, "JSON_REQUIRED");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new GameError(413, "BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new GameError(400, "INVALID_JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new GameError(400, "INVALID_JSON");
  return body;
}

function int(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new GameError(400, "INVALID_MATCH");
  return value;
}

function parseMatch(body) {
  const { matchId, mode } = body;
  if (typeof matchId !== "string" || !/^[\w-]{8,64}$/.test(matchId)) throw new GameError(400, "INVALID_MATCH");
  const match = { matchId, mode, score: int(body.score, 0, 10_000_000), lines: int(body.lines, 0, 1000) };
  if (mode === "sprint") {
    match.durationMs = int(body.durationMs, match.lines >= 40 ? 8000 : 0, 3_600_000);
    return match;
  }
  if (mode !== "arena") throw new GameError(400, "INVALID_MATCH");
  match.ghost = body.ghost === true;
  match.rival = match.ghost ? 0 : int(body.rival, 1, 20);
  match.kos = int(body.kos, 0, 40);
  match.kosTaken = int(body.kosTaken, 0, 40);
  match.sent = int(body.sent, 0, 600);
  match.received = int(body.received, 0, 600);
  match.durationMs = int(body.durationMs, 100_000, 130_000);
  const frames = body.frames ?? [];
  let last = 0;
  const valid = Array.isArray(frames) && frames.length <= 800 && frames.every(frame => {
    if (!Array.isArray(frame) || frame.length !== 3) return false;
    const [time, board, attack] = frame;
    if (!Number.isInteger(time) || time < last || time > 130_000) return false;
    last = time;
    return typeof board === "string" && /^[0-8]{200}$/.test(board) && Number.isInteger(attack) && attack >= 0 && attack <= 30;
  });
  if (!valid) throw new GameError(400, "INVALID_REPLAY");
  match.frames = frames;
  return match;
}

function frameAncestorsDirective(hubOrigin) {
  if (typeof hubOrigin !== "string" || !hubOrigin || /[\s;*]/.test(hubOrigin)) return "frame-ancestors 'none'";
  let url;
  try {
    url = new URL(hubOrigin);
  } catch {
    return "frame-ancestors 'none'";
  }
  const allowedProtocol = url.protocol === "https:" || (url.protocol === "http:" && /^(?:localhost|127\.0\.0\.1)$/.test(url.hostname));
  return allowedProtocol && url.origin === hubOrigin ? `frame-ancestors ${url.origin}` : "frame-ancestors 'none'";
}

export function createAdapter({ secret, dbPath, hubOrigin = process.env.FA_HUB_ORIGIN }) {
  if (!secret?.trim()) throw new Error("Set FA_GATEWAY_HMAC_SECRET");
  const frameAncestors = frameAncestorsDirective(hubOrigin);
  const store = new Store(dbPath);

  async function handle(req, res) {
    const json = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    };
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", `default-src 'self'; base-uri 'none'; ${frameAncestors}; form-action 'self'`);
    const [path, query = ""] = req.url.split("?", 2);
    const get = req.method === "GET";
    const post = req.method === "POST";

    if (get && path === "/health") {
      const ok = store.writable();
      return json({
        status: ok ? "ok" : "degraded", titleSlug: slug, emulator: { repo, pinnedCommit },
        checks: { sqlite: ok ? "ok" : "error" }, timestamp: new Date().toISOString(),
      }, ok ? 200 : 503);
    }
    if (path === manifest.adminGrants.endpoint) {
      if (!post) throw new GameError(404, "NOT_FOUND");
      if (!req.headers["x-fa-admin-grant-id"] || !req.headers["x-fa-signature"]) {
        throw new GameError(401, "MISSING_HEADERS", "Signed Admin Grant required.");
      }
      return json(grant(req.headers, await readJson(req, 8192), secret, store));
    }

    const auth = verifyGatewayHeaders(req.headers, { expectedTitleSlug: slug, secret });
    if (!auth.ok) throw new GameError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
    // Identity comes from the signed headers only; ids in queries, bodies and cookies are ignored.
    const player = auth.identity;

    if (get && STATIC.has(path)) {
      return STATIC.get(path)(req, res);
    }
    if (get && path === "/api/profile") return json({ profile: store.profile(player), shop: SHOP });
    if (get && path === "/api/friends/leaderboard") return json({ entries: store.leaderboard(player) });
    if (get && path === "/api/friends/ghost") {
      return json(store.ghost(player, new URLSearchParams(query).get("playerId") ?? ""));
    }
    if (post && path.startsWith("/api/")) {
      // Sibling Title subdomains are same-site, so also require a same-origin write.
      const origin = req.headers.origin;
      if (origin && URL.parse(origin)?.host !== req.headers.host) throw new GameError(403, "BAD_ORIGIN");
      const body = await readJson(req, 256 * 1024);
      if (path === "/api/match/finish") return json(store.finish(player, parseMatch(body)));
      if (path === "/api/shop/buy") return json({ profile: store.buy(player, String(body.itemId)) });
      if (path === "/api/reset") {
        if (body.confirm !== "RESET") throw new GameError(400, "CONFIRM_REQUIRED");
        store.reset(player.playerId);
        return json({ ok: true });
      }
    }
    throw new GameError(404, "NOT_FOUND");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      const known = error instanceof GameError;
      if (!known) console.error("[tetris-battle]", error.code ?? error.name, error.message);
      res.writeHead(known ? error.status : 500, { "Content-Type": "application/json" }).end(JSON.stringify({
        ok: false, code: known ? error.code : "INTERNAL_ERROR", message: known ? error.message : "Request failed.",
      }));
    });
  });
  server.on("close", () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = process.env.FA_TETRIS_BATTLE_DATA_DIR || "/data";
  mkdirSync(data, { recursive: true });
  const server = createAdapter({ secret: process.env.FA_GATEWAY_HMAC_SECRET, dbPath: join(data, "tetris-battle.sqlite") });
  server.listen(manifest.service.internalPort, "0.0.0.0");
  process.on("SIGTERM", () => server.close());
}
