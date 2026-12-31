import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { AdapterHealthResponseSchema, AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { createAdapter } from "../adapter/arcade.mjs";
import { areFriends, getFriendIds } from "../adapter/policy.mjs";
import { slug, tokenKey } from "../adapter/session.mjs";

const env = {
  FA_GATEWAY_HMAC_SECRET: "gateway-test", SECRET_KEY: "game-test",
  FA_ASSET_CDN_BASE_URL: "https://cdn.test/", BASE_URL: "https://backyard-monsters.play.test",
};
const alice = { playerId: "alice", sessionId: "private-title-session", playerName: "Alice",
  titleSlug: slug, playerRole: "Player", friendIds: ["bob"] };
const signed = (changes = {}) => signGatewayHeaders({ ...alice, ...changes }, env.FA_GATEWAY_HMAC_SECRET);
const bearer = token => ({ authorization: "Bearer " + token });
const yard = userid => ({ userid, saveuserid: userid, type: "main", baseid: String(1000 + userid),
  basesaveid: userid, credits: 17, attackid: 0 });

function fixture() {
  const keys = new Map();
  const redis = {
    get: key => keys.get(key), del: key => keys.delete(key),
    setex: (key, ttl, value) => { assert.ok(ttl > 0); keys.set(key, value); },
    ping: async () => "PONG",
  };
  const players = new Map(["alice", "bob", "eve"].map((name, index) =>
    [name, { userid: index + 1, save: yard(index + 1) }]));
  const rows = () => [...players.values()].map(p => p.save);
  const db = {
    ping: async () => {},
    transaction: (id, run) => run({
      player: () => players.get(id.playerId),
      closeChat() {},
      friends: ids => ids.map(name => players.get(name)?.userid).filter(Boolean),
      byBaseId: key => rows().find(row => row.baseid === key),
      bySaveId: key => rows().find(row => row.basesaveid === key),
      attackAllowed: () => false,
      reset: user => { user.save = { ...yard(user.userid), baseid: "2000", basesaveid: 42 }; },
    }),
  };
  const adapter = createAdapter(db, redis, env);
  async function request(path, { headers = signed(), token, body, query = {}, next } = {}) {
    const ctx = {
      path, headers: { ...headers, ...(token && bearer(token)) }, status: 200, query,
      method: body ? "POST" : "GET", request: { body }, state: {},
      is: type => type === "application/json", responseHeaders: {},
      set(name, value) { this.responseHeaders[name] = value; },
      redirect(target) { this.status = 302; this.location = target; },
    };
    await adapter.gate(ctx, () => adapter.bind(ctx, () => {
      if (!next) assert.fail("Unexpected dispatch to native controller");
      return next(ctx);
    }));
    return ctx;
  }
  async function launch(changes) {
    const ctx = await request("/launch", { headers: signed(changes) });
    assert.equal(ctx.status, 200);
    return ctx.body;
  }
  return { db, keys, players, redis, adapter, request, launch };
}

test("launch, API and chat reject missing, stale, future, wrong-Title and altered headers", async () => {
  const { request, launch, adapter } = fixture();
  const { token } = await launch();
  const now = Math.floor(Date.now() / 1000);
  for (const headers of [{}, signed({ timestamp: now - 305 }), signed({ timestamp: now + 305 }),
    signed({ titleSlug: "social-wars" }), { ...signed(), "X-FA-Player-Id": "eve" },
    { ...signed(), "X-FA-Friend-Ids": "" }, { ...signed(), "X-FA-Session-Id": "other" }]) {
    for (const path of ["/launch", "/base/save", "/api/v1/player/getinfo"]) {
      assert.equal((await request(path, { headers, token })).status, 401);
    }
    const upgrade = new Request(env.BASE_URL + "/chat", { headers: { ...headers, ...bearer(token) } });
    assert.equal((await adapter.upgrade(upgrade, {})).status, 401);
  }
});

test("projector JWT binds the Player and Redis session, supersedes older launches", async () => {
  const { launch, request, keys } = fixture();
  const { token, serverUrl, loaderUrl, language } = await launch();
  assert.equal(serverUrl, env.BASE_URL);
  assert.equal(loaderUrl, "https://cdn.test/backyard-monsters/gameloader.swf");
  assert.equal(language, "en");
  const [header, payload, mac] = token.split(".");
  assert.equal(mac, createHmac("sha256", env.SECRET_KEY).update(header + "." + payload).digest("base64url"));
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.user.playerId, "alice");
  assert.equal(claims.user.sessionType, "game");
  assert.notEqual(claims.user.sessionId, alice.sessionId);
  assert.equal(keys.get("user-token:game:alice:private-title-session"), token);
  assert.equal((await request("/init", { token: token + "x" })).status, 401);
  const next = await launch({ sessionId: "new" });
  assert.equal(keys.has(tokenKey(alice)), false);
  assert.equal((await request("/init", { token })).status, 401);
  assert.equal((await request("/launch")).status, 401);
  assert.equal((await request("/init", { token: next.token })).status, 401);
  assert.equal((await request("/init", { headers: signed({ sessionId: "new" }), token: next.token,
    next: ctx => assert.equal(ctx.authUser.userid, 1) })).status, 200);
});

