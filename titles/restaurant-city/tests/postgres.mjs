// Optional integration suite. Run from a built, patched upstream checkout
// against a disposable PostgreSQL database with the upstream schema applied.
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createStore } from "../adapter/store.mjs";
import { Forbidden } from "../adapter/social.mjs";

test("pinned Playfish responders isolate saves, hires, street visits, swaps and reset in PostgreSQL", async t => {
  assert.equal(process.env.FA_RC_TEST_DATABASE, "disposable");
  const require = createRequire(resolve("package.json"));
  const { prisma: db, databaseProvider } = require("./dist/db/client.js");
  assert.equal(databaseProvider, "PostgreSQL");
  t.after(() => db.$disconnect());
  const { writeString: str, readString, writeNetworkUid, writeVarint: uint } = require("./dist/rpc/codec.js");
  const { ensureLoginAccount } = require("./dist/db/profile-store.js");
  const { resetProfileToStarter } = require("./dist/moderation/snapshots.js");
  const { buildResponse } = require("./dist/rpc/index.js");
  const store = createStore({ db, ensureLoginAccount, resetProfileToStarter, buildResponse });
  const player = playerName => ({ playerName, playerId: randomUUID(), sessionId: randomUUID(), friendIds: [] });
  const a = player("Alice"), b = player("Bob"), c = player("Clara");
  const tab = await store.claim(a);
  const bob = await store.current(b, await store.claim(b));
  const clara = await store.current(c, await store.claim(c));
  const alice = await store.current(a, tab);
  a.friendIds.push(b.playerId);
  const uid = p => writeNetworkUid(2, p.networkUid, p.playfishUid);
  const profile = p => db.userProfile.findUniqueOrThrow({ where: { networkUid: p.networkUid } });
  let token = "";
  const rpc = (type, ...args) => store.rpc(a, tab, Buffer.concat([Buffer.from([0, type]), str(token), ...args]));
  [token] = readString(await rpc(1), 2);
  assert.ok(token);
  for (const type of [2, 4, 37, 38, 39]) {
    const args = type === 4 ? [Buffer.from([0, 2]), uid(bob), uid(clara)] : [uint(20)];
    const response = await rpc(type, ...args);
    assert.ok(response.includes(str(bob.networkUid)), "Bob missing from " + type);
    assert.ok(!response.includes(str(clara.networkUid)), "Clara leaked in " + type);
  }
  const save = chef => rpc(5, uid(clara), str("Alice Cafe"), Buffer.from([
    0, 0, 120, 0, 0, 0, 1, 0, 1, 1, 1, 17, 0, 0, 1,
  ]), uid(chef), Buffer.from([1, 1, 0]));
  await assert.rejects(save(clara), Forbidden);
  await save(bob);
  assert.equal((await profile(alice)).restaurantName, "Alice Cafe");
  assert.notEqual((await profile(clara)).restaurantName, "Alice Cafe");
  const userProfileId = (await profile(alice)).id;
  assert.equal(await db.employee.count({ where: { userProfileId, networkUid: bob.networkUid } }), 1);

  const swap = (p, secure = 0) => rpc(17, uid(p), str("4000013"), str("4000031"), Buffer.from([secure, 0, 0]));
  await assert.rejects(swap(clara), Forbidden);
  await assert.rejects(swap(clara, 1), Forbidden);
  await assert.rejects(rpc(43, uid(alice), uid(clara), uint(1)), Forbidden);
  await assert.rejects(rpc(36, uid(clara)), Forbidden);
  await assert.rejects(rpc(255, Buffer.from([0, 1, 36]), uint(uid(clara).length), uid(clara)), Forbidden);
  assert.equal((await swap(bob))[2], 0);
  await rpc(43, uid(alice), uid(bob), uint(1));
  await rpc(36, uid(bob));
  a.friendIds = [];
  await assert.rejects(swap(bob), Forbidden);
  assert.ok(!(await rpc(3)).includes(str(bob.networkUid)));
  const next = { ...a, sessionId: randomUUID() };
  const newTab = await store.claim(next);
  await assert.rejects(rpc(3), Forbidden);
  await assert.rejects(store.claim(a), Forbidden);
  await store.reset(next, newTab);
  await assert.rejects(store.current(next, newTab), Forbidden);
  assert.notEqual((await profile(alice)).restaurantName, "Alice Cafe");
  assert.equal((await profile(bob)).restaurantName, "Bob's Restaurant");
  assert.equal(await db.userProfile.count({ where: { networkUid: alice.networkUid } }), 1);
});
