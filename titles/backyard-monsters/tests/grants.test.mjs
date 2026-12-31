import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { EXPERIENCE_POINTS } from "../adapter/grants.mjs";
import { localServer } from "../local.mjs";

const { adminGrants: config, slug: titleSlug } = manifest;
const secret = "test-gateway";
const targetPlayerId = randomUUID();
const adminPlayerId = randomUUID();
const other = randomUUID();
const build = { type: "build", baseid: "0" };
const payload = (overrides = {}) => ({
  grantId: randomUUID(), titleSlug, adminPlayerId, targetPlayerId, resourceKey: "shiny",
  amount: 7, reason: "Test restoration", itemId: null, characterId: null, ...overrides,
});
const signed = body => signAdminGrantHeaders(body, secret);

async function fixture(t, file = ":memory:") {
  const sql = new DatabaseSync(file);
  const server = localServer({
    FA_GATEWAY_HMAC_SECRET: secret, SECRET_KEY: "test-game", BASE_URL: "http://localhost",
    FA_ASSET_CDN_BASE_URL: "https://cdn.test",
  }, sql);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    sql.close();
  });
  async function http(path, headers, body, expected = 200) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, path + " " + JSON.stringify(result));
    return result;
  }
  async function grant(body, status = 200, headers = signed(body)) {
    const result = await http(config.endpoint, headers, body, status);
    return InternalAdminGrantResponseSchema.parse(result);
  }
  async function launch(playerId = targetPlayerId) {
    const headers = signGatewayHeaders({
      playerId, titleSlug, playerName: "Tester", playerRole: "Player", friendIds: [], sessionId: randomUUID(),
    }, secret);
    const { token } = await http("/launch", headers);
    return (path, body, status) => http(path, { ...headers, authorization: "Bearer " + token }, body, status);
  }
  const read = (id = targetPlayerId) =>
    JSON.parse(sql.prepare("SELECT yard FROM players WHERE player = ?").get(id).yard);
  const write = yard => sql.prepare("UPDATE players SET yard = ? WHERE player = ?").run(JSON.stringify(yard), targetPlayerId);
  return { grant, launch, read, write, sql, http };
}