test("getinfo and game inputs cannot select an account or supply credentials", async () => {
  const { launch, request } = fixture();
  const { token } = await launch();
  const spoof = { userid: "3", USERID: "2", email: "bob", token: "x", user_key: "x",
    session_id: "other", password: "p", discord_id: "d", nested: { uid: 2, keep: true } };
  await request("/api/v1/player/getinfo", { token, body: spoof, query: spoof,
    headers: { ...signed(), cookie: "session_id=other" }, next(ctx) {
      assert.equal(ctx.authUser.userid, 1);
      assert.equal(ctx.state.gameToken, token);
      assert.deepEqual(ctx.query, { nested: { keep: true } });
      assert.deepEqual(ctx.request.body, { userid: "1", nested: { keep: true } });
      assert.equal(ctx.headers.cookie, undefined);
      assert.equal(ctx.headers.authorization, undefined);
    } });
});

test("foreign builds, saves, migrations and transfers fail even during another attack", async () => {
  const { launch, request, players } = fixture();
  const { token } = await launch();
  const bob = players.get("bob").save;
  bob.attackid = 123;
  for (const path of ["/base/load", "/base/updatesaved", "/base/save", "/api/v1/bm/base/save",
    "/base/saveupdate", "/base/migrate", "/worldmapv2/takeoverCell", "/worldmapv2/transferassets"]) {
    const body = { ...bob, type: "build", frombaseid: "1002", tobaseid: "1003" };
    assert.equal((await request(path, { token, body })).status, 403, path);
  }
  assert.equal((await request("/base/save", { token, body: { baseid: "1001", basesaveid: "2" } })).status, 403);
  assert.equal((await request("/base/save", { token, body: { baseid: "1002", basesaveid: "2junk" } })).status, 403);
  assert.equal((await request("/base/load", { token, body: { type: "view", baseid: "1003" } })).status, 403);
});

test("one canonical yard persists across launches and explicit reset rotates the token", async () => {
  const { launch, request, players } = fixture();
  const { token } = await launch();
  const original = players.get("alice").save;
  await request("/base/save", { token, body: { ...original, outposts: ["1002"] }, next(ctx) {
    assert.equal(ctx.request.body.outposts, undefined);
    ctx.authUser.save.credits = 31;
  } });
  const again = await launch();
  assert.equal(players.get("alice").save.credits, 31);
  assert.equal((await request("/save/reset", { token: again.token, body: {} })).status, 403);
  const reset = await request("/save/reset", { token: again.token, body: { confirm: "RESET", userid: "2" } });
  assert.notEqual(reset.body.token, again.token);
  assert.equal((await request("/base/load", { token: again.token })).status, 401);
  assert.notEqual(players.get("alice").save.baseid, original.baseid);
  assert.deepEqual(players.get("bob").save, yard(2));
});

test("Friends limit Neighbors, read-only visits and gift targets while NPCs remain", async () => {
  const { launch, request } = fixture();
  const { token } = await launch();
  const path = "/api/v1/gifts/send";
  for (const recipients of [[3], [2, 3], [1]]) {
    assert.equal((await request(path, { token, body: { recipients } })).status, 403);
  }
  for (const recipients of [[2], "all"]) {
    await request(path, { token, body: { recipients }, next: async () => {
      assert.equal(await areFriends(1, 2), true);
      assert.deepEqual([...await getFriendIds(1, [2, 3])], [2]);
    } });
  }
  const list = await request("/api/v1/bm/neighbours/get", { token, body: {}, next(ctx) {
    ctx.body = { bases: [{ userid: 0 }, { userid: 2 }, { userid: 3 }] };
  } });
  assert.deepEqual(list.body.bases, [{ userid: 0 }, { userid: 2 }]);
  const view = await request("/base/load", { token, body: { type: "view", baseid: "1002" },
    next(ctx) { ctx.body = { error: 0, ...yard(2), inventory: {}, stats: {} }; } });
  assert.equal(view.body.userid, 2);
  for (const key of ["credits", "inventory", "stats"]) assert.equal(view.body[key], undefined);
  for (const missing of [true, false]) {
    const headers = signed({ friendIds: [] });
    if (missing) delete headers["X-FA-Friend-Ids"];
    await request("/api/v1/friends", { token, headers, next: async () => assert.equal((await getFriendIds(1)).size, 0) });
    assert.equal((await request(path, { token, headers, body: { recipients: [2] } })).status, 403);
  }
});

