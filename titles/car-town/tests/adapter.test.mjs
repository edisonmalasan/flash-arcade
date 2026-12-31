import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AdapterHealthResponseSchema } from "../../../packages/shared/dist/health.js";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import * as rules from "../adapter/client/rules.mjs";
import { createAdapter } from "../adapter/server.mjs";
import manifest from "../title.manifest.json" with { type: "json" };

const secret = "test-secret";
const [alice, bob, carol, admin] = [1, 2, 3, 9].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
let dir, server, origin, clock;

async function open() {
  server = createAdapter({ secret, dbPath: join(dir, "car-town.sqlite"), now: () => clock });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
}
async function close() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "torque-"));
  clock = Date.parse("2026-12-30T12:00:00Z");
  await open();
});
afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function auth(playerId, { friends = [], ...over } = {}) {
  return signGatewayHeaders({ playerId, playerName: "Driver " + playerId.at(-1), playerRole: "Player",
    titleSlug: "car-town", sessionId: "s1", friendIds: friends, ...over }, over.secret ?? secret);
}

async function call(playerId, path, body, options = {}) {
  const res = await fetch(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...auth(playerId, options), ...(body === undefined ? {} : { "content-type": "application/json" }), ...options.headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}
const state = async (id) => (await call(id, "/api/state")).body.save;

function grantRequest(target, over = {}) {
  return { grantId: randomUUID(), titleSlug: "car-town", targetPlayerId: target, adminPlayerId: admin,
    resourceKey: "coins", amount: 500, itemId: null, characterId: null, reason: "Support credit", ...over };
}
async function grant(body, { sign = body, key = secret, headers } = {}) {
  const res = await fetch(origin + "/_fa/internal/admin-grant", {
    method: "POST",
    headers: { "content-type": "application/json", ...(headers ?? signAdminGrantHeaders(sign, key)) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test("gateway identity is required and verified", async () => {
  for (const path of ["/", "/api/state", "/api/friends"]) {
    assert.equal((await fetch(origin + path)).status, 401);
  }
  assert.equal((await call(alice, "/api/state", undefined, { secret: "wrong" })).status, 401);
  assert.equal((await call(alice, "/api/state", undefined, { timestamp: 1000 })).status, 401);
  assert.equal((await call(alice, "/api/state", undefined, { titleSlug: "farmville" })).status, 403);
  assert.equal((await call(alice, "/api/state", undefined, { headers: { "X-FA-Player-Id": bob } })).status, 401);
  assert.equal((await call(alice, "/api/state", undefined, { headers: { "X-FA-Friend-Ids": bob } })).status, 401);
});

test("serves the client with no external origins", async () => {
  for (const path of ["/", "/style.css", "/app.mjs", "/art.mjs", "/audio.mjs", "/rules.mjs"]) {
    const { status, body } = await call(alice, path);
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /https?:\/\//, path);
  }
  assert.equal((await call(alice, "/demo.mjs")).status, 404);
});

test("health checks SQLite without authentication", async () => {
  const res = await fetch(origin + "/health");
  assert.equal(res.status, 200);
  const body = AdapterHealthResponseSchema.parse(await res.json());
  assert.deepEqual(body.checks, { sqlite: "ok" });
  assert.equal(body.emulator.pinnedCommit, "clean-room-v1");
});

test("jobs run on the server clock and saves survive a reopen", async () => {
  assert.equal((await call(alice, "/api/job/start", { bay: 0, job: "oil", USERID: bob })).status, 200);
  assert.equal((await call(alice, "/api/job/start", { bay: 0, job: "oil" })).body.code, "BAY_BUSY");
  assert.equal((await call(alice, "/api/job/start", { bay: 3, job: "oil" })).status, 400);
  assert.equal((await call(alice, "/api/job/start", { bay: 1, job: "constructor" })).status, 400);
  assert.equal((await call(alice, "/api/job/collect", { bay: 0 })).body.code, "JOB_NOT_READY");
  await close();
  clock += 20_000;
  await open();
  const done = await call(alice, "/api/job/collect", { bay: 0 });
  assert.equal(done.body.save.coins, 645);
  assert.equal(done.body.save.xp, 10);
  assert.equal((await call(alice, "/api/job/collect", { bay: 0 })).status, 409);
  await call(alice, "/api/job/start", { bay: 0, job: "restore" });
  const rushed = await call(alice, "/api/job/collect", { bay: 0, rush: true });
  assert.equal(rushed.body.save.tokens, 4 + 2, "one token spent, two for reaching level 2");
  assert.equal((await state(bob)).coins, 600, "another Player's save is untouched");
});

test("car purchases, paint and upgrades are priced and gated by the server", async () => {
  await state(alice);
  assert.equal((await call(alice, "/api/car/buy", { model: "apex" })).body.code, "LEVEL_LOCKED");
  assert.equal((await call(alice, "/api/car/buy", { model: "veloce" })).body.code, "ALREADY_OWNED");
  assert.equal((await call(alice, "/api/car/upgrade", { model: "apex", part: "engine" })).status, 404);
  assert.equal((await call(alice, "/api/car/customize", { model: "veloce", paint: "red" })).status, 400);
  const painted = await call(alice, "/api/car/customize", { model: "veloce", paint: rules.PAINTS[1], decal: "bolt" });
  assert.equal(painted.body.save.coins, 600 - 150);
  const cost = rules.upgradeCost("veloce", "engine", 0);
  const upgraded = await call(alice, "/api/car/upgrade", { model: "veloce", part: "engine" });
  assert.equal(upgraded.body.save.cars[0].engine, 1);
  assert.equal(upgraded.body.save.coins, 450 - cost);
  await grant(grantRequest(alice, { amount: 5000 }));
  await call(alice, "/api/job/start", { bay: 0, job: "restore" });
  await call(alice, "/api/job/collect", { bay: 0, rush: true });
  const bought = await call(alice, "/api/car/buy", { model: "wedge" });
  assert.equal(bought.body.save.activeCar, "wedge");
  assert.equal(bought.body.save.cars.length, 2);
});

test("race results come from replaying the shift record, with a cooldown", async () => {
  await state(alice);
  const stats = rules.carStats({ model: "veloce", engine: 0, turbo: 0, tires: 0 });
  const shifts = rules.driverShifts(stats, 0.9, 0);
  const run = { opponent: "rookie", reaction: 250, shifts };
  const result = await call(alice, "/api/race/finish", run);
  assert.equal(result.body.result.won, true);
  assert.equal(result.body.result.playerTime, rules.elapsed(rules.replayRun(stats, shifts), 250));
  assert.equal(result.body.save.coins, 600 + rules.OPPONENTS.rookie.win.coins);
  assert.equal((await call(alice, "/api/race/finish", run)).status, 429);
  clock += 7000;
  const lazy = await call(alice, "/api/race/finish", { opponent: "pro", reaction: 900, shifts: [] });
  assert.equal(lazy.body.result.won, false);
  clock += 7000;
  for (const bad of [{ reaction: -1 }, { shifts: [5, 5] }, { shifts: [1, 2, 3, 4, 5] }, { opponent: "__proto__" }]) {
    assert.ok((await call(alice, "/api/race/finish", { ...run, ...bad })).status >= 400, JSON.stringify(bad));
  }
});

test("only signed Friends appear; visits are read-only; one tip a day", async () => {
  for (const id of [bob, carol]) await state(id);
  const stranger = randomUUID();
  const mine = { friends: [bob, stranger] };
  const list = await call(alice, "/api/friends", undefined, mine);
  assert.deepEqual(list.body.friends.map((f) => f.id).sort(), [bob, stranger].sort());
  assert.equal(list.body.friends.find((f) => f.id === stranger).hasGarage, false);
  assert.equal((await call(alice, `/api/friends/${carol}/visit`, undefined, mine)).status, 404);
  assert.equal((await call(alice, `/api/friends/${carol}/visit`, {}, mine)).status, 404);
  assert.equal((await call(alice, "/api/race/finish", { opponent: carol, reaction: 300, shifts: [] }, mine)).status, 404);

  const visit = await call(alice, `/api/friends/${bob}/visit`, undefined, mine);
  assert.equal(visit.body.garage.name, "Driver 2");
  assert.equal("coins" in visit.body.garage, false);

  const tip = () => call(alice, `/api/friends/${bob}/visit`, {}, mine);
  assert.equal((await tip()).status, 200);
  assert.equal((await tip()).body.code, "ALREADY_TIPPED");
  await call(alice, "/api/reset", { confirm: "RESET" });
  assert.equal((await tip()).status, 409, "reset does not restore the daily tip");
  assert.equal((await state(bob)).coins, 625);
  clock += 86_400_000;
  assert.equal((await tip()).status, 200);

  const ghost = await call(alice, "/api/race/finish", { opponent: bob, reaction: 300, shifts: [] }, mine);
  assert.equal(ghost.status, 200);
});

test("reset needs the exact confirmation and only touches the caller", async () => {
  await state(alice);
  await grant(grantRequest(alice));
  await state(bob);
  await grant(grantRequest(bob));
  for (const body of [{}, { confirm: "yes" }, { confirm: "RESET", playerId: bob }]) {
    assert.equal((await call(alice, "/api/reset", body)).status, 400);
  }
  const cross = await call(alice, "/api/reset", { confirm: "RESET" }, { headers: { "sec-fetch-site": "same-site" } });
  assert.equal(cross.status, 403);
  assert.equal((await call(alice, "/api/reset", { confirm: "RESET" })).body.save.coins, 600);
  assert.equal((await state(bob)).coins, 1100);
});

test("Admin Grants credit once, detect conflicts and survive a restart", async () => {
  await state(alice);
  const request = grantRequest(alice);
  const first = await grant(request);
  assert.equal(first.status, 200);
  assert.deepEqual([first.body.beforeBalance, first.body.afterBalance], [600, 1100]);
  await close();
  await open();
  assert.equal((await grant(request)).body.idempotentReplay, true);
  const conflict = await grant({ ...request, amount: 501 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "GRANT_ID_CONFLICT");
  assert.equal((await grant(grantRequest(alice, { resourceKey: "tokens", amount: 3 }))).body.afterBalance, 8);
  const save = await state(alice);
  assert.deepEqual([save.coins, save.tokens, save.xp, save.level], [1100, 8, 0, 1]);
});

test("Garage Level sets the XP floor without awarding Tokens or replaying over later progress", async () => {
  const level = manifest.adminGrants.resources.find((r) => r.key === "level");
  assert.deepEqual([level.label, level.kind, level.mode], ["Garage Level", "stat", "set"]);
  assert.ok(!manifest.adminGrants.excludedFields.includes("level"));
  const initial = await state(alice);
  const request = grantRequest(alice, { resourceKey: "level", amount: 99 });
  const { body } = await grant(request);
  assert.deepEqual([body.beforeBalance, body.afterBalance, body.amountApplied], [1, 99, 99]);
  assert.deepEqual(await state(alice), { ...initial, level: 99, xp: rules.levelFloor(99) });
  const lower = await grant(grantRequest(alice, { resourceKey: "level", amount: 4 }));
  assert.deepEqual([lower.body.beforeBalance, lower.body.afterBalance], [99, 4]);
  assert.equal((await call(alice, "/api/job/start", { bay: 3, job: "oil" })).status, 200);
  clock += 20_000;
  const { save } = (await call(alice, "/api/job/collect", { bay: 3 })).body;
  assert.deepEqual([save.level, save.xp, save.tokens], [4, 610, initial.tokens]);
  await close();
  await open();
  assert.deepEqual((await grant(request)).body, { ...body, idempotentReplay: true });
  assert.equal((await grant({ ...request, amount: 5 })).body.code, "GRANT_ID_CONFLICT");
  assert.deepEqual(await state(alice), save);
});

test("Admin Grants reject bad signatures, missing saves, unknown fields and limits", async () => {
  const missing = await grant(grantRequest(carol));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "GAME_SAVE_NOT_FOUND");
  await state(alice);
  const request = grantRequest(alice);
  assert.equal((await grant(request, { key: "wrong" })).status, 401);
  assert.equal((await grant(request, { headers: {} })).status, 401);
  assert.equal((await grant({ ...request, amount: 900 }, { sign: request })).status, 401);
  assert.equal((await grant(request, { sign: { ...request, timestamp: 1000 } })).status, 401);
  assert.equal((await grant(grantRequest(alice, { titleSlug: "farmville" }))).status, 403);
  for (const over of [{ resourceKey: "xp" }, { resourceKey: "level", amount: 100 }, { amount: 10_000_001 },
    { resourceKey: "tokens", amount: 10_000_001 }, { itemId: "apex" }, { characterId: "x" }, { xp: 5 }]) {
    assert.equal((await grant(grantRequest(alice, over))).status, 400, JSON.stringify(over));
  }
  assert.equal((await state(alice)).coins, 600);
});

test("Admin Grants stop at the balance cap", async () => {
  await state(alice);
  await close();
  const { openStore } = await import("../adapter/store.mjs");
  const store = openStore(join(dir, "car-town.sqlite"));
  store.save(alice, { ...store.load(alice), coins: 99_999_900 });
  store.close();
  await open();
  const result = await grant(grantRequest(alice, { amount: 101 }));
  assert.equal(result.body.code, "BALANCE_CAP_EXCEEDED");
  assert.equal((await state(alice)).coins, 99_999_900);
});

test("frame-ancestors CSP defaults to 'none' and strictly validates FA_HUB_ORIGIN", async () => {
  const cspFor = async (hubOrigin) => {
    const prev = process.env.FA_HUB_ORIGIN;
    if (hubOrigin === undefined) delete process.env.FA_HUB_ORIGIN;
    else process.env.FA_HUB_ORIGIN = hubOrigin;
    const srv = createAdapter({ secret, dbPath: join(dir, "csp.sqlite"), now: () => clock });
    try {
      await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/health`);
      return res.headers.get("content-security-policy");
    } finally {
      if (prev === undefined) delete process.env.FA_HUB_ORIGIN;
      else process.env.FA_HUB_ORIGIN = prev;
      srv.closeAllConnections();
      await new Promise((resolve) => srv.close(resolve));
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
  const base = origin;
  const headers = auth(alice);
  for (const path of ["/style.css", "/app.mjs", "/art.mjs", "/rules.mjs", "/audio.mjs"]) {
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
  for (const path of ["/", "/health", "/api/state", "/_fa/internal/admin-grant"]) {
    const response = await fetch(base + path, { headers: { ...headers, "If-None-Match": "*" } });
    assert.notEqual(response.status, 304);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("etag"), null);
  }
});
