import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import { createAdapter } from "../adapter/http.mjs";
import { createStore } from "../adapter/store.mjs";
import manifest from "../title.manifest.json" with { type: "json" };

const secret = "local-grant-test-only";
const alice = randomUUID(), bob = randomUUID();
const tab = "a".repeat(32);
const config = manifest.adminGrants;
const grant = (fields = {}) => ({
  grantId: randomUUID(), adminPlayerId: bob, targetPlayerId: alice, titleSlug: manifest.slug,
  resourceKey: "coins", amount: 7, itemId: null, characterId: null, reason: "Restore lost balance", ...fields,
});

// Substitute only the Prisma operations. Commit a snapshot only when the
// entire callback succeeds. postgres.mjs also exercises the actual SQL.
async function fixture(t) {
  function restaurant(id) {
    return { id, credits: 20, cashBalance: 250, playCount: 2, userLevel: 1,
      stacks: {}, floors: [3], employees: [4], recipes: [5], demandPoint: 120, gourmetPoint: 91 };
  }
  const session = accountId => ({
    accountId, account: { id: accountId, disabled: false }, csrfToken: tab, rpcSessionToken: "native",
    expiresAt: new Date(Date.now() + 60000),
  });
  const state = {
    saves: { [alice]: restaurant("facebook:1"), [bob]: restaurant("facebook:2") },
    sessions: { [alice]: session(alice), [bob]: session(bob) }, receipts: {},
  };
  const db = {
    account: {
      findUnique({ where }) {
        const row = state.sessions[where.id];
        const filter = where.sessions.some;
        return row && row.account.disabled === where.disabled && row.csrfToken === filter.csrfToken &&
          row.expiresAt > filter.expiresAt.gt ? row.account : null;
      },
      findMany: () => [],
    },
    async $transaction(callback) {
      const next = structuredClone(state);
      const byId = id => Object.values(next.saves).find(row => row.id === id);
      const result = await callback({
        $queryRaw(sql, id, item) {
          const query = sql.join("?");
          if (query.includes("pg_advisory_xact_lock")) return [];
          assert.match(query, /FOR UPDATE/);
          if (query.includes('"IngredientInventory"')) return [byId(id).stacks[item]];
          return [next.saves[id]];
        },
        arcadeGrant: {
          findUnique: ({ where }) => next.receipts[where.grantId],
          create({ data }) {
            if (state.failReceipt) throw Error("disk full");
            next.receipts[data.grantId] = data;
          },
        },
        session: { updateMany: ({ where, data }) => Object.assign(next.sessions[where.accountId], data) },
        userProfile: { update: ({ where, data }) => Object.assign(byId(where.id), data) },
        ingredientInventory: {
          upsert({ create, update }) {
            const stacks = byId(create.userProfileId).stacks;
            const prior = stacks[create.globalItemId];
            stacks[create.globalItemId] = prior ? { ...prior, ...update } : create;
          },
        },
      });
      Object.assign(state, next);
      return result;
    },
  };
  const store = createStore({ db, buildResponse: () => ({ response: Buffer.from("ok") }) });
  const server = createAdapter({ secret, store, files: new Map() });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  async function send(body, headers = signAdminGrantHeaders(body, secret), status = 200, code) {
    const res = await fetch(base + config.endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const result = InternalAdminGrantResponseSchema.parse(await res.json());
    assert.equal(res.status, status, JSON.stringify(result));
    assert.equal(result.code, code);
    return result;
  }
  const rpc = () => fetch(base + "/g/rpc/" + tab + "/cooking", {
    method: "POST", headers: signGatewayHeaders({ playerId: alice, playerName: "Alice", titleSlug: manifest.slug,
      sessionId: "old", playerRole: "Player", friendIds: [] }, secret),
  });
  return { send, state, rpc };
}

test("Admin Grant HMAC binds the actor, target, ID, title, amount, item and timestamp", async t => {
  const { send, state } = await fixture(t);
  const before = structuredClone(state);
  const body = grant(), signed = signAdminGrantHeaders(body, secret);
  await send(body, {}, 401, "UNAUTHORIZED");
  await send({ ...body, reason: "x".repeat(8200) }, signed, 413, "INVALID_REQUEST");
  await send(body, { ...signed, "X-FA-Signature": "bad" }, 401, "INVALID_SIGNATURE");
  for (const field of [{ amount: 8 }, { targetPlayerId: bob }, { itemId: "4000001" },
    { resourceKey: "playfish_cash" }, { characterId: "slot" }]) {
    await send({ ...body, ...field }, signed, 401, "INVALID_SIGNATURE");
  }
  for (const field of ["adminPlayerId", "grantId"]) {
    await send({ ...body, [field]: randomUUID() }, signed, 401, "HEADER_BODY_MISMATCH");
  }
  for (const delta of [-310, 310]) {
    const timestamp = Math.floor(Date.now() / 1000) + delta;
    await send(body, signAdminGrantHeaders({ ...body, timestamp }, secret), 401, "EXPIRED_TIMESTAMP");
  }
  await send(grant({ titleSlug: "farmville" }), undefined, 401, "TITLE_SLUG_MISMATCH");
  assert.deepEqual(state, before);
});

test("both currencies and every approved ingredient add only to the canonical restaurant", async t => {
  const { send, state } = await fixture(t);
  const expected = structuredClone(state.saves);
  const owner = expected[alice];
  for (const resource of config.resources) {
    if (resource.mode === "set") continue;
    for (const itemId of resource.allowedItemIds ?? [null]) {
      const body = grant({ resourceKey: resource.key, itemId, amount: resource.maxAmount });
      const result = await send(body);
      assert.equal(result.idempotentReplay, false);
      assert.equal(result.amountApplied, body.amount);
      assert.equal(result.afterBalance, result.beforeBalance + body.amount);
      if (itemId) {
        owner.stacks[itemId] = { id: owner.id + ":ingredient:" + itemId, userProfileId: owner.id,
          globalItemId: Number(itemId), number: body.amount, isLocked: true };
      } else owner[resource.key === "coins" ? "credits" : "cashBalance"] += body.amount;
      assert.deepEqual(await send(body), { ...result, idempotentReplay: true });
    }
  }
  assert.deepEqual(state.saves, expected);
  assert.equal(state.sessions[bob].csrfToken, tab);
  state.saves[alice].stacks[4000001].isLocked = false;
  const ingMax = config.resources.find(r => r.key === "ingredient").maxAmount;
  const more = await send(grant({ resourceKey: "ingredient", itemId: "4000001", amount: 1 }));
  assert.equal(more.beforeBalance, ingMax);
  assert.equal(more.afterBalance, ingMax + 1);
  assert.equal(state.saves[alice].stacks[4000001].isLocked, true);
});

test("Restaurant Level sets the level and gourmet threshold together and replays the original receipt", async t => {
  const { send, state, rpc } = await fixture(t);
  const level = config.resources.find(r => r.key === "level");
  assert.deepEqual([level.kind, level.mode, level.minAmount, level.maxAmount, level.maxTotalBalance],
    ["stat", "set", 1, 65, 65]);
  for (const key of ["xp", "userLevel", "gourmetPoint", "popularity"]) assert.ok(config.excludedFields.includes(key));
  assert.ok(!config.excludedFields.includes("level"));
  state.saves[alice].gourmetPoint = 0; // Fresh restaurant.
  const expected = structuredClone(state.saves);
  const upgrade = grant({ resourceKey: "level", amount: 65 });
  const receipt = await send(upgrade);
  assert.deepEqual([receipt.beforeBalance, receipt.afterBalance, receipt.amountApplied], [1, 65, 65]);
  assert.deepEqual(state.receipts[upgrade.grantId].result, receipt);
  assert.equal((await rpc()).status, 403);
  Object.assign(expected[alice], { userLevel: 65, gourmetPoint: 36_680_000 });
  assert.deepEqual(state.saves, expected);

  for (const [amount, gourmetPoint] of [[10, 80_000], [1, 500]]) {
    const result = await send(grant({ resourceKey: "level", amount }));
    assert.equal(result.beforeBalance, expected[alice].userLevel);
    assert.equal(result.afterBalance, amount);
    Object.assign(expected[alice], { userLevel: amount, gourmetPoint });
    assert.deepEqual(state.saves, expected);
  }
  const beforeReplay = structuredClone(state);
  assert.deepEqual(await send(upgrade), { ...receipt, idempotentReplay: true });
  await send({ ...upgrade, amount: 2 }, undefined, 409, "GRANT_ID_CONFLICT");
  assert.deepEqual(state, beforeReplay);
});

test("Restaurant Level rejects corrupt progression and rolls back both fields on receipt failure", async t => {
  const { send, state } = await fixture(t);
  const body = grant({ resourceKey: "level", amount: 20 });
  for (const [userLevel, gourmetPoint] of [[0, 0], [66, 40_000_000], [2.5, 900], [2, 699],
    [1, -1], [1, null], [1, 0.5], [1, 2147483648]]) {
    Object.assign(state.saves[alice], { userLevel, gourmetPoint });
    const before = structuredClone(state);
    await send(body, undefined, 409, "INVALID_BALANCE");
    assert.deepEqual(state, before);
  }
  Object.assign(state.saves[alice], { userLevel: 2, gourmetPoint: 710 });
  state.failReceipt = true;
  const before = structuredClone(state);
  t.mock.method(console, "error", () => {});
  await send(body, undefined, 503, "GRANT_UNAVAILABLE");
  assert.deepEqual(state, before);
});

test("invalid fields, missing saves, tutorial coins and unsafe totals leave saves and claims unchanged", async t => {
  const { send, state } = await fixture(t);
  async function reject(fields, status, code) {
    const before = structuredClone(state);
    await send(grant(fields), undefined, status, code);
    assert.deepEqual(state, before);
  }
  for (const resourceKey of manifest.adminGrants.excludedFields.concat("unrecognized")) {
    await reject({ resourceKey }, 400, "UNKNOWN_RESOURCE");
  }
  await reject({ xp: 100 }, 400, "INVALID_REQUEST");
  await reject({ targetPlayerId: randomUUID() }, 404, "GAME_SAVE_NOT_FOUND");
  await reject({ characterId: "slot" }, 400, "INVALID_CHARACTER_ID");
  await reject({ itemId: "4000001" }, 400, "INVALID_ITEM_ID");
  for (const itemId of [null, "", "4000000", "4000003", "4000061", "04000001", "4000001.0"]) {
    await reject({ resourceKey: "ingredient", itemId }, 400, "INVALID_ITEM_ID");
  }
  for (const r of config.resources) {
    const fields = { resourceKey: r.key, itemId: r.allowedItemIds?.[0] ?? null };
    for (const amount of [0, -1, 0.5, "1", r.maxAmount + 1, 2147483648]) {
      await reject({ ...fields, amount }, 400, "AMOUNT_OUT_OF_BOUNDS");
    }
    if (r.mode === "set") continue;
    const owner = state.saves[alice];
    if (fields.itemId) owner.stacks[fields.itemId] = { number: r.maxTotalBalance };
    else owner[r.key === "coins" ? "credits" : "cashBalance"] = r.maxTotalBalance;
    await reject(fields, 409, "BALANCE_CAP_EXCEEDED");
  }
  const save = state.saves[alice];
  save.credits = -1;
  await reject({}, 409, "INVALID_BALANCE");
  save.credits = 0;
  save.playCount = 1;
  await reject({}, 409, "TUTORIAL_ACTIVE");
  save.playCount = 2;
  save.userLevel = 0;
  await reject({}, 409, "TUTORIAL_ACTIVE");
});

test("receipt failure rolls back revocation and balance, concurrent retries credit once and fence stale RPC", async t => {
  const { send, state, rpc } = await fixture(t);
  const body = grant();
  state.failReceipt = true;
  const before = structuredClone(state);
  const log = t.mock.method(console, "error", () => {});
  await send(body, undefined, 503, "GRANT_UNAVAILABLE");
  assert.equal(log.mock.callCount(), 1);
  log.mock.restore();
  assert.deepEqual(state, before);
  assert.equal((await rpc()).status, 200);
  state.failReceipt = false;
  const results = await Promise.all([send(body), send(body)]);
  assert.equal(results.filter(r => !r.idempotentReplay).length, 1);
  assert.equal(state.saves[alice].credits, 27);
  assert.equal(state.sessions[alice].rpcSessionToken, "");
  assert.equal((await rpc()).status, 403);
  state.sessions[alice] = before.sessions[alice];
  assert.equal((await send(body)).idempotentReplay, true);
  assert.equal((await rpc()).status, 200);
  for (const conflicting of [{ amount: 2 }, { targetPlayerId: bob }, { adminPlayerId: alice }]) {
    await send({ ...body, ...conflicting }, undefined, 409, "GRANT_ID_CONFLICT");
  }
  assert.equal(state.saves[bob].credits, 20);
});
