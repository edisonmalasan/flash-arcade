import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { Script } from "node:vm";
import { AdapterHealthResponseSchema, AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { parseRunnerArgs, rewriteFacebookShimRequest } from "../../../apps/launcher/runners/ppapi-kiosk/src/security.mjs";
import { build, pin } from "../patches/build.mjs";
import { loadEmulator } from "../adapter/game.mjs";
import { createAdapter } from "../adapter/server.mjs";

const secret = "test-only-secret";
const slug = "millionaire-city";
const domain = "arcade.test";
const origin = "https://millionaire-city.play.arcade.test";
const cdn = "https://cdn.arcade.test/preservation/";
const alice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const bob = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const temp = mkdtempSync(join(tmpdir(), "mc-test-"));
const assetRoot = join(temp, "assets");
const engine = join(temp, "emulator");
const data = "/mcity/0.501/Datas/";
let game;

before(async () => {
  // Non-game text fixtures outside the worktree. The command service itself is real.
  mkdirSync(join(assetRoot, data, "rules"), { recursive: true });
  mkdirSync(join(assetRoot, "client"));
  writeFileSync(join(assetRoot, data, "rules/fbcredits.xml"),
    '<Definition item_id="test" gold="5" freeGold="1"/>');
  for (const path of ["client/Dollars.private.swf", data + "splash.swf",
    ...["settings", "itemDefinitions", "TutorialHQPositions"].map(f => data + "rules/" + f + ".xml")]) {
    writeFileSync(join(assetRoot, path), "<fixture/>");
  }
  process.env.FA_MCITY_ASSETS = assetRoot;
  build(engine);
  game = await loadEmulator(engine);
});
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 4 }));

function signed(playerId = alice, overrides = {}) {
  return signGatewayHeaders({
    playerId, playerName: playerId === alice ? "Alice" : "Bob", playerRole: "Player",
    titleSlug: slug, sessionId: "session-" + playerId, friendIds: [], ...overrides,
  }, secret);
}

