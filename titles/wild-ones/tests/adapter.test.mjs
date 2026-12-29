import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { AdapterHealthResponseSchema, AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { frame, Protocol } from "../adapter/bridge.mjs";
import { canJoin, publicPlayer } from "../adapter/rooms.mjs";
import { tokenHash } from "../adapter/store.mjs";
import { alice, bob, eve, fixture, origin, signed } from "./fixture.mjs";

const bobHeaders = signed({ playerId: bob, playerName: "Bob", sessionId: "session-b", friendIds: [alice] });
const eveHeaders = signed({ playerId: eve, playerName: "Eve", sessionId: "session-e" });
const preamble = Buffer.from("POST /v26/lobby?uid=evil&snum=evil HTTP/1.1\r\nCookie: wo_session=evil\r\n\r\n");

test("HTTP and socket upgrades reject invalid gateway headers before TCP connect", async t => {
  const f = await fixture(t);
  await f.play();
  for (const headers of [{}, signed({ timestamp: Math.floor(Date.now()/1000)-301 }),
    signed({ titleSlug: "farmville" }), { ...signed(), "X-FA-Friend-Ids": bob },
    { ...signed(), "X-FA-Player-Id": bob }, { ...signed(), "X-FA-Signature": "abcd" }]) {
    for (const path of ["/play", "/api/profile", "/api/friends"]) {
      assert.equal((await f.request(path, headers)).status, 401);
    }
    assert.equal((await f.upgrade(headers)).status, 403);
  }
  assert.equal((await f.upgrade(signed(), "https://other.test")).status, 403);
  assert.equal((await f.upgrade(bobHeaders)).status, 403);
  assert.equal(f.connections.length, 0);
});

test("FlashVars use the verified Player, Title origin and CDN with absent or empty Friend header", async t => {
  const f = await fixture(t);
  const headers = { ...signed(), cookie: "wo_session=evil; uid=evil" };
  delete headers["X-FA-Friend-Ids"];
  const { page, vars } = await f.play(headers);
  assert.deepEqual(vars, { dname: "Alice", snum: vars.snum, net: "M", cdnversion: "v26", jotscaleroot: origin + "/" });
  assert.match(vars.snum, /^[\w-]{43}$/);
  assert.doesNotMatch(page, /evil|http:\/\/localhost|wo_session|session-a/);
  assert.match(page, /socketProxy/);
  assert.match(page, /https:\/\/cdn.test\/wild-ones\/ruffle\/ruffle.js/);
  assert.equal(f.sessions.rows[0].tokenHash, tokenHash(vars.snum));
  assert.ok(f.sessions.rows[0].expiresAt - Date.now() <= 300_000);
  assert.deepEqual(await (await f.request("/api/friends")).json(), []);
  const asset = await f.request("/gamewo-v26.swf?snum=evil");
  assert.equal(asset.headers.get("location"), "https://cdn.test/wild-ones/gamewo-v26.swf");
  for (const path of ["/register", "/hero", "/login", "/logout", "/save/import", "/api/import"]) {
    assert.equal((await f.request(path, headers, { dname: "evil", password: "evil" })).status, 404);
  }
});

test("loopback TCP rewrites fragmented lobby login, preserves public commands and drops stale sockets", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const { vars } = await f.play();
  const { status, socket } = await f.upgrade(signed({ friendIds: [bob] }));
  assert.equal(status, 101);
  const login = frame({ command: "logIn", uid: 999, dname: "Éve", snum: vars.snum,
    faFriends: [eve], faLaunch: "evil", isBot: true });
  const packets = [{ command: "quick_play" }, { command: "leaderboard_player_fetch", snum: "3" },
    { command: "bot_roster_ready", botIds: [900000001] }, { command: "ping" }];
  const expected = Buffer.concat([Buffer.from("POST /fa/lobby HTTP/1.1\r\n\r\n"),
    frame({ command: "logIn", dname: "Alice", uid: 1, userId: "Alice", snum: vars.snum,
      faLaunch: f.sessions.rows[0].launchId, faFriends: [bob] }), ...packets.map(frame)]);
  const received = [];
  const echo = new Promise(resolve => socket.on("data", b => {
    received.push(b);
    if (Buffer.concat(received).length >= expected.length) resolve();
  }));
  socket.write(preamble.subarray(0, 4));
  socket.write(Buffer.concat([preamble.subarray(4), login.subarray(0, 3)]));
  socket.write(Buffer.concat([login.subarray(3), frame({ command: "bot_action", isBot: true }),
    ...packets.map(p => frame({ ...p, uid: 999, dname: "evil", isBot: true }))]));
  await echo;
  assert.deepEqual(Buffer.concat(received), expected);
  const closed = Promise.all([once(socket, "close"), once(f.connections[0], "close")]);
  const replacement = signed({ sessionId: "session-new" });
  const next = await f.play(replacement);
  await closed;
  assert.notEqual(next.vars.snum, vars.snum);
  assert.equal(f.sessions.rows.length, 1);
  assert.equal((await f.request("/play")).status, 403);
  assert.equal((await f.upgrade()).status, 403);
  assert.equal((await f.request("/api/profile")).status, 403);
  const retry = await f.upgrade(replacement);
  const bytes = [];
  retry.socket.on("data", b => bytes.push(b));
  const done = once(retry.socket, "close");
  retry.socket.write(Buffer.concat([preamble, login]));
  await done;
  assert.doesNotMatch(Buffer.concat(bytes).toString(), /logIn|Éve/);
});

