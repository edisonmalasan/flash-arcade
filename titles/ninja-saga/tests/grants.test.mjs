import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gateway } from "../adapter/gateway.mjs";
import manifest from "../title.manifest.json" with { type: "json" };
import { authorize, database, env, grant, listen, send, signed } from "./support.mjs";

const { resources, excludedFields } = manifest.adminGrants;
const additive = resources.filter(r => r.mode !== "set");

async function launch(base, headers) {
  const response = await fetch(base + "/launch", { headers });
  assert.equal(response.status, 200);
  return response.json();
}

async function fixture(t) {
  const db = database(t);
  const base = await listen(t, gateway(db, env, {}));
  const player = randomUUID();
  const headers = signed(player, randomUUID());
  const save = await launch(base, headers);
  const other = await launch(base, signed(randomUUID(), randomUUID()));
  for (let i = 1; i <= 7; i++) {
    await db.query("INSERT INTO characters (user_id, fa_slot, name, level, xp, rank, pvp_trophy, talent_skills) " +
      "VALUES (?, ?, ?, 40, 321, 2, 110, 'learned')", [i === 7 ? other.account_id : save.account_id, i === 7 ? 1 : i, "Ninja" + i]);
  }
  const snapshot = async () => Promise.all(["users", "characters", "character_items", "fa_grant_receipts"]
    .map(table => db.query("SELECT * FROM " + table)));
  return { db, base, player, headers, save, snapshot };
}

test("only signed Admin Grants reach the internal route and all signed fields are bound", async t => {
  const { base, player, snapshot } = await fixture(t);
  const before = await snapshot();
  const body = grant(player, { resourceKey: "consumable", characterId: "6", itemId: "item_01" });
  await send(base, body, 401, {});
  await send(base, body, 401, signed());
  await send(base, body, 403, { ...authorize(body), "X-FA-Signature": "bad" });
  await send(base, body, 403, authorize({ ...body, timestamp: 1 }));
  await send(base, body, 403, authorize({ ...body, timestamp: Math.floor(Date.now()/1000) + 600 }));
  await send(base, { ...body, titleSlug: "wild-ones" }, 403);
  for (const change of [
    { grantId: randomUUID() }, { adminPlayerId: randomUUID() }, { targetPlayerId: randomUUID() },
    { amount: 4 }, { resourceKey: "gold" }, { characterId: "5" }, { itemId: "item_03" },
  ]) await send(base, { ...body, ...change }, 403, authorize(body));
  for (const suffix of ["", "/admin-grant", "/evict"]) {
    assert.equal((await fetch(base + "/_fa/internal" + suffix, { headers: signed() })).status, 404);
  }
  assert.deepEqual(await snapshot(), before);
});

test("all bounded balances and three native stacks preserve progression, ownership and six slots", async t => {
  const { base, db, player, headers, snapshot, save } = await fixture(t);
  const [, characters] = await snapshot();
  const original = characters[5];
  for (const resource of additive) {
    for (const itemId of resource.allowedItemIds ?? [null]) {
      const body = grant(player, { resourceKey: resource.key, amount: resource.maxAmount,
        characterId: resource.requiresCharacterId ? "6" : null, itemId });
      const result = await send(base, body);
      assert.equal(result.beforeBalance, resource.key === "gold" ? 1000 : 0);
      assert.equal(result.afterBalance, result.beforeBalance + body.amount);
      assert.equal(result.idempotentReplay, false);
      if (itemId) assert.equal((await send(base, { ...body, grantId: randomUUID() })).afterBalance, 20);
    }
  }
  assert.equal((await fetch(base + "/launch", { headers })).status, 403);
  const reload = await launch(base, signed(player, randomUUID()));
  assert.equal(reload.account_id, save.account_id);
  const maxOf = key => resources.find(r => r.key === key).maxAmount;
  assert.equal(reload.tokens, maxOf("tokens"));
  assert.equal(reload.characters.length, 6);
  Object.assign(original, { gold: 1000 + maxOf("gold"), tp: maxOf("tp"), ss: maxOf("ss") });
  assert.deepEqual((await snapshot())[1], characters);
  const items = await db.query("SELECT character_id, item_id, category, quantity FROM character_items ORDER BY item_id");
  assert.deepEqual(items.map(row => ({ ...row })), ["item_01", "item_02", "item_03"].map(item_id =>
    ({ character_id: 6, item_id, category: "item", quantity: 20 })));
});

