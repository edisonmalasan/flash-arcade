import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { Script } from "node:vm";
import { AdapterHealthResponseSchema, AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { signGatewayHeaders, signAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };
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
    ...["itemDefinitions", "TutorialHQPositions"].map(f => data + "rules/" + f + ".xml")]) {
    writeFileSync(join(assetRoot, path), "<fixture/>");
  }
  writeFileSync(join(assetRoot, data, "rules/settings.xml"), '<Definition cashToCoins="65000"/>');
  // Real 0.501 thresholds at the tested levels, synthetic intervening rows.
  const levelXp = [0, 470, 1010, 1580, 2220, 2890, 3600, 4500, 5630, 7130];
  while (levelXp.length < 234) levelXp.push(levelXp.length * 1000);
  levelXp.push(2135905480, 2165105480);
  while (levelXp.length < 351) levelXp.push(levelXp.at(-1) + 1000);
  writeFileSync(join(assetRoot, data, "rules/XPTable.xml"), "<XPTable>" +
    levelXp.map((xp, i) => `<level id="${i + 1}" xpneedold="0" xpneed="${xp}" />`).join("\n") + "</XPTable>");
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
  const dbPath = options.dbPath ?? join(mkdtempSync(join(temp, "save-")), "city.sqlite");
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
  return { request, post, batch, profile, close, dbPath, server, url };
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

test("launcher CSP frame-ancestors allows only a strictly validated Hub origin", async t => {
  const cspFor = async options => {
    const app = await start(t, options);
    const res = await app.request("/launcher", signed());
    assert.equal(res.status, 200);
    return res.headers.get("content-security-policy");
  };
  assert.match(await cspFor({}), /(?:^|;\s*)frame-ancestors 'none'(?:;|$)/);
  assert.match(
    await cspFor({ hubOrigin: "https://arcade.test" }),
    /(?:^|;\s*)frame-ancestors https:\/\/arcade\.test(?:;|$)/,
  );
  assert.match(
    await cspFor({ hubOrigin: "http://localhost:8080", local: true }),
    /(?:^|;\s*)frame-ancestors http:\/\/localhost:8080(?:;|$)/,
  );
  for (const invalid of [
    "*",
    "https://*",
    "https://*.arcade.test",
    "http://arcade.test",
    "https://arcade.test/",
    "https://arcade.test/play",
    "https://arcade.test?x=1",
    "https://arcade.test#top",
    "https://user:pass@arcade.test",
    "not-a-url",
    "https://arcade.test; script-src 'unsafe-eval'",
  ]) {
    assert.match(await cspFor({ hubOrigin: invalid }), /(?:^|;\s*)frame-ancestors 'none'(?:;|$)/, invalid);
  }
});

test("only authenticated static responses cache, with separate gzip and identity validators", async t => {
  const { request } = await start(t);
  const fixture = "a".repeat(8192);
  for (const ext of ["xml", "json", "swf"]) {
    const path = data + "compressible." + ext;
    writeFileSync(join(assetRoot, path), fixture);
    const identity = await request(path, { ...signed(), "accept-encoding": "gzip;q=0, *;q=1" });
    assert.equal(identity.headers.get("cache-control"), "private, max-age=86400");
    assert.equal(identity.headers.get("content-encoding"), null);
    assert.equal(identity.headers.get("vary"), "Accept-Encoding");
    assert.equal(await identity.text(), fixture);
    const etag = identity.headers.get("etag");
    assert.match(etag, /^"[^"]+"$/);
    const gzip = await request(path, { ...signed(), "accept-encoding": "br, GZip" });
    assert.equal(gzip.headers.get("content-encoding"), "gzip");
    assert.equal(gzip.headers.get("vary"), "Accept-Encoding");
    const gzipEtag = gzip.headers.get("etag");
    assert.match(gzipEtag, /^"[^"]+"$/);
    assert.notEqual(gzipEtag, etag);
    assert.equal(await gzip.text(), fixture);
    const hit = await request(path, { ...signed(bob), "accept-encoding": "identity", "if-none-match": '"old", W/' + etag });
    assert.equal(hit.status, 304);
    assert.equal(hit.headers.get("etag"), etag);
    assert.equal(hit.headers.get("vary"), "Accept-Encoding");
    assert.equal(await hit.text(), "");
    const gzipHit = await request(path, { ...signed(bob), "accept-encoding": "gzip", "if-none-match": gzipEtag });
    assert.equal(gzipHit.status, 304);
    assert.equal(gzipHit.headers.get("etag"), gzipEtag);
    assert.equal(gzipHit.headers.get("vary"), "Accept-Encoding");
    assert.equal(await gzipHit.text(), "");
    const mismatch = await request(path, { ...signed(), "accept-encoding": "gzip", "if-none-match": etag });
    assert.equal(mismatch.status, 200);
    assert.equal(mismatch.headers.get("content-encoding"), "gzip");
    assert.equal(mismatch.headers.get("etag"), gzipEtag);
    assert.equal(await mismatch.text(), fixture);
    const denied = await request(path, { "if-none-match": etag });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get("cache-control"), /no-store/);
  }
  for (const path of ["/client/Dollars.private.swf", data + "rules/itemDefinitions.xml", data + "splash.swf"]) {
    const res = await request(path, signed());
    assert.equal(await res.text(), "<fixture/>");
    assert.equal((await request(path, { ...signed(), "if-none-match": res.headers.get("etag") })).status, 304);
  }
});

