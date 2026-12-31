import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import * as game from "./game.mjs";
import { applyGrant } from "./grants.mjs";
import { openStore } from "./store.mjs";

const { slug, upstream: { repo, pinnedCommit } } = manifest;
const { GameError } = game;
export const TIP_COINS = 25;

// Compute validators once. These unversioned URLs must revalidate after a deploy.
function client(name, type) {
  const body = readFileSync(new URL(`./client/${name}`, import.meta.url));
  const tag = '"' + createHash("sha256").update(body).digest("base64url") + '"';
  return (req, res) => {
    if (name !== "index.html") {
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
const script = "text/javascript; charset=utf-8";
const files = {
  "/": client("index.html", "text/html; charset=utf-8"),
  "/style.css": client("style.css", "text/css; charset=utf-8"),
  "/app.mjs": client("app.mjs", script),
  "/art.mjs": client("art.mjs", script),
  "/audio.mjs": client("audio.mjs", script),
  "/rules.mjs": client("rules.mjs", script),
};
const actions = {
  "/api/job/start": game.startJob,
  "/api/job/collect": game.collectJob,
  "/api/car/buy": game.buyCar,
  "/api/car/customize": game.customizeCar,
  "/api/car/upgrade": game.upgradeCar,
};

async function readJson(req, limit = 8192) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new GameError(415, "UNSUPPORTED_MEDIA_TYPE", "Send application/json.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new GameError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GameError(400, "INVALID_REQUEST", "Malformed JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new GameError(400, "INVALID_REQUEST", "Expected a JSON object.");
  return body;
}

function send(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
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

export function createAdapter({ secret, dbPath, now = Date.now, hubOrigin = process.env.FA_HUB_ORIGIN }) {
  if (!secret?.trim()) throw new Error("Set FA_GATEWAY_HMAC_SECRET.");
  const frameAncestors = frameAncestorsDirective(hubOrigin);
  const store = openStore(dbPath);
  const today = () => new Date(now()).toISOString().slice(0, 10);

  /** Load (or create) the verified Player's save, run fn, and persist, atomically. */
  function withSave(player, fn = () => ({})) {
    return store.transaction(() => {
      const save = store.load(player.playerId) ?? game.newSave(player.playerName);
      save.name = player.playerName;
      const result = fn(save);
      store.save(player.playerId, save);
      return { save, result, serverNow: now() };
    });
  }

  // X-FA-Friend-Ids is the only source of the social graph (ADR 0002).
  const friendsOf = (player) => [...new Set(player.friendIds)].filter((id) => id !== player.playerId);
  function friendSave(player, id) {
    const save = friendsOf(player).includes(id) ? store.load(id) : null;
    if (!save) throw new GameError(404, "FRIEND_GARAGE_NOT_FOUND", "No Friend garage with that id.");
    return save;
  }
  const tipped = (sender, recipient) =>
    Boolean(store.db.prepare("SELECT 1 FROM tips WHERE sender = ? AND recipient = ? AND day = ?").get(sender, recipient, today()));

  function sendTip(player, id) {
    return withSave(player, () => {
      const friend = friendSave(player, id);
      if (tipped(player.playerId, id)) throw new GameError(409, "ALREADY_TIPPED", "You already tipped this garage today.");
      store.db.prepare("INSERT INTO tips (sender, recipient, day) VALUES (?, ?, ?)").run(player.playerId, id, today());
      friend.coins = Math.min(game.COIN_CAP, friend.coins + TIP_COINS);
      store.save(id, friend);
      return { tipped: true, coins: TIP_COINS };
    });
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", `default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; ${frameAncestors}; form-action 'self'`);
    const path = req.url.split("?", 1)[0];
    const { method } = req;

    if (method === "GET" && path === "/health") {
      const ok = store.writable();
      return send(res, ok ? 200 : 503, {
        status: ok ? "ok" : "degraded", titleSlug: slug, emulator: { repo, pinnedCommit },
        checks: { sqlite: ok ? "ok" : "error" }, timestamp: new Date(now()).toISOString(),
      });
    }
    if (method === "POST" && path === manifest.adminGrants.endpoint) {
      return send(res, 200, applyGrant(store, req.headers, await readJson(req), secret));
    }

    const auth = verifyGatewayHeaders(req.headers, { expectedTitleSlug: slug, secret });
    if (!auth.ok) throw new GameError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
    const player = auth.identity;

    if (method === "GET" && Object.hasOwn(files, path)) {
      return files[path](req, res);
    }
    if (method === "GET" && path === "/api/state") {
      // A returning player with an unchanged name needs only a WAL snapshot.
      // Re-read inside the write transaction on creation or rename.
      const current = store.load(player.playerId);
      const { save, serverNow } = current?.name === player.playerName
        ? { save: current, serverNow: now() }
        : withSave(player);
      return send(res, 200, { ok: true, playerId: player.playerId, save, serverNow });
    }
    if (method === "GET" && path === "/api/friends") {
      const friends = friendsOf(player).map((id) => {
        const save = store.load(id);
        return save
          ? { id, hasGarage: true, name: save.name, level: save.level, cars: save.cars.length, tippedToday: tipped(player.playerId, id) }
          : { id, hasGarage: false };
      });
      return send(res, 200, { ok: true, friends });
    }
    const visit = /^\/api\/friends\/([^/]{1,80})\/visit$/.exec(path);
    if (visit && method === "GET") {
      const id = visit[1];
      return send(res, 200, { ok: true, garage: game.showcase(id, friendSave(player, id)), tippedToday: tipped(player.playerId, id) });
    }

    if (method !== "POST") throw new GameError(404, "NOT_FOUND", "Not found.");
    // Sibling Title subdomains are "same-site"; only this origin may act for the Player.
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin" && site !== "none") throw new GameError(403, "CROSS_ORIGIN", "Cross-origin request refused.");
    const body = await readJson(req);
    const reply = ({ save, result, serverNow }) => send(res, 200, { ok: true, playerId: player.playerId, save, result, serverNow });

    if (visit) return reply(sendTip(player, visit[1]));
    if (Object.hasOwn(actions, path)) return reply(withSave(player, (save) => actions[path](save, body, now())));
    if (path === "/api/race/finish") {
      return reply(withSave(player, (save) => {
        const rival = typeof body.opponent === "string" && Object.hasOwn(game.rules.OPPONENTS, body.opponent);
        const ghost = rival ? null : friendSave(player, body.opponent);
        return game.finishRace(save, body, now(), ghost);
      }));
    }
    if (path === "/api/reset") {
      if (body.confirm !== "RESET" || Object.keys(body).length !== 1) {
        throw new GameError(400, "CONFIRMATION_REQUIRED", 'Send exactly {"confirm":"RESET"}.');
      }
      // Tips and Admin Grant receipts are kept, so a reset cannot replay either one.
      const save = game.newSave(player.playerName);
      store.transaction(() => store.save(player.playerId, save));
      return reply({ save, result: { reset: true }, serverNow: now() });
    }
    throw new GameError(404, "NOT_FOUND", "Not found.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof GameError) return send(res, error.status, { ok: false, code: error.code, message: error.message });
      console.error("[car-town]", error.code ?? error.name, error.message);
      return send(res, 500, { ok: false, code: "STORAGE_ERROR", message: "Something went wrong in the yard." });
    });
  });
  server.on("close", () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createAdapter({
    secret: process.env.FA_GATEWAY_HMAC_SECRET,
    dbPath: join(process.env.FA_CAR_TOWN_DATA_DIR || "/data", "car-town.sqlite"),
  });
  server.listen(manifest.service.internalPort, "0.0.0.0", () => console.log("Torque Yard listening on :" + manifest.service.internalPort));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
