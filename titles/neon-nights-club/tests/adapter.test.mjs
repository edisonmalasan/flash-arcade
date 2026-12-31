import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import {
  AdapterHealthResponseSchema, AssetManifestSchema, TitleManifestSchema,
} from "../../../packages/shared/dist/index.js";
import { createAdapter } from "../adapter/server.mjs";

const slug = "neon-nights-club";
const secret = "test-only-secret";
const alice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const bob = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const carol = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const admin = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const titleRoot = fileURLToPath(new URL("..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "nnc-test-"));
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 4 }));

const read = (name) => readFileSync(join(titleRoot, name), "utf8");

function signed(playerId = alice, overrides = {}) {
  return signGatewayHeaders({
    playerId, playerName: { [alice]: "Alice", [bob]: "Bob" }[playerId] ?? "Carol", playerRole: "Player",
    titleSlug: slug, sessionId: `session-${playerId}`, friendIds: [], ...overrides,
  }, secret);
}

async function start(t, { dbPath = join(mkdtempSync(join(temp, "save-")), "club.sqlite") } = {}) {
  const clock = { now: 1_800_000_000_000 };
  const server = createAdapter({ secret, dbPath, now: () => clock.now });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
  t.after(async () => { if (server.listening) await close(); });
  const url = `http://127.0.0.1:${server.address().port}`;

  const call = async (path, { id = alice, body, headers, friends = [] } = {}) => {
    const response = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(headers ?? signed(id, { friendIds: friends })),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: typeof body === "string" || body === undefined ? body : JSON.stringify(body),
    });
    const text = await response.text();
    const json = response.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(text) : null;
    return { status: response.status, json, text, headers: response.headers };
  };
  const club = async (id = alice) => (await call("/api/club", { id })).json.club;
  return { call, club, clock, close, dbPath, url };
}

function grant(app, overrides = {}, { headers, signWith = secret, timestamp } = {}) {
  const body = {
    grantId: randomUUID(), titleSlug: slug, targetPlayerId: alice, adminPlayerId: admin,
    resourceKey: "coins", amount: 500, itemId: null, characterId: null, reason: "Support refund",
    ...overrides,
  };
  const signedHeaders = signAdminGrantHeaders({ ...body, timestamp }, signWith);
  return app.call("/_fa/internal/admin-grant", { body, headers: headers ?? signedHeaders });
}