test("Character Level sets cumulative XP and promotes only past each native rank cap", async t => {
  const level = resources.find(r => r.key === "level");
  assert.equal(level.kind, "stat");
  assert.equal(level.mode, "set");
  assert.equal(level.requiresCharacterId, true);
  assert.deepEqual([level.minAmount, level.maxAmount, level.maxTotalBalance], [1, 85, 85]);
  assert.ok(!excludedFields.includes("level") && excludedFields.includes("xp") && excludedFields.includes("rank"));
  const { base, db, player, snapshot } = await fixture(t);
  await db.query("UPDATE characters SET level = 1, xp = 7, rank = 1 WHERE id = 6");
  const [, characters] = await snapshot();
  const target = characters[5];
  for (const [amount, xp, rank] of [
    [2, 15, 1], [20, 10922, 1], [21, 12433, 3], [40, 107202, 3], [41, 118899, 5],
    [60, 775497, 5], [61, 858822, 7], [80, 46086644, 7], [81, 49796096, 8],
    [85, 81218659, 8], [39, 96593, 8], [1, 0, 8],
  ]) {
    const result = await send(base, grant(player, { resourceKey: "level", characterId: "6", amount }));
    assert.deepEqual([result.beforeBalance, result.afterBalance, result.amountApplied], [target.level, amount, amount]);
    Object.assign(target, { level: amount, xp, rank });
    assert.deepEqual((await snapshot())[1], characters);
  }
});

test("concurrent level retries preserve the original receipt after a downgrade and relaunch", async t => {
  const { base, player, db, snapshot, headers } = await fixture(t);
  await db.query("UPDATE characters SET level = 1, rank = 1 WHERE id = 1");
  const request = grant(player, { resourceKey: "level", characterId: "1", amount: 85 });
  const replies = await Promise.all(Array.from({ length: 4 }, () => send(base, request)));
  assert.equal(replies.filter(r => !r.idempotentReplay).length, 1);
  assert.ok(replies.every(r => r.beforeBalance === 1 && r.afterBalance === 85));
  assert.equal((await fetch(base + "/launch", { headers })).status, 403);
  const character = async () => ({ ...await db.queryOne("SELECT level, xp, rank FROM characters WHERE id = 1") });
  assert.deepEqual(await character(), { level: 85, xp: 81218659, rank: 8 });
  await db.query("UPDATE characters SET rank = 10 WHERE id = 1");
  await send(base, { ...request, grantId: randomUUID(), amount: 20 });
  assert.deepEqual(await character(), { level: 20, xp: 10922, rank: 10 });
  await launch(base, signed(player, randomUUID()));
  const before = await snapshot();
  const replay = await send(base, request);
  assert.deepEqual([replay.idempotentReplay, replay.beforeBalance, replay.afterBalance], [true, 1, 85]);
  assert.equal((await send(base, { ...request, amount: 84 }, 409)).code, "GRANT_ID_CONFLICT");
  assert.deepEqual(await snapshot(), before);
});

test("a missing or inverted native XP threshold leaves the character, session and receipt untouched", async t => {
  const { base, player, db, snapshot } = await fixture(t);
  const request = grant(player, { resourceKey: "level", characterId: "1", amount: 41 });
  const before = await snapshot();
  await db.query("UPDATE x_p_s SET character_xp = 118899 WHERE level = 41");
  await send(base, request, 409);
  await db.query("DELETE FROM x_p_s WHERE level = 40");
  await send(base, request, 409);
  assert.deepEqual(await snapshot(), before);
});

test("missing, foreign and invalid targets, excluded fields and bad amounts never mutate a save", async t => {
  const { base, player, snapshot } = await fixture(t);
  const before = await snapshot();
  assert.equal((await send(base, grant(randomUUID()), 404)).code, "GAME_SAVE_NOT_FOUND");
  for (const resource of resources) {
    const request = grant(player, { resourceKey: resource.key,
      characterId: resource.requiresCharacterId ? "1" : null, itemId: resource.allowedItemIds?.[0] });
    if (resource.requiresCharacterId) {
      for (const characterId of ["7", "999"]) {
        assert.equal((await send(base, { ...request, characterId }, 404)).code, "CHARACTER_NOT_FOUND");
      }
      for (const characterId of [null, "0", "01", "1.0", "-1", "1e2", "9007199254740993"]) {
        await send(base, { ...request, characterId }, 400);
      }
    } else await send(base, { ...request, characterId: "1" }, 400);
    for (const amount of [0, -1, 1.5, resource.maxAmount + 1, 2147483648]) await send(base, { ...request, amount }, 400);
    await send(base, { ...request, itemId: "item_04" }, 400);
    if (resource.requiresItemId) await send(base, { ...request, itemId: null }, 400);
  }
  for (const resourceKey of excludedFields) await send(base, grant(player, { resourceKey }), 400);
  await send(base, grant(player, { level: 200 }), 400);
  assert.deepEqual(await snapshot(), before);
});

