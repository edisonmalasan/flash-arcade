import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { AdapterHealthResponseSchema } from "../../../packages/shared/dist/index.js";
import { createAdapter } from "../adapter/http.mjs";
import { checkAssets } from "../adapter/assets.mjs";
import { createStore, restaurantQueue } from "../adapter/store.mjs";
import { Forbidden } from "../adapter/social.mjs";

const secret = "test-only-gateway-secret";
const alice = { playerId: "a", sessionId: "one", playerName: "Alice" };
const bob = { playerId: "b", sessionId: "two", playerName: "Bob" };
const login = "/__api/game/claim";
function sign(actor = alice) {
  return signGatewayHeaders({
    titleSlug: "restaurant-city", playerRole: "Player", friendIds: [], ...actor,
  }, secret);
}

// Use the production store and HTTP server. Substitute only the Prisma driver
// and the upstream binary dispatcher. postgres.mjs exercises both real ones.
async function fixture(t) {
  const accounts = new Map(), sessions = new Map(), saves = new Map();
  const state = { dbUp: true, assetsUp: true };
  const db = {
    $queryRaw() { if (!state.dbUp) throw Error("offline"); },
    $transaction: run => run(db),
    account: {
      findUnique({ where }) {
        const account = accounts.get(where.id);
        const filter = where.sessions.some;
        const session = sessions.get(filter.id);
        return account && account.disabled === where.disabled && session?.accountId === where.id &&
          session.csrfToken === filter.csrfToken && session.expiresAt > filter.expiresAt.gt ? account : null;
      },
      upsert({ where, create }) {
        if (!accounts.has(where.id)) accounts.set(where.id, { ...create, disabled: false });
        return accounts.get(where.id);
      },
      findMany({ where }) {
        return [...accounts.values()].filter(a => where.id.in.includes(a.id) && !a.disabled);
      },
    },
    session: {
      findUnique({ where }) {
        const row = sessions.get(where.id);
        return row && { ...row, account: accounts.get(row.accountId) };
      },
      upsert({ where, update, create }) {
        sessions.set(where.id, sessions.has(where.id) ? { ...sessions.get(where.id), ...update } : create);
      },
      updateMany({ where, data }) {
        for (const row of sessions.values()) {
          if (row.accountId === where.accountId && row.expiresAt > where.expiresAt.gt) Object.assign(row, data);
        }
      },
      deleteMany({ where }) {
        for (const row of sessions.values()) {
          if (row.accountId === where.accountId && +row.expiresAt === +where.expiresAt &&
              row.lastSeenAt < where.lastSeenAt.lt) sessions.delete(row.id);
        }
      },
    },
  };
  const store = createStore({
    db, npcs: ["1001"],
    latestStoredImage: uid => ({ data: Buffer.from(uid) }),
    encodeArgbPng: data => data,
    ensureLoginAccount({ networkUid }) {
      if (!saves.has(networkUid)) saves.set(networkUid, "starter");
    },
    resetProfileToStarter(uid, account) {
      saves.set(uid, "starter");
      sessions.get(account.sessionId).expiresAt = new Date(0);
    },
    buildResponse(body, account) {
      state.last = account;
      if (body.length) saves.set(account.networkUid, body.toString());
      return { response: Buffer.from(saves.get(account.networkUid)) };
    },
  });
  const server = createAdapter({
    secret, store, files: new Map(),
    checkAssets: () => state.assetsUp ? undefined : checkAssets("missing", "https://cdn.example"),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const request = (path, headers = {}, method = "GET", body) =>
    fetch("http://127.0.0.1:" + server.address().port + path, { method, headers, body });
  async function claim(actor) {
    const result = await request(login, { ...sign(actor), "X-RC-Claim": "1" }, "POST");
    assert.equal(result.status, 200);
    return (await result.json()).tab;
  }
  const rpc = (actor, tab, body, path = "rpc") =>
    request("/g/" + path + "/" + tab + "/cooking", sign(actor), "POST", body);
  return { state, accounts, sessions, saves, request, claim, rpc };
}

test("all game surfaces reject missing, stale, future, wrong-title and tampered headers", async t => {
  const { request } = await fixture(t);
  const now = Math.floor(Date.now() / 1000);
  for (const path of ["/game.html", login, "/g/rpc/", "/g/billing/", "/g/fbfeed/", "/__api/game/reset"]) {
    for (const headers of [{}, sign({ ...alice, timestamp: now - 301 }), sign({ ...alice, timestamp: now + 360 }),
      sign({ ...alice, titleSlug: "pet-society" }), { ...sign(), "X-FA-Friend-Ids": "b" },
      { ...sign(), "X-FA-Player-Id": "b" }, { ...sign(), "X-FA-Session-Id": "two" }]) {
      assert.equal((await request(path, headers, path === "/game.html" ? "GET" : "POST")).status, 401);
    }
  }
});

test("spoofed account, cookies and request fields never select the restaurant, reset is owner-only", async t => {
  const { request, accounts, saves, claim, rpc } = await fixture(t);
  const b = await claim(bob);
  const uid = accounts.get("b").networkUid;
  const headers = { ...sign(), Cookie: "rc_session=two", "X-RC-Claim": "1" };
  delete headers["X-FA-Friend-Ids"];
  const query = "?account=" + uid + "&USERID=b&user_key=two";
  const page = await request("/game.html" + query, headers);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /rc_session|account=|discord/i);
  const a = (await (await request(login + query, headers, "POST", '{"account":"b"}')).json()).tab;
  await rpc(bob, b, "Bob Cafe");
  await request("/g/rpc/" + a + "/cooking" + query, headers, "POST", "Alice Cafe");
  assert.equal(await (await rpc(bob, b)).text(), "Bob Cafe");
  assert.equal(await (await rpc(alice, a)).text(), "Alice Cafe");
  assert.equal((await rpc(alice, b)).status, 403);
  const reset = tab => request("/__api/game/reset" + query,
    { ...headers, "X-RC-Tab": tab, "X-RC-Confirm": "RESET" }, "POST");
  assert.equal((await reset(b)).status, 403);
  assert.equal((await request("/__api/game/reset", headers, "POST")).status, 403);
  assert.equal((await reset(a)).status, 200);
  assert.equal((await rpc(alice, a, "stale")).status, 403);
  const next = { ...alice, sessionId: "next" };
  assert.equal(await (await rpc(next, await claim(next))).text(), "starter");
  assert.equal(saves.get(uid), "Bob Cafe");
  assert.equal(saves.size, 2);
});

test("new tab and new Title Session supersede earlier claims on all binary routes", async t => {
  const { request, claim, rpc } = await fixture(t);
  const first = await claim(alice), second = await claim(alice);
  assert.notEqual(first, second);
  assert.equal((await rpc(alice, first)).status, 403);
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": second })).status, 200);
  const next = { ...alice, sessionId: "new" };
  const third = await claim(next);
  for (const route of ["rpc", "fbfeed", "billing"]) {
    assert.equal((await rpc(alice, second, "", route)).status, 403);
    assert.equal((await rpc(next, second, "", route)).status, 403);
    assert.equal((await rpc(next, third, "", route)).status, 200);
  }
  assert.equal((await request(login, { ...sign(), "X-RC-Claim": "1" }, "POST")).status, 403);
});

test("Friend projection restricts visits, both swap modes, garden targets and chef changes, including after removal", async t => {
  const { state, claim, rpc, accounts, request } = await fixture(t);
  const tab = await claim(alice);
  await claim(bob);
  await claim({ ...alice, playerId: "c", sessionId: "third" });
  await rpc({ ...alice, friendIds: ["b", "a", "unknown"] }, tab);
  const { arcade } = state.last;
  const b = accounts.get("b"), c = accounts.get("c");
  const photo = "/__api/profile-image/" + b.networkUid + "/1.png";
  assert.equal((await request(photo, sign())).status, 403);
  assert.equal((await request(photo, sign({ ...alice, friendIds: ["b"] }))).status, 200);
  assert.deepEqual([...arcade.allowed], [b.networkUid, "1001"]);
  const audit = id => ({ employeeChanges: [{ id }], visitedFriends: [id], upsertOwnedItems: [{ employee: id }] });
  for (const allowed of [b, { networkUid: "1001", playfishUid: 1001 }]) {
    arcade.check(allowed);
    arcade.checkSave(audit(allowed));
  }
  assert.throws(() => arcade.check(c), Forbidden);
  assert.throws(() => arcade.check({ ...b, playfishUid: c.playfishUid }), Forbidden);
  assert.throws(() => arcade.checkSave(audit(c)), Forbidden);
  const visit = arcade.visibleProfile({ ...b, employees: [b, c], ownedItems: [], visits: [c],
    ingredients: [{ isLocked: true }], inventoryItems: [1], credits: 300 });
  assert.deepEqual(visit.employees, [b]);
  assert.deepEqual([visit.credits, visit.visits, visit.inventoryItems, visit.ingredients], [0, [], [], []]);
  await rpc(alice, tab);
  assert.throws(() => state.last.arcade.check(b), Forbidden);
  assert.deepEqual([...state.last.arcade.allowed], ["1001"]);
});

test("PIN, Discord, admin, impersonation and save imports have no mounted handlers", async t => {
  const { request } = await fixture(t);
  for (const path of ["/login", "/signup", "/__api/login", "/__api/signup", "/__api/account",
    "/auth/discord", "/__api/discord/complete", "/admin", "/__api/admin/impersonate",
    "/__api/save/import", "/import", "/new.html"]) {
    for (const method of ["GET", "POST"]) assert.equal((await request(path, sign(), method)).status, 404);
  }
});

test("internal health reports storage and asset failures independently", async t => {
  const { request, state } = await fixture(t);
  for (const [dbUp, assetsUp] of [[true, true], [false, true], [true, false]]) {
    Object.assign(state, { dbUp, assetsUp });
    const response = await request("/health");
    const body = AdapterHealthResponseSchema.parse(await response.json());
    assert.equal(response.status, dbUp && assetsUp ? 200 : 503);
    assert.equal(body.status, dbUp && assetsUp ? "ok" : "degraded");
    assert.deepEqual(body.checks, { storage: dbUp ? "ok" : "error", assets: assetsUp ? "ok" : "error" });
  }
});

test("combined session lookup rejects expired tabs, disabled accounts, and revoked sessions", async t => {
  const { accounts, sessions, request, claim, rpc } = await fixture(t);
  const tab = await claim(alice);
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": tab })).status, 200);
  assert.equal((await request(login, sign())).status, 403);
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": "" })).status, 403);
  const [session] = sessions.values();
  const originalExpiry = session.expiresAt;

  // Disabled account must fail even with a live, unexpired session tab.
  accounts.get("a").disabled = true;
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": tab })).status, 403);
  assert.equal((await rpc(alice, tab)).status, 403);
  assert.equal((await request("/__api/game/reset", { ...sign(), "X-RC-Tab": tab, "X-RC-Confirm": "RESET" }, "POST")).status, 403);
  accounts.get("a").disabled = false;
  assert.equal((await rpc(alice, tab)).status, 200);

  // Naturally expired tab (past Date.now(), not just epoch 0) must fail.
  session.expiresAt = new Date(Date.now() - 1000);
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": tab })).status, 403);
  assert.equal((await rpc(alice, tab)).status, 403);
  assert.equal((await request("/__api/game/reset", { ...sign(), "X-RC-Tab": tab, "X-RC-Confirm": "RESET" }, "POST")).status, 403);

  // Revoked session (epoch 0) must fail even if re-checking exact tab.
  session.expiresAt = originalExpiry;
  assert.equal((await rpc(alice, tab)).status, 200);
  session.expiresAt = new Date(0);
  assert.equal((await request(login, { ...sign(), "X-RC-Tab": tab })).status, 403);
  assert.equal((await rpc(alice, tab)).status, 403);
  assert.equal((await request("/__api/game/reset", { ...sign(), "X-RC-Tab": tab, "X-RC-Confirm": "RESET" }, "POST")).status, 403);
});

test("overlapping restaurant operations wait through failures while unrelated work proceeds", async () => {
  const queue = restaurantQueue();
  const events = [];
  const gate = Promise.withResolvers();
  const first = queue(["a", "b"], async () => { await gate.promise; throw new Forbidden(); });
  const second = queue(["b", "a"], () => events.push("second"));
  await queue(["c"], () => events.push("independent"));
  assert.deepEqual(events, ["independent"]);
  gate.resolve();
  await assert.rejects(first, Forbidden);
  await second;
  assert.deepEqual(events, ["independent", "second"]);
});
