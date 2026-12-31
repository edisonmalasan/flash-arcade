// Additional integration test against a patched Laravel checkout with Composer
// dependencies, catalog data and php-cli (pdo_sqlite). No shared database.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateway } from "../adapter/gateway.mjs";
import { endpoints } from "../adapter/identity.mjs";
import { database, env, grant, listen, send, signed } from "./support.mjs";
import { evict, secureEngine, secureNamespace } from "../patches/realtime.mjs";

// Exercise the pinned Socket.IO and native character queries against the
// same migrated database as PHP. Only the mysql2 query method is replaced.
async function realtime(t, cwd, db, service, namespace, event) {
  const require = createRequire(join(cwd, service + "-server", "index.js"));
  const { Server } = require("socket.io");
  const http = createServer((req, res) => evict(io, req, res, env.FA_GATEWAY_HMAC_SECRET));
  const io = new Server(http);
  const auth = require("./src/auth");
  require("./src/db").queryOne = db.queryOne;
  secureEngine(io, db, env.FA_GATEWAY_HMAC_SECRET);
  const nsp = io.of(namespace);
  secureNamespace(nsp, db);
  nsp.on("connection", socket => socket.on(event, async data => {
    const result = await auth.validateSession(data.character_id, data.session_key);
    socket.emit("result", result.valid && result.character.name);
  }));
  t.after(() => io.close());
  return listen(t, http);
}

