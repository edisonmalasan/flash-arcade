import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import * as game from "./game.mjs";
import { grant } from "./grants.mjs";
import { Saves } from "./storage.mjs";

const { slug, upstream: { repo, pinnedCommit }, service: { internalPort } } = manifest;
const { GameError } = game;

// Compute validators once. These unversioned URLs must revalidate after a deploy.
function file(name, type) {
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
const client = new Map([
  ["/", file("index.html", "text/html; charset=utf-8")],
  ["/client/style.css", file("style.css", "text/css; charset=utf-8")],
  ["/client/app.js", file("app.js", "text/javascript; charset=utf-8")],
  ["/client/scene.js", file("scene.js", "text/javascript; charset=utf-8")],
  ["/client/audio.js", file("audio.js", "text/javascript; charset=utf-8")],
]);

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new GameError(415, "UNSUPPORTED_MEDIA_TYPE", "Send JSON.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new GameError(413, "TOO_LARGE", "Request body is too large.");
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GameError(400, "INVALID_JSON", "Malformed JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new GameError(400, "INVALID_JSON", "Expected a JSON object.");
  }
  return body;
}

function send(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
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
  if (!secret?.trim()) throw new Error("Set FA_GATEWAY_HMAC_SECRET");
  const frameAncestors = frameAncestorsDirective(hubOrigin);
  const saves = new Saves(dbPath);

  const clubReply = (player, mutate) => saves.withClub(player, now(), (club, db) => {
    const extra = mutate?.(club, db);
    return { ...extra, club: game.view(club, now()) };
  });

  function readClub(player) {
    const saved = saves.read(player.playerId);
    if (!saved || saved.name !== player.playerName) return clubReply(player);
    // Ten-second HUD syncs project the same accrual on a detached snapshot.
    // A mutation always settles from the persisted tick inside its transaction.
    const time = now();
    game.settle(saved.club, time);
    return { club: game.view(saved.club, time) };
  }

  function friendList(player) {
    return player.friendIds.filter((id) => id !== player.playerId).map((id) => {
      const save = saves.read(id);
      if (!save) return { id, name: null, hasClub: false };
      const last = saves.open()
        .prepare("SELECT played_at FROM guest_sets WHERE visitor_id = ? AND host_id = ?")
        .get(player.playerId, id);
      return {
        id, name: save.name, hasClub: true,
        level: game.stats(save.club).level,
        guestSetReady: !last || now() - last.played_at >= game.GUEST_SET_COOLDOWN_MS,
      };
    });
  }

  function friendClub(player, id) {
    if (id === player.playerId || !player.friendIds.includes(id)) {
      throw new GameError(403, "NOT_A_FRIEND", "You can only visit your Friends' clubs.");
    }
    const save = saves.read(id);
    if (!save) throw new GameError(404, "CLUB_NOT_FOUND", "That Friend has not opened a club yet.");
    return save;
  }

  function guestSet(player, id) {
    friendClub(player, id);
    // The tip lands in the visiting DJ's save; the host's club is never written.
    return clubReply(player, (club, db) => {
      const last = db.prepare("SELECT played_at FROM guest_sets WHERE visitor_id = ? AND host_id = ?")
        .get(player.playerId, id);
      if (last && now() - last.played_at < game.GUEST_SET_COOLDOWN_MS) {
        throw new GameError(409, "GUEST_SET_COOLDOWN", "You already played this club today.");
      }
      db.prepare("INSERT OR REPLACE INTO guest_sets VALUES (?, ?, ?)").run(player.playerId, id, now());
      club.coins = Math.min(game.MAX_COINS, club.coins + game.GUEST_SET_TIP);
      return { tip: game.GUEST_SET_TIP };
    });
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy",
      `default-src 'self'; img-src 'self' data:; base-uri 'none'; ${frameAncestors}; form-action 'self'`);
    const path = req.url.split("?", 1)[0];
    const get = req.method === "GET";
    const post = req.method === "POST";

    if (get && path === "/health") {
      const ok = saves.healthy();
      return send(res, ok ? 200 : 503, {
        status: ok ? "ok" : "degraded", titleSlug: slug, emulator: { repo, pinnedCommit },
        checks: { sqlite: ok ? "ok" : "error" }, timestamp: new Date().toISOString(),
      });
    }
    if (post && path === manifest.adminGrants.endpoint) {
      return send(res, 200, grant(req.headers, await readJson(req), secret, saves));
    }

    const auth = verifyGatewayHeaders(req.headers, { expectedTitleSlug: slug, secret });
    if (!auth.ok) throw new GameError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
    const player = auth.identity;

    if (get) {
      const asset = client.get(path);
      if (asset) return asset(req, res);
      if (path === "/api/club") {
        return send(res, 200, {
          player: { id: player.playerId, name: player.playerName },
          catalog: game.CATALOG, genres: game.GENRES, ...readClub(player),
        });
      }
      if (path === "/api/friends") return send(res, 200, { friends: friendList(player) });
    }

    const visit = /^\/api\/friends\/([^/]+)\/visit$/.exec(path);
    if (visit && get) {
      const { name, club } = friendClub(player, visit[1]);
      const { level, crowd, appeal } = game.stats(club);
      return send(res, 200, {
        name, club: { genre: club.genre, layout: club.layout, totalGuests: club.totalGuests, level, crowd, appeal },
      });
    }

    if (post) {
      const body = await readJson(req);
      if (visit) return send(res, 200, guestSet(player, visit[1]));
      if (path === "/api/item/place") return send(res, 200, clubReply(player, (club) => game.place(club, body)));
      if (path === "/api/item/remove") return send(res, 200, clubReply(player, (club) => game.remove(club, body)));
      if (path === "/api/dj/select") return send(res, 200, clubReply(player, (club) => game.deck(club, body, now())));
      if (path === "/api/collect") {
        return send(res, 200, clubReply(player, (club) => ({ collected: game.collect(club, now()) })));
      }
      if (path === "/api/reset") {
        if (body.confirm !== "RESET") throw new GameError(400, "CONFIRM_REQUIRED", 'Send { "confirm": "RESET" }.');
        saves.reset(player.playerId);
        return send(res, 200, clubReply(player));
      }
    }
    throw new GameError(404, "NOT_FOUND", "Not found.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof GameError) {
        return send(res, error.status, { ok: false, code: error.code, message: error.message });
      }
      console.error(`[${slug}]`, error);
      send(res, 503, { ok: false, code: "STORAGE_ERROR", message: "The club could not be saved." });
    });
  });
  server.on("close", () => saves.close());
  return server;
}

// Container entry point. Host development uses ../local.mjs instead.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createAdapter({ secret: process.env.FA_GATEWAY_HMAC_SECRET, dbPath: "/data/neon-nights-club.sqlite" })
    .listen(internalPort, "0.0.0.0");
}
