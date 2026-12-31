import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { AdapterHealthResponseSchema, InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/index.js";
import { createAdapter } from "../adapter/server.mjs";
import manifest from "../title.manifest.json" with { type: "json" };

const secret = "test-gateway-secret";
const slug = "tetris-battle";
const alice = randomUUID();
const bob = randomUUID();
const mallory = randomUUID();
const admin = randomUUID();

async function boot(t, dir) {
  const fresh = !dir;
  dir ??= mkdtempSync(join(tmpdir(), "bb-"));
  const dbPath = join(dir, "db.sqlite");
  const server = createAdapter({ secret, dbPath });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const stop = () => new Promise(done => { server.closeAllConnections(); server.close(done); });
  if (fresh) t.servers = [];
  t.servers.push({ server, stop });
  // Close every database before removing the directory (Windows holds the files open).
  if (fresh) t.after(async () => {
    for (const each of t.servers) if (each.server.listening) await each.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { base: `http://127.0.0.1:${server.address().port}`, dir, dbPath, stop };
}

function signed(playerId, extra = {}) {
  return signGatewayHeaders({
    playerId, playerName: extra.name ?? "P-" + playerId.slice(0, 4), playerRole: "Player",
    titleSlug: extra.slug ?? slug, sessionId: "s1", friendIds: extra.friends ?? [], timestamp: extra.timestamp,
  }, extra.secret ?? secret);
}

async function call(app, path, { player = alice, body, headers, ...extra } = {}) {
  const response = await fetch(app.base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(headers ?? signed(player, extra)), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}

const arena = (over = {}) => ({
  matchId: randomUUID(), mode: "arena", rival: 1, score: 5000, lines: 20, kos: 3, kosTaken: 0, sent: 15,
  received: 4, durationMs: 120000, frames: [[1000, "0".repeat(200), 2]], ...over,
});

async function grant(app, over = {}, { sign = over, header = secret } = {}) {
  const body = {
    grantId: randomUUID(), titleSlug: slug, targetPlayerId: alice, adminPlayerId: admin,
    resourceKey: "coins", amount: 500, itemId: null, characterId: null, reason: "support credit", ...over,
  };
  const headers = signAdminGrantHeaders({ ...body, ...sign, grantId: body.grantId }, header);
  const response = await fetch(app.base + "/_fa/internal/admin-grant", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json(), body };
}

test("gateway HMAC is required everywhere except /health", async t => {
  const app = await boot(t);
  for (const path of ["/", "/app.js", "/api/profile"]) {
    assert.equal((await call(app, path, { headers: {} })).status, 401);
  }
  const tampered = { ...signed(alice), "X-FA-Player-Id": bob };
  assert.equal((await call(app, "/api/profile", { headers: tampered })).status, 401);
  assert.equal((await call(app, "/api/profile", { secret: "wrong" })).status, 401);
  assert.equal((await call(app, "/api/profile", { timestamp: Math.floor(Date.now() / 1000) - 301 })).status, 401);
  assert.equal((await call(app, "/api/profile", { slug: "wild-ones" })).status, 403);
  const page = await call(app, "/");
  assert.equal(page.status, 200);
  assert.match(page.data, /BLOCK BATTLE/);
  for (const path of ["/style.css", "/engine.js", "/app.js"]) assert.equal((await call(app, path)).status, 200);
  assert.equal((await call(app, "/../storage.mjs")).status, 404);
});

test("/health matches the adapter schema and reports the pin", async t => {
  const app = await boot(t);
  const { status, data } = await call(app, "/health", { headers: {} });
  assert.equal(status, 200);
  AdapterHealthResponseSchema.parse(data);
  assert.equal(data.emulator.pinnedCommit, "clean-room-v1");
  assert.deepEqual(data.checks, { sqlite: "ok" });
});

test("match results persist in WAL across restarts and count once", async t => {
  const first = await boot(t);
  const body = arena();
  const result = await call(first, "/api/match/finish", { body });
  assert.equal(result.status, 200);
  assert.equal(result.data.won, true);
  assert.equal(result.data.stars, 2);
  assert.equal(result.data.profile.kos, 3);
  const again = await call(first, "/api/match/finish", { body });
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.profile.coins, result.data.profile.coins);
  await first.stop();

  const second = await boot(t, first.dir);
  const { data } = await call(second, "/api/profile");
  assert.deepEqual(data.profile, result.data.profile);
  const db = new DatabaseSync(second.dbPath);
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  db.close();
});

test("impossible results, locked rivals and foreign origins are rejected", async t => {
  const app = await boot(t);
  for (const body of [arena({ rival: 5 }), arena({ kos: 9999 }), arena({ durationMs: 1000 }),
    arena({ frames: [[1, "x", 0]] }), { matchId: randomUUID(), mode: "sprint", lines: 40, score: 1, durationMs: 100 }]) {
    assert.equal((await call(app, "/api/match/finish", { body })).status, 400);
  }
  const headers = { ...signed(alice), Origin: "https://evil.example" };
  assert.equal((await call(app, "/api/match/finish", { headers, body: arena() })).status, 403);
});

test("identity comes from headers only; leaderboard and ghosts are friend-filtered", async t => {
  const app = await boot(t);
  await call(app, "/api/match/finish", { player: alice, body: arena({ playerId: bob, userid: bob }) });
  await call(app, "/api/match/finish", { player: bob, body: arena() });
  await call(app, "/api/match/finish", { player: mallory, body: arena() });

  const spoofed = await call(app, `/api/profile?playerId=${bob}`, { player: alice });
  assert.equal(spoofed.data.profile.playerId, alice);

  const { data } = await call(app, "/api/friends/leaderboard", { player: alice, friends: [bob] });
  assert.deepEqual(data.entries.map(e => e.playerId).sort(), [alice, bob].sort());
  const solo = await call(app, "/api/friends/leaderboard", { player: alice });
  assert.deepEqual(solo.data.entries.map(e => e.playerId), [alice]);

  assert.equal((await call(app, `/api/friends/ghost?playerId=${bob}`, { friends: [bob] })).status, 200);
  assert.equal((await call(app, `/api/friends/ghost?playerId=${mallory}`, { friends: [bob] })).status, 404);
});

test("sprint records, shop purchases and explicit reset", async t => {
  const app = await boot(t);
  const sprint = ms => ({ matchId: randomUUID(), mode: "sprint", lines: 40, score: 9000, durationMs: ms });
  await call(app, "/api/match/finish", { body: sprint(90000) });
  const slower = await call(app, "/api/match/finish", { body: sprint(99000) });
  assert.equal(slower.data.profile.bestSprintMs, 90000);

  const bought = await call(app, "/api/shop/buy", { body: { itemId: "ticket_pack" } });
  assert.equal(bought.status, 409);
  const mono = await call(app, "/api/shop/buy", { body: { itemId: "theme_neon" } });
  assert.equal(mono.status, 409);
  const refill = await call(app, "/api/shop/buy", { body: { itemId: "energy_refill" } });
  assert.equal(refill.data.profile.energy, 30);
  assert.equal(refill.data.profile.coins, 340);
  assert.equal((await call(app, "/api/shop/buy", { body: { itemId: "constructor" } })).status, 400);

  await call(app, "/api/match/finish", { player: bob, body: arena() });
  assert.equal((await call(app, "/api/reset", { body: {} })).status, 400);
  assert.equal((await call(app, "/api/reset", { body: { confirm: "RESET" } })).status, 200);
  const fresh = await call(app, "/api/profile");
  assert.equal(fresh.data.profile.bestSprintMs, null);
  assert.equal(fresh.data.profile.coins, 300);
  assert.equal((await call(app, "/api/profile", { player: bob })).data.profile.kos, 3);
});

test("admin grants are signed, idempotent, bounded and need a save", async t => {
  const app = await boot(t);
  const missing = await grant(app);
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, "GAME_SAVE_NOT_FOUND");
  await call(app, "/api/profile");

  const first = await grant(app);
  assert.equal(first.status, 200);
  InternalAdminGrantResponseSchema.parse(first.data);
  assert.equal(first.data.afterBalance, 800);
  const replay = await grant(app, first.body);
  assert.equal(replay.data.idempotentReplay, true);
  const conflict = await grant(app, { ...first.body, amount: 1 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, "GRANT_ID_CONFLICT");

  assert.equal((await grant(app, { resourceKey: "energy", amount: 5 })).data.afterBalance, 25);
  assert.equal((await grant(app, { resourceKey: "tickets", amount: 2 })).data.afterBalance, 3);
  assert.equal((await grant(app, {}, { header: "wrong" })).status, 401);
  assert.equal((await grant(app, { amount: 9 }, { sign: { amount: 1 } })).status, 401);
  for (const over of [{ resourceKey: "rank" }, { resourceKey: "bestSprintMs" }, { amount: 10_000_001 },
    { resourceKey: "energy", amount: 50 }, { itemId: "x" }, { rank: 20 }]) {
    assert.equal((await grant(app, over)).status, 400, JSON.stringify(over));
  }
  const { data } = await call(app, "/api/profile");
  assert.deepEqual([data.profile.coins, data.profile.energy, data.profile.tickets, data.profile.rank], [800, 25, 3, 1]);
});

test("Arena Rank resets cumulative stars to the rank floor and replays without undoing wins", async t => {
  const level = manifest.adminGrants.resources.find(r => r.key === "level");
  assert.deepEqual([level.label, level.kind, level.mode], ["Arena Rank", "stat", "set"]);
  const app = await boot(t);
  const finish = async rival => (await call(app, "/api/match/finish", { body: arena({ rival }) })).data.profile;
  const profile = async () => (await call(app, "/api/profile")).data.profile;
  const initial = await finish(1);
  assert.equal(initial.stars, 2);
  for (const amount of [0, 1.5, 21]) {
    assert.equal((await grant(app, { resourceKey: "level", amount })).status, 400);
  }
  assert.equal((await grant(app, { resourceKey: "stars", amount: 3 })).data.code, "UNKNOWN_RESOURCE");
  const first = await grant(app, { resourceKey: "level", amount: 20 });
  assert.deepEqual([first.data.beforeBalance, first.data.afterBalance, first.data.amountApplied], [1, 20, 20]);
  assert.deepEqual(await profile(), { ...initial, rank: 20, stars: 57 });
  const lower = await grant(app, { resourceKey: "level", amount: 4 });
  assert.deepEqual([lower.data.beforeBalance, lower.data.afterBalance], [20, 4]);
  assert.deepEqual(await profile(), { ...initial, rank: 4, stars: 9 });
  const win = await finish(4);
  assert.deepEqual([win.rank, win.stars], [4, 11]);
  assert.deepEqual((await grant(app, first.body)).data, { ...first.data, idempotentReplay: true });
  assert.equal((await grant(app, { ...first.body, amount: 1 })).data.code, "GRANT_ID_CONFLICT");
  assert.deepEqual(await profile(), win);
  const promoted = await finish(4);
  assert.deepEqual([promoted.rank, promoted.stars], [5, 13]);
});

test("client ships no trademarked copy and no binaries", () => {
  const client = new URL("../adapter/client/", import.meta.url);
  for (const name of readdirSync(client)) {
    assert.doesNotMatch(readFileSync(new URL(name, client), "utf8"), /tetri(s|min)/i, name);
  }
});

test("frame-ancestors CSP defaults to 'none' and strictly validates FA_HUB_ORIGIN", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bb-csp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const cspFor = async (hubOrigin) => {
    const prev = process.env.FA_HUB_ORIGIN;
    if (hubOrigin === undefined) delete process.env.FA_HUB_ORIGIN;
    else process.env.FA_HUB_ORIGIN = hubOrigin;
    const srv = createAdapter({ secret, dbPath: join(dir, "csp.sqlite") });
    try {
      await new Promise(done => srv.listen(0, "127.0.0.1", done));
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/health`);
      return res.headers.get("content-security-policy");
    } finally {
      if (prev === undefined) delete process.env.FA_HUB_ORIGIN;
      else process.env.FA_HUB_ORIGIN = prev;
      srv.closeAllConnections();
      await new Promise(done => srv.close(done));
    }
  };

  assert.match(await cspFor(undefined), /frame-ancestors 'none'/);
  assert.match(await cspFor("https://arcade.example"), /frame-ancestors https:\/\/arcade\.example(?:;|$)/);
  assert.match(await cspFor("http://localhost:8080"), /frame-ancestors http:\/\/localhost:8080(?:;|$)/);
  assert.match(await cspFor("http://127.0.0.1:8080"), /frame-ancestors http:\/\/127\.0\.0\.1:8080(?:;|$)/);

  for (const bad of [
    "",
    "*",
    "https://*.arcade.example",
    "http://arcade.example",
    "https://arcade.example/",
    "https://arcade.example/play",
    "https://arcade.example; script-src *",
    " https://arcade.example",
    "https://user:pass@arcade.example",
    "javascript:alert(1)",
  ]) {
    assert.match(await cspFor(bad), /frame-ancestors 'none'/, JSON.stringify(bad));
  }
});

test("only authenticated static files support conditional GET", async (t) => {
  const { base } = await boot(t);
  const headers = signed(alice);
  for (const path of ["/style.css", "/engine.js", "/app.js", "/favicon.ico"]) {
    const asset = await fetch(base + path, { headers });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("cache-control"), "private, no-cache");
    const tag = asset.headers.get("etag");
    assert.ok(tag);
    assert.ok((await asset.text()).length);
    const cached = await fetch(base + path, { headers: { ...headers, "If-None-Match": '"old", W/' + tag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get("etag"), tag);
    assert.equal(await cached.text(), "");
    const denied = await fetch(base + path, { headers: { "If-None-Match": tag } });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get("cache-control"), /no-store/);
  }
  for (const path of ["/", "/health", "/api/profile", "/_fa/internal/admin-grant"]) {
    const response = await fetch(base + path, { headers: { ...headers, "If-None-Match": "*" } });
    assert.notEqual(response.status, 304);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("etag"), null);
  }
});