test("internal grants require dedicated HMAC, matching IDs, Title and timestamp", async t => {
  const { grant, launch, read, http } = await fixture(t);
  const player = await launch();
  await player("/base/load", build);
  const before = read();
  const req = payload();
  const now = Math.floor(Date.now() / 1000);
  for (const headers of [{}, signed({ ...req, timestamp: now - 305 }), signed({ ...req, timestamp: now + 305 }),
    signed({ ...req, titleSlug: "social-wars" }), signed({ ...req, grantId: randomUUID() }),
    signed({ ...req, adminPlayerId: randomUUID() }), signed({ ...req, targetPlayerId: other }),
    signed({ ...req, resourceKey: "r1" }), signed({ ...req, amount: 8 }),
    signed({ ...req, itemId: "hidden" }), signed({ ...req, characterId: "other" }),
    signAdminGrantHeaders(req, "wrong")]) {
    assert.equal((await grant(req, 401, headers)).ok, false);
  }
  await grant({ ...req, titleSlug: "social-wars" }, 401);
  await http(config.endpoint, signed(req), undefined, 404);
  await grant({ ...req, nested: { credits: 999 } }, 400);
  assert.deepEqual(read(), before);
  const edge = readFileSync(new URL("../Caddyfile.snippet", import.meta.url), "utf8");
  assert.match(edge, /handle \/_fa\/internal\*\s*\{\s*respond "Not Found" 404/);
});

test("every declared resource persists exactly once and preserves layout and other Players", async t => {
  const { grant, launch, read, write, sql } = await fixture(t);
  const a = await launch();
  const b = await launch(other);
  await a("/base/load", build);
  await b("/base/load", build);
  const expected = { ...read(), buildingdata: { "0": { t: 14, l: 1 }, "1": { t: 6, l: 1 } },
    stats: { xp: 21 }, quests: ["untouched"], tutorialstage: 42, monsters: [{ count: 1 }], iresources: { r1: 6 } };
  write(expected);
  const untouched = read(other);
  assert.deepEqual(config.resources.map(r => r.key), ["shiny", "r1", "r2", "r3", "r4", "level"]);
  for (const resource of config.resources) {
    const { key } = resource;
    const isSet = resource.mode === "set";
    const req = payload({ resourceKey: key });
    const field = key === "shiny" ? "credits" : key;
    const source = key === "shiny" || key === "level" ? expected : expected.resources;
    const expectedBefore = source[field];
    const expectedAfter = isSet ? 7 : expectedBefore + 7;
    const results = await Promise.all(Array.from({ length: 4 }, () => grant(req)));
    assert.equal(results.filter(result => !result.idempotentReplay).length, 1);
    for (const result of results) {
      assert.equal(result.beforeBalance, expectedBefore);
      assert.equal(result.afterBalance, expectedAfter);
      assert.equal(result.amountApplied, 7);
      assert.equal(result.targetPlayerId, targetPlayerId);
    }
    source[field] = expectedAfter;
    if (key === "level") {
      expected.points = String(EXPERIENCE_POINTS[expectedAfter - 1]);
    }
    assert.deepEqual(read(), expected);
    assert.deepEqual(read(other), untouched);
    assert.equal((await grant({ ...req, targetPlayerId: other }, 409)).code, "GRANT_ID_CONFLICT");
  }
  assert.equal(sql.prepare("SELECT count(*) AS n FROM grants").get().n, 6);
  await b("/base/load", build);
});

test("missing yard, invalid selectors, excluded fields and bad amounts leave no receipts", async t => {
  const { grant, launch, read, sql } = await fixture(t);
  assert.equal((await grant(payload(), 404)).code, "GAME_SAVE_NOT_FOUND");
  const a = await launch();
  assert.equal((await grant(payload(), 404)).code, "GAME_SAVE_NOT_FOUND");
  assert.equal(read(), null);
  await a("/base/load", build);
  const before = read();
  for (const resourceKey of [...config.excludedFields, "credits", "resources.r1", "unknown", "__proto__"]) {
    assert.equal((await grant(payload({ resourceKey }), 400)).code, "UNKNOWN_RESOURCE");
  }
  for (const r of config.resources) {
    for (const amount of [-1, 0, 1.5, "7", r.maxAmount + 1, 2 ** 31]) {
      assert.equal((await grant(payload({ resourceKey: r.key, amount }), 400)).code, "AMOUNT_OUT_OF_BOUNDS");
    }
  }
  for (const extra of [{ itemId: "a" }, { characterId: "1" }, { itemId: "" }, { reason: "" }]) {
    await grant(payload(extra), 400);
  }
  assert.deepEqual(read(), before);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM grants").get().n, 0);
  await a("/base/load", build);
});

test("checks Shiny lock, signed-int bounds, starter reserve, stored and completed silo caps", async t => {
  const { grant, launch, read, write } = await fixture(t);
  await (await launch())("/base/load", build);
  const initial = read();
  const shinyCap = config.resources.find(r => r.key === "shiny").maxTotalBalance;
  for (const [resourceKey, fields, amount] of [
    ["shiny", { shiny_locked: true }, 1],
    ["shiny", { credits: shinyCap }, 1],
    ["shiny", { credits: -1 }, 1],
    ["shiny", { credits: 2147483647 }, 1],
    ["r1", {}, 8401],
    ["r2", { resources: { r2: 0, r2max: 2147483648 } }, 1],
    ["r3", { resources: { r3: 100, r3max: 105 } }, 6],
    ["r3", { resources: { r3: 1.5, r3max: 100 } }, 1],
    ["r3", { resources: null }, 1],
    ["r4", { resources: { r4: 1 } }, 1],
    ["r4", { resources: { r4: 10000, r4max: 999999 }, buildingdata: { 1: { t: 6, l: 1, cB: 12 } } }, 1],
  ]) {
    const yard = { ...initial, ...fields };
    write(yard);
    await grant(payload({ resourceKey, amount }), 409);
    assert.deepEqual(read(), yard);
  }
  for (const resource of config.resources) {
    if (resource.mode === "set") continue;
    const { key, maxTotalBalance } = resource;
    const yard = structuredClone(initial);
    yard.buildingdata = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { t: 6, l: 10 }]));
    if (key === "shiny") yard.credits = maxTotalBalance - 1;
    else {
      yard.resources[key] = maxTotalBalance - 1;
      yard.resources[key + "max"] = maxTotalBalance + 1;
    }
    write(yard);
    assert.equal((await grant(payload({ resourceKey: key, amount: 1 }))).afterBalance, maxTotalBalance);
    assert.equal((await grant(payload({ resourceKey: key, amount: 1 }), 409)).code, "BALANCE_CAP_EXCEEDED");
  }
});