test("manifest, assets and edge config satisfy the contract", () => {
  const manifest = JSON.parse(read("title.manifest.json"));
  TitleManifestSchema.parse(manifest);
  assert.equal(manifest.service.internalPort, 5062);
  assert.equal(manifest.social.projectionMode, "friend_filtered");
  assert.deepEqual(manifest.adminGrants.resources.map((r) => r.key), ["coins", "vip_passes", "level"]);
  const level = manifest.adminGrants.resources.find((r) => r.key === "level");
  assert.deepEqual([level.label, level.kind, level.mode], ["Club Level", "stat", "set"]);
  assert.ok(!manifest.adminGrants.excludedFields.includes("level"));
  const assets = AssetManifestSchema.parse(JSON.parse(read("assets.manifest.json")));
  assert.equal(assets.titleSlug, slug);
  assert.ok(assets.assets.every((asset) => !asset.required));
  const caddy = read("Caddyfile.snippet");
  assert.match(caddy, /handle \/health \{\s+respond "Not Found" 404/);
  assert.match(caddy, /handle \/_fa\/internal\* \{\s+respond "Not Found" 404/);
  assert.match(caddy, /route \{\s+request_header -X-FA-\*\s+(?:#.*\s+)?request_header X-FA-Friend-Ids ""\s+forward_auth/);
  for (const header of Object.keys(signed())) assert.ok(caddy.includes(header), header);
  assert.doesNotMatch(read("docker-compose.title.yml"), /^\s+ports:/m);
});

test("game routes reject missing, tampered, expired and wrong-Title headers", async (t) => {
  const app = await start(t);
  for (const path of ["/", "/api/club", "/api/friends", "/client/app.js"]) {
    assert.equal((await app.call(path, { headers: {} })).status, 401, path);
  }
  const tampered = { ...signed(), "X-FA-Player-Id": bob };
  assert.equal((await app.call("/api/club", { headers: tampered })).status, 401);
  const forged = { ...signed(), "X-FA-Friend-Ids": bob };
  assert.equal((await app.call("/api/club", { headers: forged })).status, 401);
  const expired = signed(alice, { timestamp: Math.floor(Date.now() / 1000) - 301 });
  assert.equal((await app.call("/api/club", { headers: expired })).status, 401);
  assert.equal((await app.call("/api/club", { headers: signed(alice, { titleSlug: "farmville" }) })).status, 403);
  assert.equal((await app.call("/api/reset", { headers: {}, body: { confirm: "RESET" } })).status, 401);
});

test("serves a self-contained client with no external dependencies", async (t) => {
  const app = await start(t);
  const page = await app.call("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
  assert.match(page.text, /<canvas id="stage" width="1100" height="680"/);
  for (const [, path] of page.text.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    assert.equal((await app.call(path)).status, 200, path);
  }
  for (const name of ["app.js", "scene.js", "audio.js", "style.css", "index.html"]) {
    assert.doesNotMatch(read(`adapter/client/${name}`), /https?:\/\//, name);
  }
  for (const name of ["app.js", "scene.js", "audio.js"]) {
    const check = spawnSync(process.execPath, ["--check", join(titleRoot, "adapter/client", name)]);
    assert.equal(check.status, 0, String(check.stderr));
  }
  assert.equal((await app.call("/client/../server.mjs")).status, 404);
  assert.equal((await app.call("/adapter/server.mjs")).status, 404);
});

test("client-supplied identity is ignored and saves stay isolated", async (t) => {
  const app = await start(t);
  const before = await app.club(bob);
  const bought = await app.call(`/api/item/place?player_id=${bob}`, {
    body: { type: "speaker", x: 11, y: 11, player_id: bob, playerId: bob, userid: bob },
  });
  assert.equal(bought.status, 200);
  assert.equal(bought.json.club.coins, 480);
  const after = await app.club(bob);
  assert.deepEqual(after.layout, before.layout);
  assert.equal(after.coins, 600);
});

test("floor building validates placement, money and limits", async (t) => {
  const app = await start(t);
  const place = (body) => app.call("/api/item/place", { body });
  const remove = (body) => app.call("/api/item/remove", { body });

  const bought = await place({ type: "laser", x: 11, y: 11 });
  assert.equal(bought.json.club.coins, 400);
  const laser = bought.json.club.layout.at(-1);
  assert.equal((await place({ type: "laser", x: 11, y: 11 })).json.code, "TILE_OCCUPIED");
  assert.equal((await place({ type: "laser", x: 12, y: 0 })).json.code, "OUT_OF_BOUNDS");
  assert.equal((await place({ type: "laser", x: 1.5, y: 0 })).json.code, "OUT_OF_BOUNDS");
  assert.equal((await place({ type: "dj", x: 1, y: 1 })).json.code, "UNKNOWN_ITEM");
  assert.equal((await place({ type: "__proto__", x: 1, y: 1 })).json.code, "UNKNOWN_ITEM");

  const moved = await place({ id: laser.id, x: 10, y: 10 });
  assert.deepEqual(moved.json.club.layout.at(-1), { ...laser, x: 10, y: 10 });
  const upgraded = await place({ id: laser.id, upgrade: true });
  assert.equal(upgraded.json.club.coins, 200);
  assert.equal(upgraded.json.club.layout.at(-1).level, 2);
  assert.equal((await place({ id: laser.id, upgrade: true })).json.code, "NOT_ENOUGH_COINS");

  const sold = await remove({ id: laser.id });
  assert.equal(sold.json.club.coins, 400, "half of 200 + 200 spent");
  assert.equal((await remove({ id: laser.id })).status, 404);
  const dj = sold.json.club.layout.find((item) => item.type === "dj");
  assert.equal((await remove({ id: dj.id })).json.code, "ITEM_FIXED");

  assert.equal((await place("not json")).status, 400);
  const form = await app.call("/api/item/place", {
    body: "type=laser", headers: { ...signed(), "content-type": "text/plain" },
  });
  assert.ok([400, 415].includes(form.status));
});

test("tips accrue on the server clock, cannot be farmed and Hype Drops boost them", async (t) => {
  const app = await start(t);
  const collect = () => app.call("/api/collect", { body: { amount: 999999 } });

  const start_ = await app.club();
  let earned = 0;
  let reply;
  while ((reply = await collect()).status === 200) earned += reply.json.collected;
  assert.equal(reply.json.code, "NO_TIPS");
  assert.equal(earned, Math.floor(start_.tips));

  app.clock.now += 3_600_000;
  const full = await app.club();
  assert.equal(full.tips, full.tipCap, "waiting is capped");
  assert.equal(full.hype, 100);
  const normal = (await collect()).json.collected;
  assert.equal(normal, full.tipValue);

  const dropped = await app.call("/api/dj/select", { body: { drop: true } });
  assert.equal(dropped.json.club.hype, 0);
  assert.equal(dropped.json.club.dropMs, 20_000);
  assert.equal((await app.call("/api/dj/select", { body: { drop: true } })).status, 409);
  assert.equal((await collect()).json.collected, normal * 2);

  const passed = await app.call("/api/dj/select", { body: { vipPass: true } });
  assert.equal(passed.json.club.vip_passes, 2);
  assert.equal(passed.json.club.hype, 100);
  const genre = await app.call("/api/dj/select", { body: { genre: "deephouse" } });
  assert.equal(genre.json.club.genre, "deephouse");
  assert.equal((await app.call("/api/dj/select", { body: { genre: "polka" } })).status, 400);
});

test("saves persist in SQLite WAL across restarts and reset needs confirmation", async (t) => {
  const first = await start(t);
  await first.call("/api/item/place", { body: { type: "bouncer", x: 11, y: 0 } });
  await first.close();

  const db = new DatabaseSync(first.dbPath);
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  db.close();

  const second = await start(t, { dbPath: first.dbPath });
  const saved = await second.club();
  assert.equal(saved.coins, 420);
  assert.equal(saved.layout.at(-1).type, "bouncer");

  assert.equal((await second.call("/api/reset", { body: {} })).status, 400);
  assert.equal((await second.call("/api/reset", { body: { confirm: "yes" } })).status, 400);
  assert.equal((await second.club()).coins, 420);
  const reset = await second.call("/api/reset", { body: { confirm: "RESET" } });
  assert.equal(reset.json.club.coins, 600);
  assert.ok(!reset.json.club.layout.some((item) => item.type === "bouncer"));
});

test("Friends come only from the signed header and visits are read-only", async (t) => {
  const app = await start(t);
  await app.call("/api/item/place", { id: bob, body: { type: "booth", x: 9, y: 9 } });
  await app.club(carol);
  const stored = () => {
    const db = new DatabaseSync(app.dbPath);
    const row = db.prepare("SELECT state FROM saves WHERE player_id = ?").get(bob);
    db.close();
    return row.state;
  };
  const bobBefore = stored();

  const none = await app.call(`/api/friends?friends=${bob}`);
  assert.deepEqual(none.json.friends, []);
  const list = await app.call("/api/friends", { friends: [bob, admin] });
  assert.deepEqual(list.json.friends.map((f) => [f.id, f.name, f.hasClub]), [
    [bob, "Bob", true], [admin, null, false],
  ]);

  app.clock.now += 5000;
  const visit = await app.call(`/api/friends/${bob}/visit`, { friends: [bob] });
  assert.equal(visit.status, 200);
  assert.equal(visit.json.name, "Bob");
  assert.ok(visit.json.club.layout.some((item) => item.type === "booth"));
  assert.equal(visit.json.club.coins, undefined);
  assert.equal((await app.call(`/api/friends/${carol}/visit`, { friends: [bob] })).status, 403);
  assert.equal((await app.call(`/api/friends/${carol}/visit`, { friends: [bob], body: {} })).status, 403);
  assert.equal((await app.call(`/api/friends/${admin}/visit`, { friends: [admin] })).status, 404);

  const set = await app.call(`/api/friends/${bob}/visit`, { friends: [bob], body: {} });
  assert.equal(set.json.tip, 30);
  assert.equal(set.json.club.coins, 630);
  const again = await app.call(`/api/friends/${bob}/visit`, { friends: [bob], body: {} });
  assert.equal(again.json.code, "GUEST_SET_COOLDOWN");
  await app.call("/api/reset", { body: { confirm: "RESET" } });
  assert.equal((await app.call(`/api/friends/${bob}/visit`, { friends: [bob], body: {} })).status, 409);
  assert.equal(stored(), bobBefore, "visiting never writes the host's club");

  app.clock.now += 86_400_000;
  assert.equal((await app.call(`/api/friends/${bob}/visit`, { friends: [bob], body: {} })).status, 200);
});

test("/health reports SQLite read/write and degrades with 503", async (t) => {
  const app = await start(t);
  const healthy = await app.call("/health", { headers: {} });
  assert.equal(healthy.status, 200);
  const body = AdapterHealthResponseSchema.parse(healthy.json);
  assert.deepEqual(body.checks, { sqlite: "ok" });
  assert.equal(body.titleSlug, slug);
  assert.equal(body.emulator.pinnedCommit, "clean-room-v1");

  const broken = await start(t, { dbPath: mkdtempSync(join(temp, "dir-")) });
  const degraded = await broken.call("/health", { headers: {} });
  assert.equal(degraded.status, 503);
  assert.deepEqual(AdapterHealthResponseSchema.parse(degraded.json).checks, { sqlite: "error" });
});

test("Admin Grants credit safe resources once and only to existing clubs", async (t) => {
  const app = await start(t);
  const missing = await grant(app);
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, "GAME_SAVE_NOT_FOUND");

  const before = await app.club();
  const grantId = randomUUID();
  const first = await grant(app, { grantId });
  assert.equal(first.status, 200);
  InternalAdminGrantResponseSchema.parse(first.json);
  assert.equal(first.json.afterBalance, 1100);
  assert.equal(first.json.idempotentReplay, false);
  const replay = await grant(app, { grantId });
  assert.equal(replay.json.idempotentReplay, true);
  assert.equal((await grant(app, { grantId, amount: 501 })).json.code, "GRANT_ID_CONFLICT");
  assert.equal((await grant(app, { grantId, targetPlayerId: bob })).status, 409);
  assert.equal((await grant(app, { resourceKey: "vip_passes", amount: 7 })).json.afterBalance, 10);

  const after = await app.club();
  assert.equal(after.coins, 1100);
  assert.equal(after.vip_passes, 10);
  assert.deepEqual([after.xp, after.level, after.layout], [before.xp, before.level, before.layout]);

  await app.close();
  const restarted = await start(t, { dbPath: app.dbPath });
  assert.equal((await grant(restarted, { grantId })).json.idempotentReplay, true);
  assert.equal((await restarted.club()).coins, 1100);
});

test("Club Level sets the XP floor and replay preserves subsequent tip collection", async (t) => {
  const app = await start(t);
  const initial = await app.club();
  const request = { grantId: randomUUID(), resourceKey: "level", amount: 99 };
  const { json } = await grant(app, request);
  assert.deepEqual([json.beforeBalance, json.afterBalance, json.amountApplied], [1, 99, 99]);
  assert.deepEqual(await app.club(), { ...initial, level: 99, xp: 40 * 98 ** 2, tipValue: initial.tipValue + 98 });
  const lower = await grant(app, { resourceKey: "level", amount: 4 });
  assert.deepEqual([lower.json.beforeBalance, lower.json.afterBalance], [99, 4]);
  const { club, collected } = (await app.call("/api/collect", { body: {} })).json;
  assert.deepEqual([club.level, club.xp, collected], [4, 362, initial.tipValue + 3]);
  await app.close();
  const restarted = await start(t, { dbPath: app.dbPath });
  assert.deepEqual((await grant(restarted, request)).json, { ...json, idempotentReplay: true });
  assert.equal((await grant(restarted, { ...request, amount: 1 })).json.code, "GRANT_ID_CONFLICT");
  assert.deepEqual(await restarted.club(), club);
});

test("Admin Grants reject bad signatures, fields and bounds without mutating", async (t) => {
  const app = await start(t);
  await app.club();
  const cases = [
    [401, {}, { signWith: "wrong" }],
    [401, {}, { timestamp: Math.floor(Date.now() / 1000) - 301 }],
    [401, {}, { headers: {} }],
    [403, { titleSlug: "farmville" }],
    [400, { resourceKey: "xp" }],
    [400, { resourceKey: "level", amount: 100 }],
    [400, { resourceKey: "hype" }],
    [400, { amount: 0 }],
    [400, { amount: 1.5 }],
    [400, { amount: 10_000_001 }],
    [400, { resourceKey: "vip_passes", amount: 10_000_001 }],
    [400, { itemId: "speaker" }],
    [400, { characterId: "x" }],
    [400, { layout: [] }],
  ];
  for (const [status, overrides, options] of cases) {
    const reply = await grant(app, overrides, options);
    assert.equal(reply.status, status, JSON.stringify([overrides, options, reply.json]));
    assert.equal(reply.json.ok, false);
  }
  const tampered = signAdminGrantHeaders({
    grantId: randomUUID(), titleSlug: slug, targetPlayerId: alice, adminPlayerId: admin,
    resourceKey: "coins", amount: 1,
  }, secret);
  assert.equal((await grant(app, {}, { headers: tampered })).status, 401);

  const db = new DatabaseSync(app.dbPath);
  db.prepare("UPDATE saves SET state = json_set(state, '$.coins', 99999999)").run();
  db.close();
  const capped = await grant(app, { amount: 2 });
  assert.equal(capped.status, 400);
  assert.equal(capped.json.code, "BALANCE_CAP_EXCEEDED");
  const club = await app.club();
  assert.deepEqual([club.coins, club.vip_passes], [99999999, 3]);
});

test("local.mjs solo mode is playable on loopback and refuses foreign hosts", async (t) => {
  const data = mkdtempSync(join(temp, "local-"));
  const env = { ...process.env, FA_NEON_NIGHTS_CLUB_PORT: "0", FA_NEON_NIGHTS_CLUB_DATA_DIR: data };
  delete env.FA_GATEWAY_HMAC_SECRET;
  env.PORT = "";
  // Port "0" asks the OS for a free port.
  const child = spawn(process.execPath, [join(titleRoot, "local.mjs")], { env });
  t.after(async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await once(child, "exit");
  });
  const [line] = await once(child.stdout, "data");
  const url = new URL(String(line).match(/http:\/\/\S+/)[0]);
  assert.equal((await fetch(new URL("/api/club", url))).status, 200);

  const status = await new Promise((resolve, reject) => {
    httpRequest(new URL("/api/club", url), { headers: { host: "evil.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(status, 401);
});

test("frame-ancestors CSP defaults to 'none' and strictly validates FA_HUB_ORIGIN", async () => {
  const dbPath = join(mkdtempSync(join(temp, "csp-")), "club.sqlite");
  const cspFor = async (hubOrigin) => {
    const prev = process.env.FA_HUB_ORIGIN;
    if (hubOrigin === undefined) delete process.env.FA_HUB_ORIGIN;
    else process.env.FA_HUB_ORIGIN = hubOrigin;
    const server = createAdapter({ secret, dbPath });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const res = await fetch(`http://127.0.0.1:${server.address().port}/health`);
      return res.headers.get("content-security-policy");
    } finally {
      if (prev === undefined) delete process.env.FA_HUB_ORIGIN;
      else process.env.FA_HUB_ORIGIN = prev;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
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
  const { url: base } = await start(t);
  const headers = signed(alice);
  for (const path of ["/client/style.css", "/client/scene.js", "/client/app.js", "/client/audio.js"]) {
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
  for (const path of ["/", "/health", "/api/club", "/_fa/internal/admin-grant"]) {
    const response = await fetch(base + path, { headers: { ...headers, "If-None-Match": "*" } });
    assert.notEqual(response.status, 304);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("etag"), null);
  }
});

test("HUD polling projects accrued tips without writing or counting them twice", async (t) => {
  const { club, clock, dbPath, call } = await start(t);
  const initial = await club();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const version = () => db.prepare("PRAGMA data_version").get().data_version;
    const before = version();
    clock.now += 10000;
    const projected = await club();
    assert.equal(projected.tips, initial.tips + 10 * initial.tipRate);
    assert.equal(version(), before);
    const { json } = await call("/api/collect", { body: {} });
    assert.equal(json.club.tips + json.collected, projected.tips);
    assert.ok(version() > before);
  } finally {
    db.close();
  }
});

test("crowded club reuses artwork across frames and tip syncs", async (t) => {
  const { createScene } = await import("../adapter/client/scene.js");
  let canvases = 0, gradients = 0;
  const gradient = () => { gradients++; return { addColorStop() {} }; };
  const context = new Proxy({ createRadialGradient: gradient, createLinearGradient: gradient }, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  const canvas = { getContext: () => context };
  const globals = {
    window: { matchMedia: () => ({ matches: false }) },
    document: { createElement() { canvases++; return canvas; } },
    Path2D: class { lineTo() {} closePath() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const scene = createScene(canvas);
  const layout = [];
  for (const [type, count] of Object.entries({ dancefloor: 64, speaker: 8, laser: 6, bar: 4, booth: 6, dj: 1, bouncer: 3 })) {
    for (let i = 0; i < count; i++) {
      const tile = (layout.length * 37) % 144;
      layout.push({ type, x: tile % 12, y: Math.floor(tile / 12), level: 3 });
    }
  }
  scene.setClub({ layout, crowd: 28 });
  const built = { canvases, gradients };
  assert.ok(canvases && gradients);
  for (let frame = 0; frame < 120; frame++) {
    if (frame === 60) scene.setClub({ layout: structuredClone(layout), crowd: 28 });
    scene.setCoins(99);
    scene.draw({ dt: 1 / 60, beat: frame / 30, dropping: true });
  }
  assert.deepEqual({ canvases, gradients }, built);
  for (let i = 0; i < 8; i++) assert.ok(scene.takeCoin(null, 0));
  assert.equal(scene.takeCoin(null, 0), null);
  scene.setClub({ layout: layout.slice(1), crowd: 28 });
  assert.ok(canvases > built.canvases);
});