test("conditional requests never cache player data, launcher, health, RPCs or misses", async t => {
  const { request } = await start(t);
  for (const [path, body] of [
    ["/launcher"], ["/health"], ["/_fb_shim/graph.facebook.com/me"], [data + "userData/checkMail.html"],
    [data + "userData/fan.xml"], [data + "missing.xml"], ["/registration/isconfirmed"],
    ["/Game", { cmd: "login" }], ["/_fa/reset", { confirm: "RESET" }], [manifest.adminGrants.endpoint, {}],
  ]) {
    const res = await request(path, { ...signed(), "if-none-match": "*", "content-type": "application/json" },
      JSON.stringify(body));
    assert.notEqual(res.status, 304, path);
    assert.match(res.headers.get("cache-control"), /no-store/, path);
    assert.equal(res.headers.get("etag"), null, path);
    await res.text();
  }
});

test("Ruffle scales antialiasing and stops observing on readiness or timeout", async t => {
  const { request } = await start(t);
  const html = await (await request("/launcher", signed())).text();
  assert.doesNotMatch(html, /<param name="quality"/);
  const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(([, js]) => js.includes("RufflePlayer"))[1];
  for (const devicePixelRatio of [1, 2]) {
    let timeout, disconnected = false, ready = 0, observeTarget;
    const frame = {};
    const context = {
      devicePixelRatio, navigator: {}, location: new URL(origin),
      parent: { postMessage() { ready++; } },
      document: {
        body: {}, head: { appendChild() {} }, createElement: () => ({}),
        querySelectorAll: () => [], getElementById: id => id === "game_frame" ? frame : null,
      },
      MutationObserver: class {
        observe(target) { observeTarget = target; }
        disconnect() { disconnected = true; }
      },
      setTimeout(fn, ms) { assert.equal(ms, 60000); timeout = fn; },
      clearTimeout() { timeout = null; },
    };
    context.window = context;
    new Script(source).runInNewContext(context);
    assert.equal(context.RufflePlayer.config.quality, devicePixelRatio === 1 ? "high" : "medium");
    assert.equal(context.RufflePlayer.config.logLevel, "error");
    assert.equal(observeTarget, frame);
    if (devicePixelRatio === 1) {
      context.__faNotifyReady();
      context.__faNotifyReady();
      assert.equal(ready, 1);
    } else {
      timeout();
      assert.equal(ready, 0);
    }
    assert.equal(disconnected, true);
    assert.equal(timeout, null);
  }
});

test("heartbeats seed once and see the correct Player sync across mixed batches and reset", async t => {
  const { batch, post } = await start(t);
  const ping = { _cmd: "ping" };
  const empty = { _cmd: "empty" };
  const initial = (await batch(alice, ping))._sync;
  assert.equal(initial, game.DEFAULT_SYNC);
  const mixed = await batch(alice, ping, rename("Test"), empty);
  assert.deepEqual(mixed.list.map(entry => entry._sync), [initial, initial + 1, initial + 1]);
  assert.equal((await batch(alice, empty, ping))._sync, initial + 1);
  assert.equal((await batch(bob, ping))._sync, initial);
  assert.equal((await post("/_fa/reset", { confirm: "RESET" })).status, 204);
  assert.equal((await batch(alice, ping))._sync, initial);
});