test("level configuration syncs points with basevalue, enforces building floor, and replays cleanly", async t => {
  const { grant, launch, read, write } = await fixture(t);
  await (await launch())("/base/load", build);
  assert.equal(EXPERIENCE_POINTS.length, 56);

  // Upgrade from level 1 to 30 with 0 basevalue
  const upReq = payload({ resourceKey: "level", amount: 30, reason: "Boost yard level" });
  const up = await grant(upReq);
  assert.equal(up.beforeBalance, 1);
  assert.equal(up.afterBalance, 30);
  assert.equal(up.idempotentReplay, false);
  assert.equal(read().level, 30);
  assert.equal(read().points, String(EXPERIENCE_POINTS[29]));

  // Upgrade to max level 56
  const maxRes = await grant(payload({ resourceKey: "level", amount: 56, reason: "Max yard level" }));
  assert.equal(maxRes.beforeBalance, 30);
  assert.equal(maxRes.afterBalance, 56);
  assert.equal(read().level, 56);
  assert.equal(read().points, String(EXPERIENCE_POINTS[55]));

  // With building basevalue=5000, setting level 10 sets points = 40337 - 5000 = 35337
  write({ ...read(), basevalue: "5000" });
  const down = await grant(payload({ resourceKey: "level", amount: 10, reason: "Adjust level" }));
  assert.equal(down.beforeBalance, 56);
  assert.equal(down.afterBalance, 10);
  assert.equal(read().level, 10);
  assert.equal(read().points, String(EXPERIENCE_POINTS[9] - 5000));

  // Building basevalue=45000 puts building floor at level 10 (40337 <= 45000 < 56472)
  const builtYard = { ...read(), basevalue: "45000", points: "20000" };
  write(builtYard);
  const tooLow = await grant(payload({ resourceKey: "level", amount: 9, reason: "Below floor" }), 409);
  assert.equal(tooLow.code, "LEVEL_BELOW_BASE_VALUE");
  assert.deepEqual(read(), builtYard);

  // Setting to exact floor level 10 zeroes points cleanly
  const atFloor = await grant(payload({ resourceKey: "level", amount: 10, reason: "Exact floor" }));
  assert.equal(atFloor.beforeBalance, 11);
  assert.equal(atFloor.afterBalance, 10);
  assert.equal(read().level, 10);
  assert.equal(read().points, "0");

  // Replay of original upgrade preserves original before/after without modifying yard
  const replay = await grant(upReq);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.beforeBalance, 1);
  assert.equal(replay.afterBalance, 30);
  assert.equal(read().level, 10);

  // Invalid stored points or basevalue rejects cleanly
  for (const bad of [{ points: "-1" }, { points: "abc" }, { basevalue: null }, { level: -1 }]) {
    const broken = { ...read(), ...bad };
    write(broken);
    assert.equal((await grant(payload({ resourceKey: "level", amount: 12 }), 409)).code, "INVALID_BALANCE");
    assert.deepEqual(read(), broken);
  }
});

test("revocation blocks stale loads, saves and relaunch while receipt replay leaves new session active", async t => {
  const { grant, launch, read } = await fixture(t);
  const stale = await launch();
  const original = await stale("/base/load", build);
  const req = payload();
  await grant(req);
  await stale("/base/load", build, 401);
  await stale("/base/save", original, 401);
  await stale("/launch", undefined, 401);
  const fresh = await launch();
  assert.equal((await grant(req)).idempotentReplay, true);
  assert.equal((await fresh("/base/load", build)).credits, original.credits + 7);
  await fresh("/save/reset", { confirm: "RESET" });
  assert.equal((await grant(req)).idempotentReplay, true);
  assert.equal(read(), null);
});

test("a grant cannot redirect to another owner's yard or overfill storage under concurrent writes", async t => {
  const { grant, launch, read, write, sql } = await fixture(t);
  await (await launch())("/base/load", build);
  const original = read();
  for (const fields of [{ type: "outpost" }, { userid: 77 }, { saveuserid: 88 }]) {
    write({ ...original, ...fields });
    assert.equal((await grant(payload(), 404)).code, "GAME_SAVE_NOT_FOUND");
    assert.deepEqual(read(), { ...original, ...fields });
  }
  write(original);
  await Promise.all(Array.from({ length: 4 }, () => grant(payload({ resourceKey: "r1", amount: 2100 }))));
  assert.equal(read().resources.r1, 8400);
  await grant(payload({ resourceKey: "r1", amount: 1 }), 409);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM grants").get().n, 4);
});

test("balance rolls back on receipt failure and committed receipts survive reopening", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bym-grants-"));
  const file = join(dir, "test.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const req = payload();
  await t.test("transaction", async t => {
    const { grant, launch, read, sql } = await fixture(t, file);
    await (await launch())("/base/load", build);
    const before = read();
    sql.exec("CREATE TRIGGER fail BEFORE INSERT ON grants BEGIN SELECT RAISE(ABORT, 'disk error'); END");
    await grant(req, 503);
    assert.deepEqual(read(), before);
    sql.exec("DROP TRIGGER fail");
    await grant(req);
  });
  await t.test("restart", async t => {
    const { grant, read } = await fixture(t, file);
    assert.equal((await grant(req)).idempotentReplay, true);
    assert.equal(read().credits, 1507);
  });
});