async function connect(t, cwd, base, headers, id, service, namespace, event) {
  const WebSocket = createRequire(join(cwd, service + "-server", "index.js"))("ws");
  const socket = new WebSocket(base.replace("http:", "ws:") + "/" + service + "/?EIO=4&transport=websocket", { headers });
  t.after(() => socket.terminate());
  const receive = async () => String((await once(socket, "message", { signal: AbortSignal.timeout(3000) }))[0]);
  assert.match(await receive(), /^0\{/);
  socket.send("40" + namespace + ",");
  assert.ok((await receive()).startsWith("40" + namespace));
  socket.send("42" + namespace + "," + JSON.stringify([event, { character_id: id, session_key: "bad" }]));
  assert.match(await receive(), /"result","Alice0"/);
  return socket;
}

function utf8(value) {
  const bytes = Buffer.from(value);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(bytes.length);
  return Buffer.concat([size, bytes]);
}
function encode(arg) {
  if (typeof arg === "string") return Buffer.concat([Buffer.of(2), utf8(arg)]);
  if (typeof arg === "number") {
    const bytes = Buffer.alloc(9);
    bytes.writeDoubleBE(arg, 1);
    return bytes;
  }
  return Buffer.concat([Buffer.of(10, 0, 0, 0, arg.length), ...arg.map(encode)]);
}
function amf(method, args) {
  return Buffer.concat([Buffer.of(0, 0, 0, 0, 0, 1), utf8(method), utf8("/1"), Buffer.alloc(4, 255), encode(args)]);
}

test("a grant ends a native PvP battle without awarding a ranked win or loss", () => {
  const require = createRequire(join(process.env.FA_NS_LARAVEL, "pvp-server/index.js"));
  const Battle = require("./src/battle/Battle.js");
  const stopped = [];
  const battle = Object.assign(Object.create(Battle.prototype), {
    running: true, _getParticipant: () => ({}),
    _stopTurnTimer() { stopped.push("turn"); },
    _stopAnimationTimer() { stopped.push("animation"); },
    _broadcastParticipants() {}, _broadcastSpectators() {},
    onEnd() { stopped.push("battle"); },
    _endBattle() { assert.fail("unexpected ranked result"); },
  });
  battle.handleDisconnect({ fa: { grantRevoked: true } });
  assert.equal(battle.running, false);
  assert.deepEqual(stopped, ["turn", "animation", "battle"]);
});

test("patched Laravel and SabreAMF bind every actor, slot, guild token and Friend target", async t => {
  const cwd = process.env.FA_NS_LARAVEL;
  assert.ok(cwd, "Set FA_NS_LARAVEL to the patched ninjasage directory");
  const work = mkdtempSync(join(tmpdir(), "ns-test-"));
  const file = join(work, "test.sqlite");
  writeFileSync(file, "");
  const options = { cwd, windowsHide: true, env: {
    ...process.env, ...env, DB_CONNECTION: "sqlite", DB_DATABASE: file, DB_URL: "",
    APP_KEY: "base64:" + randomBytes(32).toString("base64"), APP_URL: "https://ninja-saga.play.example.test",
    SESSION_DRIVER: "array", CACHE_STORE: "array", FA_ENDPOINTS: JSON.stringify(endpoints(env)),
  } };
  execFileSync("php", ["artisan", "migrate", "--force"], options);
  const php = spawn("php", ["-S", "127.0.0.1:0", "public/index.php"], options);
  t.after(async () => {
    if (php.exitCode === null) { php.kill(); await once(php, "exit"); }
  });
  const [started] = await once(php.stderr, "data");
  const url = started.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url, started.toString());
  php.stderr.resume();
  const db = database(t, file);
  const channels = [["pvp", "/pvp", "System.auth"], ["chat", "/global-chat", "auth"]];
  const servers = { php: url };
  for (const channel of channels) servers[channel[0]] = await realtime(t, cwd, db, ...channel);
  const base = await listen(t, gateway(db, env, servers));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const player = randomUUID();
  const alice = signed(player, "native-one", ["bob"]);
  const bob = signed("bob", "other");
  const eve = signed("eve", "third");
  async function launch(headers) {
    const r = await fetch(base + "/launch", { headers });
    assert.equal(r.status, 200);
    return r.json();
  }
  async function rpc(headers, target, args, status = 200) {
    const r = await fetch(base + "/gateway.php", {
      method: "POST", headers: { ...headers, "content-type": "application/x-amf", accept: "application/json" },
      body: amf(target, args),
    });
    const bytes = Buffer.from(await r.arrayBuffer()).toString("latin1");
    assert.equal(r.status, status, target + " " + bytes.slice(0, 250));
    if (status === 200) {
      assert.match(bytes, /onResult/);
      assert.doesNotMatch(bytes, /Service failed|Internal Server Error/);
    }
    return bytes;
  }
  const a = await launch(alice);
  const rejected = await fetch(url + "/amf", {
    method: "POST", body: amf("SystemLogin.checkVersion", [56]),
    headers: { ...alice, "X-FA-Player-Id": "bob", accept: "application/json" },
  });
  assert.equal(rejected.status, 403);
  const b = await launch(bob);
  await launch(eve);
  const version = await rpc(alice, "SystemLogin.checkVersion", [56]);
  for (const value of Object.values(endpoints(env))) assert.ok(version.includes(value), version);
  assert.ok((await rpc(alice, "SystemLogin.loginUser", ["bob", "wrong"])).includes(a.session_key));
  await rpc(alice, "SystemLoginService.registerUser", [], 403);
  await rpc(alice, "Game.login", [], 403);
  for (const [owner, name] of [[bob, "BobNinja"], [eve, "EveNinja"], ...Array.from({ length: 6 }, (_, i) => [alice, "Alice" + i])]) {
    await rpc(owner, "Character.characterRegister", [[b.account_id, b.session_key, name, 0, 1, "0|0", 1]]);
  }
  assert.match(await rpc(alice, "Character.characterRegister", [[b.account_id, "bad", "Seventh", 0, 1, "0|0", 1]]), /maximum limit/);
  const victim = (await launch(bob)).characters[0].id;
  const stranger = (await launch(eve)).characters[0].id;
  const chars = (await launch(alice)).characters;
  assert.equal(chars.length, 6);
  const own = chars[0].id;
  const sockets = [];
  for (const channel of channels) sockets.push(await connect(t, cwd, base, alice, own, ...channel));
  const list = await rpc(alice, "SystemLogin.getAllCharacters", [b.account_id, b.session_key]);
  assert.match(list, /Alice0/);
  assert.doesNotMatch(list, /BobNinja/);
  assert.match(await rpc(alice, "SystemLogin.getCharacterData", [own, b.session_key]), /Alice0/);
  assert.match(await rpc(alice, "PvP.getLeaderboard", [own, "bad"]), /EveNinja/);
  assert.match(await rpc(alice, "Leaderboard.getData", [own, "bad"]), /Battle Rankings/);
  assert.match(await rpc(alice, "ShadowWar.executeService", ["getStatus", [own, "bad"]]), /special jounin/);
  for (const [name, args] of [
    ["SystemLogin.getCharacterData", [victim, b.session_key, own]],
    ["Character.deleteCharacter", [victim, b.session_key, "bob", ""]],
    ["Character.buySkill", [b.session_key, victim, own]],
    ["ShadowWar.executeService", ["getStatus", [victim, b.session_key, own]]],
    ["Friend.addFriend", [own, "bad", stranger]],
    ["Friend.startBerantem", [own, stranger, "bad", b.session_key]],
  ]) await rpc(alice, name, args, 403);
  const friends = await rpc(alice, "Friend.friends", [own, "bad", 1]);
  assert.match(friends, /BobNinja/);
  assert.doesNotMatch(friends, /EveNinja/);
  await db.query("UPDATE character_friends SET is_favorite = 1 WHERE character_id = ? AND friend_id = ?", [own, victim]);
  await rpc(alice, "Friend.friends", [own, "bad", 1]);
  const links = await db.query("SELECT is_favorite FROM character_friends WHERE character_id = ?", [own]);
  assert.deepEqual(links.map(link => link.is_favorite), [1]);
  assert.doesNotMatch(await rpc(signed(player, "native-one"), "Friend.friends", [own, "bad", 1]), /BobNinja/);
  assert.match(await rpc(alice, "Friend.addFriend", [own, "bad", victim]), /request sent/);
  assert.match(await rpc(signed("bob", "other", [player]), "Friend.friendRequests", [victim, "", 1]), /Alice0/);
  for (const service of ["clan", "crew"]) {
    const post = (owner, path, body) => fetch(base + "/" + service + "/" + path, {
      method: "POST", headers: { ...owner, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal((await post(alice, "season", {})).status, 200);
    assert.equal((await post(alice, "auth/login", { char_id: victim, session_key: b.session_key })).status, 403);
    const login = await post(bob, "auth/login", { char_id: victim, session_key: "bad" });
    const { access_token: token } = await login.json();
    assert.ok(token);
    assert.equal((await post(alice, "player/" + service, { token })).status, 401);
    assert.equal((await post(bob, "player/" + service, { token })).status, 200);
  }
  const closed = sockets.map(socket => once(socket, "close", { signal: AbortSignal.timeout(3000) }));
  const award = grant(player, { resourceKey: "consumable", itemId: "item_02", characterId: String(own) });
  const result = await send(base, award);
  await Promise.all(closed);
  await rpc(alice, "SystemLogin.getCharacterData", [own, a.session_key], 403);
  const tokens = await send(base, grant(player, { amount: 73 }));
  for (const resourceKey of ["gold", "tp", "ss"]) {
    await send(base, grant(player, { resourceKey, characterId: String(own), amount: 5 }));
  }
  await send(base, grant(player, { resourceKey: "level", characterId: String(own), amount: 85 }));
  const fresh = signed(player, "replacement");
  const reloaded = await launch(fresh);
  assert.equal(reloaded.characters.length, 6);
  assert.equal(reloaded.tokens, tokens.afterBalance);
  for (const [type, item, quantity] of [
    ["hair", "hair_example", 1], ["animation", "anim_example", 1],
    ["material", "material_example", 9], ["material", "material_example", 8],
  ]) {
    await db.query("INSERT INTO character_items (character_id, category, item_id, quantity) VALUES (?, ?, ?, ?)",
      [own, type, item, quantity]);
  }
  const data = await rpc(fresh, "SystemLogin.getCharacterData", [own, ""]);
  assert.match(data, /material_example:9,material_example:8/);
  assert.match(data, /hair_example(?!:)/);
  assert.match(data, /anim_example(?!:)/);
  assert.match(data, new RegExp("item_02:" + result.afterBalance));
  for (const [field, balance] of Object.entries({
    character_level: 85, character_xp: 81218659, character_rank: 8,
    tokens: tokens.afterBalance, character_gold: chars[0].gold + 5, character_tp: chars[0].tp + 5, character_ss: chars[0].ss + 5,
  })) {
    assert.ok(data.includes(field + encode(balance).toString("latin1")), field);
  }
  await rpc(fresh, "Character.deleteCharacter", [own, "bad", "", ""]);
  assert.equal((await launch(fresh)).characters.length, 5);
  assert.equal((await send(base, award)).idempotentReplay, true);
  const reset = await fetch(base + "/save/reset", {
    method: "POST", headers: { ...fresh, "content-type": "application/json" }, body: '{"confirmed":true}',
  });
  assert.equal(reset.status, 200);
  assert.deepEqual((await launch(signed(player, "fourth"))).characters, []);
  assert.equal((await launch(bob)).characters[0].id, victim);
});