test("game tickets bind to launch, expired, malformed and repeated logins fail closed", async () => {
  const live = { dname: "Alice", snum: "valid", userId: 7, launchId: "trusted", expiresAt: new Date(Date.now()+5000) };
  const scope = Buffer.from("POST /v26/game?guid=room&session=" + "x".repeat(43) + "&uid=evil HTTP/1.1\r\n\r\n");
  const game = new Protocol(live, [bob]);
  game.end(Buffer.concat([scope, frame({ command: "start_server_connect", userId: "evil", faLaunch: "evil" })]));
  const data = Buffer.concat(await game.toArray()).toString();
  assert.doesNotMatch(data, /evil/);
  assert.match(data, /"faLaunch":"trusted"/);
  assert.match(data, /"userId":"Alice"/);
  const login = frame({ command: "logIn", snum: "valid" });
  for (const bytes of [Buffer.from("00000x"), frame({ command: "logIn", snum: "foreign" }),
    Buffer.concat([login, login]), frame({ command: "join_game" }), login]) {
    const protocol = new Protocol(bytes === login ? { ...live, expiresAt: new Date(0) } : live, []);
    const failed = once(protocol, "error");
    protocol.end(Buffer.concat([preamble, bytes]));
    await failed;
  }
});

test("one save per Player, inventory isolation, confirmed reset fences old engine writes", async t => {
  const f = await fixture(t);
  await Promise.all([f.play(), f.play(), f.play(bobHeaders)]);
  assert.equal(f.users.rows.length, 2);
  const a = f.users.findOne({ playerId: alice });
  a.userWeaponsOwned.mortar = 11;
  f.users.findOne({ playerId: bob }).userWeaponsOwned.mortar = 77;
  const read = async headers => (await f.request("/api/profile?uid=" + bob + "&snum=evil", headers)).json();
  const profile = await read(signed());
  assert.equal(profile.playerId, alice);
  assert.equal(profile.userWeaponsOwned.mortar, 11);
  assert.equal(profile.serialNumber, undefined);
  assert.equal((await f.request("/api/profile", signed(), { uid: bob, gold: 0 })).status, 404);
  assert.equal((await f.request("/save/reset", signed(), { uid: bob })).status, 400);
  assert.equal((await f.request("/save/reset", signed(), { confirmed: true, uid: bob })).status, 204);
  assert.equal((await read(signed())).userWeaponsOwned.mortar, 99);
  assert.equal((await read(bobHeaders)).userWeaponsOwned.mortar, 77);
  assert.equal(f.users.rows.length, 2);
  assert.equal(f.users.findOne({ id: a.id }), undefined);
});

test("Friend rosters and invites are private, public matchmaking remains open", async t => {
  const f = await fixture(t);
  const headers = signed({ friendIds: [bob, alice] });
  await Promise.all([f.play(headers), f.play(bobHeaders), f.play(eveHeaders)]);
  const roster = async h => (await f.request("/api/friends", h)).json();
  assert.deepEqual(await roster(headers), [{ playerId: bob, dname: "Bob" }]);
  const invite = async recipient => (await f.request("/api/invites", headers, { recipient, room: "spoof" })).status;
  assert.equal(await invite(eve), 403);
  assert.equal(await invite(bob), 409);
  const { launchId } = f.sessions.findOne({ playerId: alice });
  f.sessions.insertOne({ launchId, playerId: alice, owner: true, gameId: "private", gameJoinExpiresAt: new Date(Date.now()+5000) });
  assert.equal(await invite(bob), 204);
  assert.deepEqual(await roster(bobHeaders), [{ playerId: alice, dname: "Alice", room: "private" }]);
  assert.deepEqual(await roster(signed({ playerId: bob, playerName: "Bob", sessionId: "session-b" })), []);
  const room = { fillPolicy: "human_only", faOwner: alice };
  assert.equal(canJoin(room, eve, []), false);
  assert.equal(canJoin(room, bob, [alice]), true);
  assert.equal(canJoin({ fillPolicy: "auto" }, eve, []), true);
  const publicView = publicPlayer({ gold: 50, userWeaponsOwned: {}, snum: "secret", currentPet: "1", ownedPets: { 1: {}, 2: {} } });
  assert.deepEqual(publicView.ownedPets, { 1: {} });
  for (const key of ["gold", "userWeaponsOwned", "snum"]) assert.ok(!(key in publicView));
});

test("internal health reports live TCP and MongoDB failures independently", async t => {
  const f = await fixture(t);
  async function check(status, storage, tcp) {
    const response = await f.request("/health", {});
    assert.equal(response.status, status);
    const result = AdapterHealthResponseSchema.parse(await response.json());
    assert.equal(result.status, status === 200 ? "ok" : "degraded");
    assert.deepEqual(result.checks, { storage, tcp });
  }
  await check(200, "ok", "ok");
  f.db.command = async () => { throw new Error("Mongo unavailable"); };
  await check(503, "error", "ok");
  f.db.command = async () => ({ ok: 1 });
  f.engine.close();
  await check(503, "ok", "error");
});

test("external assets, private services and no prohibited binaries", () => {
  const root = new URL("../", import.meta.url);
  const read = file => readFileSync(new URL(file, root), "utf8");
  const { assets } = AssetManifestSchema.parse(JSON.parse(read("assets.manifest.json")));
  assert.ok(assets.every(a => a.sourceUrl.startsWith("${FA_ASSET_CDN_BASE_URL}/wild-ones/")));
  for (const path of ["gamewo-v26.swf", "assets/json/", "images/", "ruffle/"]) assert.ok(assets.some(a => a.targetPath === path));
  assert.doesNotMatch(read("docker-compose.title.yml"), /^\s*ports:/m);
  for (const file of readdirSync(root, { recursive: true })) {
    assert.doesNotMatch(file, /\.(swf|warc(\.gz)?|exe|msi|dll|air|apk|wasm)$/i);
  }
});