async function start(t, options = {}) {
  const dbPath = join(mkdtempSync(join(temp, "save-")), "city.sqlite");
  const server = createAdapter({ game, secret, domain, cdn, assetRoot, dbPath, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(async () => { if (server.listening) await close(); });
  const url = "http://127.0.0.1:" + server.address().port;
  const request = (path, headers = {}, body) => fetch(url + path, { headers, body, method: body ? "POST" : "GET" });
  const post = (path, body, id = alice) => request(path, {
    ...signed(id), "content-type": "application/json",
  }, JSON.stringify(body));
  const batch = async (id, ...entries) => {
    const res = await post("/Game", { cmd: "cmdList", data: { _cmdList: entries, _msgCount: 7 } }, id);
    const result = await envelope(res);
    assert.equal(result._msgCount, 7);
    return result;
  };
  const profile = async (id, targetUserId = 1) =>
    game.getUniverseProfile((await batch(id, world(targetUserId))).list[0]._dat);
  return { request, post, batch, profile, close, dbPath };
}

const world = targetUserId => ({ _cmd: "get_world", _dat: { targetUserId } });
const rename = value => ({ _cmd: "update_profile", _dat: { action: "city_name", value } });

async function envelope(res) {
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/xml/);
  const xml = await res.text();
  const [, commands] = xml.match(/<commands><!\[CDATA\[([\s\S]+)\]\]><\/commands>/);
  let chk = 317;
  for (let i = 0; i < commands.length; i++) chk = (23 * chk + commands.charCodeAt(i)) | 0;
  assert.ok(xml.includes("<chk>" + chk + "</chk>"));
  return JSON.parse(commands);
}

test("gateway rejects unsigned, expired, future, wrong-Title and tampered requests before parsing", async t => {
  const { request } = await start(t);
  const now = Math.floor(Date.now() / 1000);
  for (const path of ["/launcher", "/Game", "/_fb_shim/graph.facebook.com/me",
    "/_fb_shim/api.facebook.com/method/users.getInfo", "/_fa/reset", "/client/Dollars.private.swf"]) {
    for (const headers of [{}, signed(alice, { timestamp: now - 301 }), signed(alice, { timestamp: now + 600 }),
      signed(alice, { titleSlug: "social-wars" }), { ...signed(), "X-FA-Player-Id": bob },
      { ...signed(), "X-FA-Signature": "00" }, { ...signed(), "X-FA-Friend-Ids": bob }]) {
      const res = await request(path, headers, ["/Game", "/_fa/reset"].includes(path) ? "{" : undefined);
      assert.ok([401, 403].includes(res.status), path);
    }
  }
  const empty = signed();
  assert.equal((await request("/launcher", empty)).status, 200);
  delete empty["X-FA-Friend-Ids"];
  assert.equal((await request("/launcher", empty)).status, 200);
  delete empty["X-FA-Session-Id"];
  assert.equal((await request("/launcher", empty)).status, 401);
});

test("launcher uses configured origins, escaped Player identity and same-origin 0.501 client", async t => {
  const { request, batch } = await start(t);
  await batch(alice, rename("</script><script>bad()"));
  const res = await request("/launcher?uid=evil&token=evil&oauth_token=evil&server=evil",
    { ...signed(), "X-Forwarded-Host": "evil", cookie: "uid=evil" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /evil|127\.0\.0\.1|3180[45]|\/local\/|<script>bad/);
  assert.ok(html.includes("Alice") && html.includes(cdn + slug + data));
  for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js);
  assert.match(html, /function flashRequest_Received/);
  assert.match(html, /Reset Game Save/);
  const vars = new URLSearchParams(html.match(/name="FlashVars" value="([^"]+)"/)[1]);
  for (const key of ["uid", "token", "oauth_token", "wcrm_user"]) assert.equal(vars.get(key), alice);
  for (const key of ["server", "wcrm_server", "bartUrl", "fed_url"]) assert.equal(vars.get(key), origin);
  assert.equal(vars.get("data"), origin + data);
  assert.equal(vars.get("game_version"), "0.501");
  assert.ok(html.includes('data="/client/Dollars.private.swf"'));
  const swf = await request("/client/Dollars.private.swf", signed());
  assert.equal(swf.headers.get("content-type"), "application/x-shockwave-flash");
  assert.equal(await swf.text(), "<fixture/>");
  assert.equal(await (await request(data + "rules/ITEMdefinitions.xml", signed())).text(), "<fixture/>");
  assert.equal((await request(data + "..%2f..%2f..%2fsaves.sqlite", signed())).status, 404);
});

test("form login and nested commands discard hostile identity fields, URL parameters and cookies", async t => {
  const { request, profile } = await start(t);
  const spoof = { uid: bob, token: bob, oauth_token: bob, USERID: bob, user_key: bob, userName: "Mallory" };
  const form = body => request("/Game?uid=" + bob + "&oauth_token=bad", {
    ...signed(), cookie: "uid=" + bob + "; token=bad",
  }, new URLSearchParams({ ...spoof, ...body }));
  const login = (await envelope(await form({ cmd: "login" }))).list[0];
  assert.equal(login._cmd, "logOK");
  assert.equal(login._dat.userExtId, alice);
  assert.equal(login._dat.token, alice);
  assert.equal(login._dat.advisorId, "100,101");
  const entry = rename("Own city");
  Object.assign(entry._dat, spoof, { nested: [spoof] });
  const response = await envelope(await form({ cmd: "cmdList", data: JSON.stringify({ _cmdList: [entry] }) }));
  assert.doesNotMatch(JSON.stringify(response), /bbbbbbbb|Mallory/);
  const own = await profile(alice);
  assert.equal(own.extId, alice);
  assert.equal(own.cityname, "Own city");
  assert.equal(own.userName, "Alice");
  assert.notEqual((await profile(bob)).cityname, "Own city");
});

test("offline rewards and mail flags are scoped to the signed Player", async t => {
  const { post, profile, request } = await start(t);
  const payment = await envelope(await post("/Game?uid=" + bob, {
    cmd: "payments", uid: bob, token: bob, data: { type: "gold", sku: "test", uid: bob },
  }));
  assert.equal(payment.list[0]._dat.awardedGold, "6");
  assert.equal((await profile(alice)).DCCash, "6");
  assert.equal((await profile(bob)).DCCash, "0");
  assert.equal((await request("/registration/register?uid=" + bob, signed())).status, 200);
  assert.equal(await (await request(data + "userData/checkMail.html", signed())).text(), "1");
  assert.equal(await (await request("/registration/isconfirmed", signed(bob))).text(), "0");
});

test("one WAL save per Player survives restart, serialized concurrent batches and isolated reset", async t => {
  const a = await start(t);
  const writes = await Promise.all(Array.from({ length: 32 }, (_, i) =>
    a.batch(i % 2 ? bob : alice, rename(i % 2 ? "Blue" : "Amber"), rename(i % 2 ? "Blue" : "Amber"))));
  for (const n of [0, 1]) {
    assert.deepEqual(writes.filter((_, i) => i % 2 === n).map(r => r._sync).sort((a, b) => a - b),
      Array.from({ length: 16 }, (_, i) => 3 + i * 2));
  }
  const db = new DatabaseSync(a.dbPath, { readOnly: true });
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.deepEqual(db.prepare("SELECT player_id FROM saves ORDER BY player_id").all().map(x => x.player_id), [alice, bob]);
  db.close();
  await a.close();
  const b = await start(t, { dbPath: a.dbPath });
  assert.equal((await b.profile(alice)).cityname, "Amber");
  assert.equal((await b.profile(bob)).cityname, "Blue");
  for (const targetUserId of [bob, 2, 102, -1]) {
    const res = await b.post("/Game", { cmd: "cmdList", data: { _cmdList: [world(targetUserId)] } });
    assert.equal(res.status, 403);
  }
  await b.batch(alice, { _cmd: "update_profile", _dat: { ...rename("Mine")._dat, targetUserId: bob } });
  assert.equal((await b.profile(alice)).cityname, "Mine");
  assert.equal((await b.post("/_fa/reset", { confirm: "RESET", uid: bob })).status, 400);
  assert.equal((await b.request("/_fa/reset", signed(), new URLSearchParams({ confirm: "RESET" }))).status, 415);
  assert.equal((await b.request("/_fa/reset", { ...signed(), origin: "https://other.example",
    "content-type": "application/json" }, '{"confirm":"RESET"}')).status, 403);
  assert.equal((await b.profile(alice)).cityname, "Mine");
  assert.equal((await b.post("/_fa/reset?uid=" + bob, { confirm: "RESET" })).status, 204);
  assert.equal((await b.profile(alice)).cityname, "Chocolate Fields");
  assert.equal((await b.profile(bob)).cityname, "Blue");
});

test("failed command batch rolls back all changes and save upload/import routes stay closed", async t => {
  const { post, batch, profile } = await start(t);
  await batch(alice, rename("Kept"));
  assert.equal((await post("/Game", {
    cmd: "cmdList", data: { _cmdList: [rename("Lost"), rename("]]>")] },
  })).status, 400);
  for (const path of ["/upload", "/save/import", "/_fa/import", "/local/profile", "/local/resources/adjust"]) {
    assert.equal((await post(path, { documents: { universe: [] } })).status, 404);
  }
  assert.equal((await post("/Game", { cmd: "import", data: {} })).status, 400);
  assert.equal((await profile(alice)).cityname, "Kept");
});

test("kiosk Facebook rewrites return only the verified Player and empty friend lists", async t => {
  const { request } = await start(t);
  const opts = parseRunnerArgs(["--facebook-shim-origin=" + origin]);
  const shim = async url => {
    const rewritten = new URL(rewriteFacebookShimRequest("https://" + url, opts.facebookShimOrigin));
    assert.equal(rewritten.origin, origin);
    return request(rewritten.pathname + rewritten.search, signed(alice, { friendIds: [bob] }));
  };
  const me = await (await shim("graph.facebook.com/me?access_token=" + bob)).json();
  assert.equal(me.id, alice);
  assert.equal(me.name, "Alice");
  const info = await (await shim("api.facebook.com/method/users.getInfo?uids=" + bob)).json();
  assert.deepEqual(info.map(x => x.uid), [alice]);
  assert.deepEqual(await (await shim("graph.facebook.com/me/friends")).json(), []);
  assert.deepEqual(await (await shim("api.facebook.com/method/friends.getAppUsers")).json(), []);
  assert.equal((await shim("graph.facebook.com/" + bob)).status, 404);
  assert.equal((await request("/_fb_shim/evil.test/me", signed())).status, 404);
});

test("solo visits preserve advisor 100 (Ronald or Cindy) and Sheik 101 only", async t => {
  const { request, batch, profile } = await start(t);
  await batch(bob, rename("Private"));
  const commands = { _cmdList: [{ _cmd: "get_friends_list" }, { _cmd: "get_neighbor_list" }, world(100), world(101)] };
  const result = await envelope(await request("/Game", signed(alice, { friendIds: [bob] }),
    new URLSearchParams({ cmd: "cmdList", data: JSON.stringify(commands) })));
  assert.deepEqual(result.list[0]._dat.friendsList, []);
  assert.deepEqual(result.list[1]._dat.neighborList, []);
  assert.doesNotMatch(JSON.stringify(result), /bbbbbbbb|Private/);
  assert.equal(game.getUniverseProfile(result.list[2]._dat).userName, "Ronald");
  assert.equal(game.getUniverseProfile(result.list[3]._dat).userName, "Sheik");
  await batch(alice, { _cmd: "update_profile", _dat: { action: "boss_genre", value: "1" } });
  assert.equal((await profile(alice, 100)).userName, "Cindy");
  assert.equal((await profile(bob, 100)).userName, "Ronald");
});

test("health validates actual WAL writes and asset configuration, including degraded states", async t => {
  async function check(server, storage, assets) {
    const res = await server.request("/health");
    const healthy = storage === "ok" && assets === "ok";
    assert.equal(res.status, healthy ? 200 : 503);
    const body = AdapterHealthResponseSchema.parse(await res.json());
    assert.equal(body.status, healthy ? "ok" : "degraded");
    assert.equal(body.titleSlug, slug);
    assert.ok(pin.startsWith(body.emulator.pinnedCommit));
    assert.deepEqual(body.checks, { storage, assets });
  }
  const running = await start(t);
  await check(running, "ok", "ok");
  const db = new DatabaseSync(running.dbPath);
  db.exec("CREATE TRIGGER unwritable BEFORE INSERT ON probe BEGIN SELECT RAISE(FAIL,'read only'); END");
  db.close();
  await check(running, "error", "ok");
  await check(await start(t, { dbPath: temp }), "error", "ok");
  await check(await start(t, { cdn: "http://insecure.invalid/" }), "ok", "error");
  await check(await start(t, { assetRoot: join(temp, "absent") }), "ok", "error");
});

test("asset manifest is external, no prohibited files or public ports, no singleton lookup in build", () => {
  const title = resolve(import.meta.dirname, "..");
  const read = file => readFileSync(join(title, file), "utf8");
  const manifest = AssetManifestSchema.parse(JSON.parse(read("assets.manifest.json")));
  assert.equal(manifest.titleSlug, slug);
  assert.deepEqual(manifest.assets.map(x => x.kind), ["swf", "data-pack"]);
  assert.ok(manifest.assets.every(x => x.sourceUrl.startsWith("${FA_ASSET_CDN_BASE_URL}/millionaire-city/")));
  assert.deepEqual(readdirSync(title, { recursive: true }).filter(f => /\.(swf|warc(\.gz)?|dll|exe|msi|apk|air)$/i.test(f)), []);
  assert.doesNotMatch(read("docker-compose.title.yml"), /^\s*ports:/m);
  assert.doesNotMatch(readFileSync(join(engine, "apps/server/src/commandHandlers.js"), "utf8"),
    /getOptionalDocument|ensureDefaultUser|DEFAULT_USER_ID/);
});
