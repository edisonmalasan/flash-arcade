import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { signAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { alice, bob, eve, fixture, secret, signed } from "./fixture.mjs";

const config = manifest.adminGrants;
const request = (overrides = {}) => ({
  grantId: randomUUID(), targetPlayerId: alice, adminPlayerId: eve,
  titleSlug: "wild-ones", resourceKey: "gold", amount: 5, reason: "Restore lost currency", ...overrides
});
const sign = grant => signAdminGrantHeaders(grant, secret);
const other = signed({ playerId: bob, playerName: "Bob", sessionId: "bob-session" });

async function post(f, grant, status = 200, headers = sign(grant)) {
  const response = await f.request(config.endpoint, headers, grant);
  const result = InternalAdminGrantResponseSchema.parse(await response.json());
  assert.equal(response.status, status, JSON.stringify(result));
  assert.equal(result.ok, status === 200);
  return result;
}

test("admin endpoint rejects ordinary gateway credentials, tampering, stale timestamps and wrong Title", async t => {
  const f = await fixture(t);
  await f.play();
  const grant = request();
  const before = structuredClone(f.users.rows);
  for (const headers of [{}, signed({ playerRole: "Admin" }), sign({ ...grant, timestamp: 1 }),
    sign({ ...grant, timestamp: Math.floor(Date.now()/1000)+360 }),
    sign({ ...grant, titleSlug: "farmville" }), sign({ ...grant, grantId: randomUUID() }),
    sign({ ...grant, adminPlayerId: bob }), sign({ ...grant, amount: 6 }), sign({ ...grant, itemId: "x" }),
    sign({ ...grant, targetPlayerId: bob }), sign({ ...grant, resourceKey: "treats" })]) {
    await post(f, grant, 401, headers);
  }
  await post(f, request({ titleSlug: "farmville" }), 401);
  assert.equal((await post(f, request({ targetPlayerId: bob }), 404)).code, "GAME_SAVE_NOT_FOUND");
  assert.deepEqual(f.users.rows, before);
  const caddy = readFileSync(new URL("../Caddyfile.snippet", import.meta.url), "utf8");
  assert.match(caddy, /handle \/_fa\/internal\*\s*\{\s*respond "Not Found" 404/);
});

for (const resource of config.resources) {
  test(resource.key + " grants preserve all unrelated state and replay after reset", async t => {
    const f = await fixture(t);
    await f.play();
    await f.play(other);
    const before = structuredClone(f.users.rows);
    const key = resource.key;
    const grant = request({ resourceKey: key, amount: resource.maxAmount, itemId: null, characterId: null });
    const results = await Promise.all(Array.from({ length: 6 }, () => post(f, grant)));
    assert.equal(results.filter(r => !r.idempotentReplay).length, 1);
    const applied = results[0];
    assert.equal(applied.beforeBalance, before[0][key]);
    assert.equal(applied.afterBalance, before[0][key] + grant.amount);
    assert.equal(applied.amountApplied, grant.amount);
    const { faGrants, faLastGrant, ...save } = f.users.rows[0];
    assert.equal(faGrants.length, 1);
    assert.equal(faLastGrant, grant.grantId);
    assert.deepEqual(save, { ...before[0], [key]: applied.afterBalance });
    assert.deepEqual(f.users.rows[1], before[1]);
    for (const changed of [{ amount: 1 }, { targetPlayerId: bob }, { adminPlayerId: bob }]) {
      assert.equal((await post(f, { ...grant, ...changed }, 409)).code, "GRANT_ID_CONFLICT");
    }
    await post(f, request({ resourceKey: key, amount: 1 }));
    const retry = await post(f, { ...grant, grantId: grant.grantId.toUpperCase() });
    assert.equal(retry.idempotentReplay, true);
    assert.equal(retry.afterBalance, applied.afterBalance);
    assert.equal((await f.request("/save/reset", signed(), { confirmed: true })).status, 204);
    assert.equal((await post(f, grant)).idempotentReplay, true);
    assert.equal(f.users.findOne({ playerId: alice })[key], before[0][key]);
    assert.deepEqual(f.users.findOne({ playerId: bob }), before[1]);
  });

  test(resource.key + " enforces integral amounts, valid balances and the exact cap", async t => {
    const f = await fixture(t);
    await f.play();
    const key = resource.key;
    const grant = request({ resourceKey: key, amount: resource.minAmount });
    const save = f.users.rows[0];
    for (const amount of [0, -1, 1.5, "1", resource.maxAmount + 1, Number.MAX_SAFE_INTEGER]) {
      await post(f, { ...grant, amount }, 400);
    }
    for (const balance of [undefined, -1, 3.5, "30", resource.maxTotalBalance]) {
      save[key] = balance;
      const snapshot = structuredClone(save);
      await post(f, grant, 409);
      assert.deepEqual(save, snapshot);
    }
    save[key] = resource.maxTotalBalance - grant.amount;
    const result = await post(f, grant);
    assert.equal(result.afterBalance, resource.maxTotalBalance);
    const rejected = await post(f, request({ resourceKey: key }), 409);
    assert.equal(rejected.code, "BALANCE_CAP_EXCEEDED");
    assert.equal(save.faGrants.length, 1);
  });
}

test("excluded fields, unknown resources, item, character and extra inputs never mutate saves", async t => {
  const f = await fixture(t);
  await f.play();
  const before = structuredClone(f.users.rows);
  for (const resourceKey of [...config.excludedFields, "unknown", "ownedPets.1.gold", "__proto__"]) {
    assert.equal((await post(f, request({ resourceKey }), 400)).code, "UNKNOWN_RESOURCE");
  }
  for (const extra of [{ itemId: "" }, { characterId: "1" }, { uid: bob }, { reason: "" }]) {
    await post(f, request(extra), 400);
  }
  assert.deepEqual(f.users.rows, before);
});

test("connected Players reject new credits, allow receipts and isolate other Players", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  await f.play();
  await f.play(other);
  const applied = request();
  await post(f, applied);
  const { socket } = await f.upgrade();
  const grant = request();
  const before = structuredClone(f.users.rows[0]);
  assert.equal((await post(f, grant, 409)).code, "ACTIVE_SESSION_CONFLICT");
  assert.equal((await post(f, applied)).idempotentReplay, true);
  await post(f, request({ targetPlayerId: bob }));
  assert.deepEqual(f.users.rows[0], before);
  const closed = once(f.connections[0], "close");
  socket.destroy();
  await closed;
  assert.equal((await post(f, grant)).afterBalance, before.gold + grant.amount);
});

test("a pending write blocks upgrades, detects concurrent balance changes and leaves no receipt", async t => {
  const f = await fixture(t);
  await f.play();
  const update = f.users.updateOne.bind(f.users);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  f.users.updateOne = async (...args) => {
    started.resolve();
    await resume.promise;
    return update(...args);
  };
  const grant = request();
  const pending = post(f, grant, 409);
  await started.promise;
  try {
    assert.equal((await f.upgrade()).status, 403);
    f.users.rows[0].gold += 10;
  } finally { resume.resolve(); }
  assert.equal((await pending).code, "SAVE_CONFLICT");
  assert.equal(f.users.rows[0].faGrants, undefined);
  assert.equal((await post(f, grant)).beforeBalance, 210);
});