test("tutorial repair builds the HQ and preserves roads and terrain on later profile updates", async t => {
  const { batch } = await start(t);
  await batch(alice, { _cmd: "update_profile", _dat: { action: "tutorial_completed" } });
  const readWorld = async () => (await batch(alice, world(1))).list[0]._dat.universe[1].World;
  const before = await readWorld();
  assert.ok(before[0].Company.some(item => item.sku === "HeadQuarter"));
  assert.ok(before[2].Map[0].chunk.split(",").includes("5:2"));
  assert.ok(before[2].Map[1].chunk.split(",").includes("3:4"));
  await batch(alice, rename("New City"));
  assert.deepEqual((await readWorld())[2].Map, before[2].Map);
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
  const caddy = read("Caddyfile.snippet");
  assert.match(caddy, /handle \/_fa\/internal\*\s*\{\s*respond "Not Found" 404/);
  assert.match(caddy, /handle_path \/_fa\/ruffle\/\*/);
  assert.match(caddy.replace(/#.*$/gm, "").replace(/\s+/g, " "),
    /handle \{ route \{ request_header -X-FA-\* request_header X-FA-Friend-Ids "" forward_auth api:4000 \{ [^}]*copy_headers [^}]*X-FA-Friend-Ids [^}]*\} reverse_proxy title-millionaire-city:5057 \{ header_up -Cookie header_up -Authorization \}/);
  assert.doesNotMatch(readFileSync(join(engine, "apps/server/src/commandHandlers.js"), "utf8"),
    /getOptionalDocument|ensureDefaultUser|DEFAULT_USER_ID/);
});

const grants = manifest.adminGrants;
const currencies = grants.resources.filter(resource => resource.kind === "currency");
const adminPlayerId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function credit(fields = {}) {
  return { grantId: randomUUID(), titleSlug: slug, targetPlayerId: alice, adminPlayerId,
    resourceKey: "coins", amount: 10, reason: "Restore missing reward", ...fields };
}

async function submit(app, body, expected = 200, headers = signAdminGrantHeaders(body, secret)) {
  const response = await app.request(grants.endpoint, { ...headers, "content-type": "application/json" },
    JSON.stringify(body));
  const result = InternalAdminGrantResponseSchema.parse(await response.json());
  assert.equal(response.status, expected, JSON.stringify(result));
  assert.equal(result.ok, expected === 200);
  return result;
}

function inspect(app, action) {
  const db = new DatabaseSync(app.dbPath);
  try {
    return action(db);
  } finally {
    db.close();
  }
}

function snapshot(app) {
  return inspect(app, db => ({
    cities: db.prepare("SELECT * FROM saves ORDER BY player_id").all(),
    receipts: db.prepare("SELECT * FROM grant_receipts ORDER BY grant_id").all(),
  }));
}

test("Admin Grants require distinct signed headers, fresh timestamps and matching request fields", async t => {
  const app = await start(t);
  await app.profile(alice);
  const initial = snapshot(app);
  const body = credit();
  const signature = signAdminGrantHeaders(body, secret);
  assert.equal((await app.request(grants.endpoint, {}, "{")).status, 401);
  for (const headers of [{}, signed(), signAdminGrantHeaders(body, "wrong"),
    { ...signature, "X-FA-Admin-Actor-Id": bob }, { ...signature, "X-FA-Admin-Grant-Id": randomUUID() },
    ...[-600, 600].map(delta => signAdminGrantHeaders({ ...body, timestamp: Math.floor(Date.now() / 1000) + delta }, secret))]) {
    await submit(app, body, 401, headers);
  }
  await submit(app, { ...body, titleSlug: "social-wars" }, 403);
  for (const changed of [{ amount: 9 }, { targetPlayerId: bob }, { resourceKey: "gold" },
    { characterId: "1" }, { itemId: "2" }, { grantId: randomUUID() }, { adminPlayerId: bob }]) {
    await submit(app, { ...body, ...changed }, 401, signature);
  }
  assert.deepEqual(snapshot(app), initial);
});

test("coins and free gold preserve sync, paid gold, progress, world and every other Player", async t => {
  const app = await start(t);
  assert.equal(grants.activeSessionPolicy, "revoke_before_grant");
  assert.deepEqual(grants.resources.map(r => r.key), ["coins", "gold", "level"]);
  await app.batch(alice, rename("Harbor"));
  await app.post("/Game", { cmd: "payments", data: { type: "gold", sku: "test" } });
  await app.batch(bob, rename("Inland"));
  for (const resource of currencies) {
    const [city, other] = snapshot(app).cities;
    const expected = JSON.parse(city.documents);
    const profile = game.getUniverseProfile(expected.universe);
    const isGold = resource.key === "gold";
    const key = isGold ? "DCCash" : "DCCoins";
    const before = Number(profile[key]);
    const body = credit({ resourceKey: resource.key, amount: resource.maxAmount, itemId: null, characterId: null });
    const result = await submit(app, body);
    assert.equal(result.grantId, body.grantId);
    assert.equal(result.targetPlayerId, alice);
    assert.equal(result.beforeBalance, before);
    assert.equal(result.amountApplied, body.amount);
    assert.equal(result.afterBalance, before + body.amount);
    assert.equal(result.idempotentReplay, false);
    profile[key] = String(result.afterBalance);
    profile.companyValue = String(Number(profile.companyValue) + body.amount * (isGold ? 65000 : 1));
    const [updated, untouched] = snapshot(app).cities;
    assert.deepEqual(untouched, other);
    assert.equal(updated.sync, city.sync);
    assert.deepEqual(JSON.parse(updated.documents), expected);
    assert.equal((await app.profile(alice))[key], profile[key]);
    assert.equal((await app.profile(alice)).DCCashPaid, "5");
  }
});

test("City Level sets exact XP in both directions and replays the original receipt after a downgrade", async t => {
  const app = await start(t);
  const resource = grants.resources.find(r => r.key === "level");
  assert.equal(resource.label, "City Level");
  assert.equal(resource.kind, "stat");
  assert.equal(resource.mode, "set");
  assert.equal(resource.minAmount, 1);
  assert.equal(resource.maxAmount, 235);
  assert.equal(resource.maxTotalBalance, 235);
  assert.ok(!grants.excludedFields.includes("level"));
  assert.ok(["exp", "xp"].every(key => grants.excludedFields.includes(key)));
  await app.batch(alice, { _cmd: "update_money", _dat: { exp: 1009 } });
  await app.profile(bob);
  const [city, other] = snapshot(app).cities;
  const expected = JSON.parse(city.documents);
  const profile = game.getUniverseProfile(expected.universe);
  assert.equal(profile.level, undefined);
  const upgrade = credit({ resourceKey: "level", amount: 235 });
  const applied = await submit(app, upgrade);
  assert.equal(applied.beforeBalance, 2);
  assert.equal(applied.afterBalance, 235);
  assert.equal(applied.amountApplied, 235);
  assert.equal(applied.idempotentReplay, false);
  function checkCity(level, exp) {
    const [updated, untouched] = snapshot(app).cities;
    assert.deepEqual(untouched, other);
    assert.equal(updated.sync, city.sync);
    Object.assign(profile, { level, exp });
    assert.deepEqual(JSON.parse(updated.documents), expected);
  }
  checkCity("235", "2135905480");
  assert.equal((await app.profile(alice)).exp, "2135905480");
  const downgrade = await submit(app, credit({ resourceKey: "level", amount: 10 }));
  assert.equal(downgrade.beforeBalance, 235);
  assert.equal(downgrade.afterBalance, 10);
  checkCity("10", "7130");
  const after = snapshot(app);
  assert.deepEqual(await submit(app, upgrade), { ...applied, idempotentReplay: true });
  assert.equal((await submit(app, { ...upgrade, amount: 1 }, 409)).code, "GRANT_ID_CONFLICT");
  assert.deepEqual(snapshot(app), after);
  await submit(app, credit({ resourceKey: "level", amount: 1 }));
  checkCity("1", "0");
});

test("gameplay XP can advance an admin-set city and setting the same level resets partial XP", async t => {
  const app = await start(t);
  await app.profile(alice);
  await submit(app, credit({ resourceKey: "level", amount: 2 }));
  await app.batch(alice, { _cmd: "update_money", _dat: { exp: 1011 } });
  const result = await submit(app, credit({ resourceKey: "level", amount: 3 }));
  assert.equal(result.beforeBalance, 3);
  assert.equal(result.afterBalance, 3);
  const profile = await app.profile(alice);
  assert.equal(profile.exp, "1010");
  assert.equal(profile.level, "3");
});

test("missing or malformed XP rules cannot set City Level", async t => {
  for (const xml of [null, '<level xpneed="0" /><level xpneed="470" />']) {
    const root = mkdtempSync(join(temp, "rules-"));
    mkdirSync(join(root, data, "rules"), { recursive: true });
    if (xml) writeFileSync(join(root, data, "rules/XPTable.xml"), xml);
    const app = await start(t, { assetRoot: root });
    await app.profile(alice);
    const before = snapshot(app);
    assert.equal((await submit(app, credit({ resourceKey: "level" }), 503)).code, "INVALID_XP_TABLE");
    assert.deepEqual(snapshot(app), before);
  }
});

test("durable receipts survive restart, deletion and reseeding, with conflicting IDs rejected", async t => {
  const first = await start(t);
  await first.profile(alice);
  const body = credit();
  const applied = await submit(first, body);
  const replay = { ...applied, idempotentReplay: true };
  await first.close();
  const next = await start(t, { dbPath: first.dbPath });
  assert.deepEqual(await submit(next, body), replay);
  assert.equal((await next.profile(alice)).DCCoins, "380010");
  for (const changed of [{ targetPlayerId: bob }, { amount: 20 }, { adminPlayerId: bob }, { resourceKey: "gold" }]) {
    assert.equal((await submit(next, { ...body, ...changed }, 409)).code, "GRANT_ID_CONFLICT");
  }
  assert.equal((await next.post("/_fa/reset", { confirm: "RESET" })).status, 204);
  assert.deepEqual(await submit(next, body), replay);
  assert.equal(snapshot(next).cities.length, 0);
  await next.profile(alice);
  assert.deepEqual(await submit(next, body), replay);
  assert.equal((await next.profile(alice)).DCCoins, "380000");
  assert.equal(snapshot(next).receipts.length, 1);
});

test("unknown, excluded, malformed and excessive grants cannot mutate saves or receipts", async t => {
  const app = await start(t);
  await app.profile(alice);
  const initial = snapshot(app);
  for (const key of [...grants.excludedFields, "unknown", "DCCash", "DCCoins", "__proto__"]) {
    assert.equal((await submit(app, credit({ resourceKey: key }), 400)).code, "UNKNOWN_RESOURCE");
  }
  for (const fields of [{ itemId: "1" }, { characterId: "2" }, { reason: "" }, { xp: 3 }, { grantId: "bad" }]) {
    await submit(app, credit(fields), 400);
  }
  for (const r of grants.resources) {
    for (const amount of [r.minAmount - 1, -1, 1.5, "3", r.maxAmount + 1, 2 ** 32]) {
      assert.equal((await submit(app, credit({ resourceKey: r.key, amount }), 400)).code, "AMOUNT_OUT_OF_BOUNDS");
    }
  }
  assert.deepEqual(snapshot(app), initial);
  for (const r of currencies) {
    const key = r.key === "coins" ? "DCCoins" : "DCCash";
    await app.batch(alice, { _cmd: "update_money", _dat: { [key]: r.maxTotalBalance - 1 } });
    const request = credit({ resourceKey: r.key, amount: 1 });
    assert.equal((await submit(app, request)).afterBalance, r.maxTotalBalance);
    const full = snapshot(app);
    assert.equal((await submit(app, credit({ resourceKey: r.key, amount: 1 }), 409)).code, "BALANCE_CAP_EXCEEDED");
    assert.deepEqual(snapshot(app), full);
  }
  await app.batch(alice, { _cmd: "update_money", _dat: { DCCash: 0, DCCoins: 0, companyValue: 1999999999 } });
  const high = snapshot(app);
  for (const resourceKey of ["coins", "gold"]) {
    assert.equal((await submit(app, credit({ resourceKey }), 409)).code, "BALANCE_CAP_EXCEEDED");
  }
  assert.deepEqual(snapshot(app), high);
});

test("missing, corrupt or misowned cities return GAME_SAVE_NOT_FOUND without automatic repair", async t => {
  const app = await start(t);
  const setLevel = credit({ resourceKey: "level" });
  assert.equal((await submit(app, setLevel, 404)).code, "GAME_SAVE_NOT_FOUND");
  assert.equal((await submit(app, credit(), 404)).code, "GAME_SAVE_NOT_FOUND");
  assert.equal(snapshot(app).cities.length, 0);
  await app.profile(alice);
  const original = snapshot(app).cities[0].documents;
  for (const patch of [null, {}, { DCCash: "-1" }, { DCCoins: "1.5" }, { companyValue: "NaN" },
    { DCCashPaid: "1" }, { extId: bob }, { Profile: [] }, { DCCoins: "2147483648" }]) {
    const docs = JSON.parse(original);
    if (patch === null) delete docs.universe;
    else if (!Object.keys(patch).length) docs.universe.universe.pop();
    else Object.assign(game.getUniverseProfile(docs.universe), patch);
    inspect(app, db => db.prepare("UPDATE saves SET documents = ? WHERE player_id = ?").run(JSON.stringify(docs), alice));
    const bad = snapshot(app);
    assert.equal((await submit(app, credit(), 404)).code, "GAME_SAVE_NOT_FOUND");
    assert.equal((await submit(app, setLevel, 404)).code, "GAME_SAVE_NOT_FOUND");
    assert.deepEqual(snapshot(app), bad);
  }
  for (const patch of [{ exp: undefined }, { exp: 0 }, { exp: "-1" }, { exp: "2.5" }, { exp: "2147483648" },
    { level: "0" }, { level: "2" }, { level: "236" }, { level: "bad" }, { level: null }]) {
    const docs = JSON.parse(original);
    Object.assign(game.getUniverseProfile(docs.universe), patch);
    inspect(app, db => db.prepare("UPDATE saves SET documents = ? WHERE player_id = ?").run(JSON.stringify(docs), alice));
    const bad = snapshot(app);
    assert.equal((await submit(app, setLevel, 404)).code, "GAME_SAVE_NOT_FOUND");
    assert.deepEqual(snapshot(app), bad);
  }
});

test("receipt insertion failure rolls back credit, concurrent retries and gameplay serialize", async t => {
  const app = await start(t);
  await app.profile(alice);
  const initial = snapshot(app);
  const body = credit();
  inspect(app, db => db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON grant_receipts BEGIN SELECT RAISE(ABORT,'full'); END"));
  const logged = t.mock.method(console, "error", () => {});
  assert.equal((await submit(app, body, 503)).code, "STORAGE_ERROR");
  assert.equal((await submit(app, credit({ resourceKey: "level" }), 503)).code, "STORAGE_ERROR");
  assert.equal(logged.mock.callCount(), 2);
  logged.mock.restore();
  assert.deepEqual(snapshot(app), initial);
  inspect(app, db => db.exec("DROP TRIGGER fail_receipt"));
  const [results] = await Promise.all([
    Promise.all(Array.from({ length: 10 }, () => submit(app, body))),
    Promise.all(Array.from({ length: 10 }, () => submit(app, credit({ amount: 1 })))),
    app.batch(bob, rename("Unaffected")),
  ]);
  assert.equal(results.filter(r => !r.idempotentReplay).length, 1);
  assert.equal(snapshot(app).receipts.length, 11);
  assert.equal((await app.profile(alice)).DCCoins, "380020");
  assert.equal((await app.profile(bob)).cityname, "Unaffected");
});

test("a pre-revocation Flash write still streaming when a grant commits cannot overwrite it", async t => {
  const app = await start(t);
  await app.profile(alice);
  const arrived = once(app.server, "request");
  const stale = httpRequest(app.url + "/Game", {
    method: "POST", headers: { ...signed(), "content-type": "application/json" },
  });
  t.after(() => stale.destroy());
  const response = once(stale, "response");
  stale.write('{"cmd":"cmdList",');
  await arrived;
  await submit(app, credit());
  stale.end('"data":{"_cmdList":[{"_cmd":"update_money","_dat":{"DCCoins":0}}]}}');
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 401);
  assert.equal((await app.profile(alice)).DCCoins, "380010");
});