test("WebSocket handshake and chat auth frame bind to the same live Player", async () => {
  const { launch, adapter } = fixture();
  const { token } = await launch();
  const headers = { ...signed(), ...bearer(token) };
  const socket = { close(code) { this.closed = code; } };
  const server = { upgrade(_, { data }) { socket.data = data; return true; } };
  await adapter.upgrade(new Request(env.BASE_URL + "/chat", { headers }), server);
  assert.equal(socket.data.player.userid, 1);
  const frame = userId => JSON.stringify({ type: "auth", userId });
  await adapter.chatMessage(socket, frame(1), () => { socket.dispatched = true; });
  assert.equal(socket.dispatched, true);
  await adapter.chatMessage(socket, frame(2), assert.fail);
  assert.equal(socket.closed, 1008);
  await launch({ sessionId: "new" });
  const stale = new Request(env.BASE_URL + "/chat", { headers });
  assert.equal((await adapter.upgrade(stale, server)).status, 401);
});

test("only authenticated asset redirects can be cached", async () => {
  const { request } = fixture();
  for (const path of ["/assets/icon.png", "/gamestage/en.xml", "/gameloader.swf", "/bymr-4be7fb2.swf"]) {
    const ctx = await request(path);
    assert.equal(ctx.status, 302);
    assert.equal(ctx.location, "https://cdn.test/backyard-monsters" + path);
    assert.match(ctx.responseHeaders["Cache-Control"], /private, max-age=300/);
    const denied = await request(path, { headers: {} });
    assert.equal(denied.status, 401);
    assert.match(denied.responseHeaders["Cache-Control"], /no-store/);
  }
  for (const path of ["/launch", "/health", "/base/load", "/base/save", "/api/v1/player/getinfo", "/_fa/internal"]) {
    assert.match((await request(path)).responseHeaders["Cache-Control"], /no-store/);
  }
});

test("chat checks both Redis keys on each frame and rejects a replaced session", async () => {
  const { adapter, launch, redis, keys } = fixture();
  const { token } = await launch();
  const headers = { ...signed(), ...bearer(token) };
  const socket = { close(code) { this.closed = code; } };
  let reads = 0;
  redis.send = (command, names) => {
    assert.equal(command, "MGET");
    assert.equal(names.length, 2);
    reads++;
    return names.map(key => keys.get(key));
  };
  await adapter.upgrade(new Request(env.BASE_URL + "/chat", { headers }), {
    upgrade(_, { data }) { socket.data = data; return true; },
  });
  await adapter.chatMessage(socket, '{"type":"ping"}', () => {});
  keys.set("fa:active:alice", "replacement");
  await adapter.chatMessage(socket, '{"type":"ping"}', assert.fail);
  assert.equal(socket.closed, 1008);
  assert.equal(reads, 3);
});

test("health matches the shared schema and fails closed for either dependency", async () => {
  for (const failure of ["none", "postgresql", "redis"]) {
    const { request, db, redis } = fixture();
    if (failure === "postgresql") db.ping = async () => { throw new Error("disk"); };
    if (failure === "redis") redis.ping = async () => "unavailable";
    const ctx = await request("/health", { headers: {} });
    const result = AdapterHealthResponseSchema.parse(ctx.body);
    assert.equal(ctx.status, failure === "none" ? 200 : 503);
    assert.equal(result.status, failure === "none" ? "ok" : "degraded");
    if (failure !== "none") assert.equal(result.checks[failure], "error");
  }
});

test("external assets are declared and no prohibited binaries or public ports ship", () => {
  const root = new URL("../", import.meta.url);
  const read = name => readFileSync(new URL(name, root), "utf8");
  const { assets } = AssetManifestSchema.parse(JSON.parse(read("assets.manifest.json")));
  assert.deepEqual(assets.map(a => a.kind), ["swf", "swf", "data-pack", "runtime", "runtime"]);
  assert.ok(assets.every(a => a.sourceUrl.startsWith("${FA_ASSET_CDN_BASE_URL}/")));
  assert.doesNotMatch(read("docker-compose.title.yml"), /^\s*ports\s*:/m);
  const forbidden = /\.(swf|warc(\.gz)?|exe|dll|msi|apk|air)$/i;
  assert.deepEqual(readdirSync(root, { recursive: true }).filter(name => forbidden.test(name)), []);
});