test("reject over-cap, malformed and ambiguous balances before revocation", async t => {
  const { base, player, db, snapshot } = await fixture(t);
  const capOf = key => resources.find(r => r.key === key).maxTotalBalance;
  await db.query(`UPDATE users SET tokens = ${capOf("tokens") - 1} WHERE id = 1`);
  await db.query(`UPDATE characters SET gold = ${capOf("gold") - 1}, tp = ${capOf("tp") - 1}, ss = ${capOf("ss") - 1} WHERE id = 6`);
  await db.query("INSERT INTO character_items (character_id, item_id, category, quantity) VALUES " +
    "(6,'item_01','item',98),(6,'item_02','item',1),(6,'item_02','item',2),(6,'item_03','material',1)");
  const before = await snapshot();
  for (const resource of additive) {
    const body = grant(player, { resourceKey: resource.key, characterId: resource.requiresCharacterId ? "6" : null,
      itemId: resource.allowedItemIds?.[0] });
    assert.equal((await send(base, body, 409)).code, "BALANCE_CAP_EXCEEDED");
  }
  for (const itemId of ["item_02", "item_03"]) {
    const body = grant(player, { resourceKey: "consumable", characterId: "6", itemId });
    assert.equal((await send(base, body, 409)).code, "INVALID_GAME_SAVE");
  }
  assert.deepEqual(await snapshot(), before);
  await db.query("UPDATE users SET tokens = -1 WHERE id = 1");
  assert.equal((await send(base, grant(player), 409)).code, "INVALID_GAME_SAVE");
});

test("concurrent retries credit once, conflicting reuse fails and a deleted slot stays deleted", async t => {
  const { base, player } = await fixture(t);
  const body = grant(player, { resourceKey: "gold", characterId: "6" });
  const replies = await Promise.all(Array.from({ length: 8 }, () => send(base, body)));
  assert.equal(replies.filter(r => !r.idempotentReplay).length, 1);
  assert.ok(replies.every(r => r.beforeBalance === 1000 && r.afterBalance === 1003));
  const headers = signed(player, randomUUID());
  assert.equal((await launch(base, headers)).characters[5].gold, 1003);
  for (const change of [{ amount: 5 }, { characterId: "1" }, { targetPlayerId: randomUUID() }]) {
    assert.equal((await send(base, { ...body, ...change }, 409)).code, "GRANT_ID_CONFLICT");
  }
  assert.equal((await fetch(base + "/save/reset", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: '{"confirmed":true}',
  })).status, 200);
  assert.equal((await send(base, body)).idempotentReplay, true);
  assert.deepEqual((await launch(base, signed(player, randomUUID()))).characters, []);
});

test("loopback CLI persists balances and receipts through restarts and confirmed reset", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ns-local-"));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);
  server.close();
  await once(server, "close");
  const base = "http://127.0.0.1:" + port;
  async function run(check) {
    const child = spawn(process.execPath, [join(import.meta.dirname, "../local.mjs")], {
      windowsHide: true, env: { ...process.env, ...env, FA_NINJA_SAGA_PORT: port, FA_NINJA_SAGA_DATA_DIR: dir,
        FA_ASSET_CDN_BASE_URL: "" },
    });
    try {
      const [message] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
      assert.ok(message.toString().includes(base));
      const health = await (await fetch(base + "/health")).json();
      assert.deepEqual(health.checks, { sqlite: "ok" });
      await check();
    } finally {
      if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    }
  }
  const player = randomUUID();
  const body = grant(player);
  const level = grant(player, { resourceKey: "level", characterId: "1", amount: 61 });
  try {
    await run(async () => {
      assert.equal((await fetch(base + "/launch")).status, 401);
      const save = await launch(base, signed(player, "cli-one"));
      const db = new DatabaseSync(join(dir, "adapter.sqlite"));
      try {
        db.prepare("INSERT INTO characters (user_id, fa_slot) VALUES (?, 1)").run(save.account_id);
      } finally {
        db.close();
      }
      assert.equal((await send(base, level)).afterBalance, 61);
      assert.equal((await send(base, body)).afterBalance, 3);
    });
    await run(async () => {
      const headers = signed(player, "cli-two");
      assert.equal((await launch(base, headers)).tokens, 3);
      const replay = await send(base, level);
      assert.deepEqual([replay.idempotentReplay, replay.beforeBalance, replay.afterBalance], [true, 1, 61]);
      assert.equal((await send(base, body)).idempotentReplay, true);
      assert.equal((await fetch(base + "/save/reset", {
        method: "POST", headers: { ...headers, "content-type": "application/json" }, body: '{"confirmed":true}',
      })).status, 200);
    });
    await run(async () => {
      assert.equal((await send(base, body)).idempotentReplay, true);
      assert.equal((await send(base, level)).idempotentReplay, true);
      assert.equal((await launch(base, signed(player, "cli-three"))).tokens, 0);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
