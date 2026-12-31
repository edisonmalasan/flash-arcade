import test from "node:test";
import assert from "node:assert/strict";
import { Agent, createServer, request } from "node:http";
import { EventEmitter, once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { AdapterHealthResponseSchema, AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { gateway } from "../adapter/gateway.mjs";
import { endpoints, verify } from "../adapter/identity.mjs";
import { canJoin, current, evict, secureEngine, secureNamespace } from "../patches/realtime.mjs";
import { database, env, grant, listen, send, signed } from "./support.mjs";

if (process.env.FA_NS_LARAVEL) await import("./laravel.mjs");

const identity = headers => verify(Object.fromEntries(new Headers(headers)), env.FA_GATEWAY_HMAC_SECRET);

async function setup(t) {
  const db = database(t);
  db.engine = "mysql"; // Use the production health check label for this fixture.
  const deps = {};
  const down = new Set();
  const seen = [];
  for (const name of ["php", "pvp", "chat"]) {
    const server = createServer(async (req, res) => {
      const body = await Array.fromAsync(req);
      seen.push({ name, headers: req.headers, url: req.url, body: Buffer.concat(body) });
      if (req.url === "/_fa/internal/evict" && !down.has(name)) {
        return evict({ engine: { clients: {} } }, req, res, env.FA_GATEWAY_HMAC_SECRET);
      }
      res.writeHead(down.has(name) ? 503 : 200, { "set-cookie": "session_id=unsafe" });
      res.end("ok");
    });
    server.on("upgrade", (req, socket) => {
      seen.push({ name, headers: req.headers, url: req.url });
      socket.on("error", () => socket.destroy());
      socket.on("end", () => socket.destroy());
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      socket.pipe(socket);
      t.after(() => socket.destroy());
    });
    deps[name] = await listen(t, server);
  }
  const config = { ...env };
  const base = await listen(t, gateway(db, config, deps));
  const call = (path, headers = signed(), body) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST", headers, body,
  });
  const launch = async headers => {
    const resp = await call("/launch", headers);
    assert.equal(resp.status, 200);
    return resp.json();
  };
  return { db, seen, call, launch, config, down, base };
}

function upgrade(base, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request(base + path, { headers: { ...headers, connection: "Upgrade", upgrade: "websocket" } });
    req.on("response", response => { response.resume(); resolve(response.statusCode); });
    req.on("upgrade", (_, socket) => resolve(socket));
    req.on("error", reject);
    req.end();
  });
}

test("reject missing, expired, future, wrong-Title and tampered headers on all transports", async t => {
  const { base, call, seen } = await setup(t);
  // Keep the signed timestamps outside the acceptance window across all requests.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const now = Math.floor(Date.now() / 1000);
  for (const [headers, status] of [
    [{}, 401], [signed("alice", "one", [], { timestamp: now - 301 }), 403],
    [signed("alice", "one", [], { timestamp: now + 301 }), 403],
    [signed("alice", "one", [], { titleSlug: "wild-ones" }), 403],
    [{ ...signed(), "X-FA-Friend-Ids": "eve" }, 403],
    [{ ...signed(), "X-FA-Player-Id": "bob" }, 403],
    [{ ...signed(), "X-FA-Signature": "bad" }, 403],
  ]) {
    for (const path of ["/launch", "/amf", "/gateway.php", "/clan/auth/login", "/crew/player/crew", "/save/reset", "/pvp", "/chat"]) {
      assert.equal((await call(path, headers, path === "/launch" ? undefined : "body")).status, status, path);
    }
    for (const path of ["/pvp", "/chat"]) assert.equal(await upgrade(base, path, headers), status);
  }
  assert.equal(seen.length, 0);
});

test("authenticate AMF, clan, crew and polling, drop client identity and preserve binary bytes", async t => {
  const { call, launch, seen } = await setup(t);
  const headers = { ...signed(), cookie: "session_id=attacker", "x-fa-debug": "false" };
  delete headers["X-FA-Friend-Ids"];
  assert.equal((await call("/amf", headers, "unlaunched")).status, 403);
  await launch(headers);
  const body = Buffer.from([0, 3, 255, 32, 240, 0]);
  for (const path of ["/amf", "/gateway.php", "/clan/season", "/crew/season"]) {
    const response = await call(path + "?session_key=evil&user_id=99&account_id=4", headers, body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    const req = seen.at(-1);
    assert.equal(req.url, path);
    assert.deepEqual(req.body, body);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers["x-fa-debug"], undefined);
    assert.equal(identity(req.headers).player, "alice");
  }
  for (const service of ["pvp", "chat"]) {
    assert.equal((await call("/" + service + "/socket.io/?EIO=4&transport=polling&user_id=4")).status, 200);
    assert.equal(seen.at(-1).name, service);
    assert.equal(seen.at(-1).url, "/socket.io/?EIO=4&transport=polling");
  }
});

test("PHP closing its connection does not close the downstream connection", async t => {
  const php = await listen(t, createServer((req, res) => {
    req.resume();
    res.writeHead(200, {
      connection: "close, X-Private", "x-private": "upstream", "cache-control": "public",
      "content-type": "application/x-amf",
    });
    res.end("reply");
  }));
  const server = gateway(database(t), env, { php });
  const base = await listen(t, server);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const headers = signed();
  const launch = await fetch(base + "/launch", { headers });
  assert.equal(launch.headers.get("cache-control"), "no-store");
  await launch.json();
  for (const reused of [false, true]) {
    const req = request(base + "/amf", { agent, headers, method: "POST" });
    req.end("request");
    const [reply] = await once(req, "response");
    assert.equal(req.reusedSocket, reused);
    assert.equal(reply.headers["cache-control"], "no-store");
    assert.equal(reply.headers["x-private"], undefined);
    assert.equal(reply.headers["content-type"], "application/x-amf");
    assert.equal(Buffer.concat(await Array.fromAsync(reply)).toString(), "reply");
  }
});

test("a new launch rotates the native key, evicts both live sockets and prevents stale replay", async t => {
  const { base, launch, call } = await setup(t);
  const original = await launch();
  assert.equal((await launch()).session_key, original.session_key);
  const closed = [];
  for (const path of ["/pvp", "/chat"]) {
    const socket = await upgrade(base, path + "?transport=websocket&EIO=4", signed());
    t.after(() => socket.destroy());
    socket.write("echo");
    assert.equal(String((await once(socket, "data"))[0]), "echo");
    closed.push(once(socket, "close", { signal: AbortSignal.timeout(3000) }));
  }
  const next = await launch(signed("alice", "two"));
  await Promise.all(closed);
  assert.notEqual(next.session_key, original.session_key);
  assert.equal(next.account_id, original.account_id);
  assert.equal((await call("/launch")).status, 403);
  assert.equal((await call("/amf", signed(), "stale")).status, 403);
  assert.equal(await upgrade(base, "/chat", signed()), 403);
});

test("failed eviction rolls back level, XP, rank and receipt together", async t => {
  const { base, db, down, launch } = await setup(t);
  const player = randomUUID();
  const headers = signed(player, randomUUID());
  const save = await launch(headers);
  await db.query("INSERT INTO characters (user_id, fa_slot) VALUES (?, 1)", [save.account_id]);
  const before = await db.query("SELECT * FROM characters");
  const request = grant(player, { resourceKey: "level", characterId: String(before[0].id), amount: 85 });
  down.add("chat");
  assert.equal((await send(base, request, 503)).code, "GRANT_UNAVAILABLE");
  assert.deepEqual(await db.query("SELECT * FROM characters"), before);
  assert.deepEqual(await db.query("SELECT * FROM fa_grant_receipts"), []);
  assert.equal((await launch(headers)).session_key, save.session_key);
});

test("grants require both eviction acknowledgements, revoke guild tokens and close only the target bridges", async t => {
  const { base, db, down, seen, launch, call } = await setup(t);
  const player = randomUUID();
  const headers = signed(player, randomUUID());
  const other = signed(randomUUID(), randomUUID());
  const save = await launch(headers);
  const unaffected = await launch(other);
  for (const guild of ["clan", "crew"]) {
    await db.query("INSERT INTO " + guild + "_auth_tokens VALUES (?), (?)", [save.account_id, unaffected.account_id]);
  }
  const bridges = [];
  for (const path of ["/pvp", "/chat"]) {
    for (const owner of [headers, other]) {
      const socket = await upgrade(base, path + "?transport=websocket&EIO=4", owner);
      t.after(() => socket.destroy());
      socket.resume();
      bridges.push({ socket, owner });
    }
  }
  const award = grant(player);
  down.add("chat");
  assert.equal((await send(base, award, 503)).code, "GRANT_UNAVAILABLE");
  assert.deepEqual(await launch(headers), save);
  assert.deepEqual(await db.query("SELECT * FROM fa_grant_receipts"), []);
  down.clear();
  seen.length = 0;
  const closed = bridges.filter(b => b.owner === headers)
    .map(b => once(b.socket, "close", { signal: AbortSignal.timeout(3000) }));
  assert.equal((await send(base, award)).idempotentReplay, false);
  await Promise.all(closed);
  assert.deepEqual(seen.map(r => r.name).sort(), ["chat", "pvp"]);
  assert.ok(seen.every(r => r.headers["x-fa-session-hash"] === identity(headers).session));
  for (const { socket, owner } of bridges) if (owner === other) {
    socket.write("echo");
    assert.equal(String((await once(socket, "data"))[0]), "echo");
  }
  for (const guild of ["clan", "crew"]) {
    const rows = await db.query("SELECT user_id FROM " + guild + "_auth_tokens");
    assert.deepEqual(rows.map(r => r.user_id), [unaffected.account_id]);
  }
  assert.equal((await call("/launch", headers)).status, 403);
  assert.equal((await call("/amf", headers, "stale")).status, 403);
  assert.equal(await upgrade(base, "/pvp", headers), 403);
  const fresh = signed(player, randomUUID());
  const updated = await launch(fresh);
  assert.notEqual(updated.session_key, save.session_key);
  assert.equal(updated.tokens, 3);
  assert.equal((await send(base, award)).idempotentReplay, true);
  assert.deepEqual(await launch(fresh), updated);
  assert.deepEqual(await launch(other), unaffected);
});

test("one canonical save, six native slots, strict owner check and scoped confirmed reset", async t => {
  const { launch, call, db } = await setup(t);
  const a = await launch();
  const bob = signed("bob", "other");
  const b = await launch(bob);
  const add = (owner, slot) => db.query("INSERT INTO characters (name,user_id,fa_slot) VALUES ('shinobi',?,?)", [owner, slot]);
  for (let i = 1; i <= 6; i++) await add(a.account_id, i);
  await assert.rejects(add(a.account_id, 7), /CHECK/);
  await assert.rejects(add(a.account_id, 1), /UNIQUE/);
  await add(b.account_id, 1);
  const victim = (await launch(bob)).characters[0];
  assert.equal((await launch()).characters.length, 6);
  await assert.rejects(current(db, identity(signed()), victim.id), { status: 403 });
  assert.equal((await current(db, identity(bob), victim.id)).id, b.account_id);
  const headers = { ...signed(), "content-type": "application/json" };
  for (const confirmed of [false, "true", 1, undefined]) {
    assert.equal((await call("/save/reset", headers, JSON.stringify({ confirmed }))).status, 400);
  }
  assert.equal((await launch()).characters.length, 6);
  assert.equal((await call("/save/reset", headers, JSON.stringify({ confirmed: true, user_id: b.account_id }))).status, 200);
  assert.equal((await call("/launch")).status, 403);
  const clean = await launch(signed("alice", "three"));
  assert.equal(clean.account_id, a.account_id);
  assert.deepEqual(clean.characters, []);
  assert.deepEqual((await launch(bob)).characters, [victim]);
});

test("Engine.IO binds sid and rechecks ownership on auth and stale packets", async t => {
  const { db, launch } = await setup(t);
  const a = await launch();
  await launch(signed("bob", "other"));
  await db.query("INSERT INTO characters (user_id,fa_slot) VALUES (?,1)", [a.account_id]);
  const engine = { clients: {}, use(fn) { this.check = fn; } };
  secureEngine({ engine }, db, env.FA_GATEWAY_HMAC_SECRET);
  const req = { headers: identity(signed()).signed, _query: {} };
  const check = request => new Promise(resolve => engine.check(request, {}, resolve));
  assert.equal(await check(req), undefined);
  engine.clients.abc = { request: req };
  assert.ok(await check({ headers: identity(signed("bob", "other")).signed, _query: { sid: "abc" } }));
  const fake = owner => {
    const socket = {
      request: { fa: identity(owner) }, conn: new EventEmitter(), connected: true, once(_, cb) { this.cleanup = cb; },
      use(fn) { this.packet = fn; }, disconnect() { this.connected = false; this.cleanup(); },
    };
    secureNamespace({ use(fn) { fn(socket, assert.ifError); } }, db);
    t.after(() => socket.cleanup());
    return socket;
  };
  const emit = async (socket, event, data) => {
    let accepted = false;
    socket.packet([event, data], () => { accepted = true; });
    await new Promise(resolve => setImmediate(resolve));
    return accepted;
  };
  assert.equal(await emit(fake(signed("bob", "other")), "auth", { character_id: 1, session_key: a.session_key }), false);
  const socket = fake(signed());
  const packet = { character_id: 1, session_key: "forged", account_id: 99 };
  assert.ok(await emit(socket, "System.auth", packet));
  assert.equal(packet.session_key, a.session_key);
  assert.equal(packet.account_id, a.account_id);
  assert.ok(await emit(socket, "Battle.startMatchMaking"));
  await launch(signed("alice", "new-session"));
  assert.equal(await emit(socket, "Room.create"), false);
  assert.equal(socket.connected, false);
});

test("idle checks never overlap or survive a failed namespace handshake", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let checks = 0;
  const db = { queryOne() { checks++; return new Promise(() => {}); } };
  const socket = Object.assign(new EventEmitter(), {
    conn: new EventEmitter(), request: { fa: identity(signed()) }, use() {},
  });
  secureNamespace({ use(fn) { fn(socket, assert.ifError); } }, db);
  t.mock.timers.tick(6000);
  assert.equal(checks, 1);
  socket.conn.emit("close");
  assert.equal(socket.fa.sockets.size, 0);
  assert.equal(socket.conn.listenerCount("close"), 0);
});

test("private duels require mutual Friends while public matches remain open", async t => {
  const { db, launch, call } = await setup(t);
  const alice = signed("alice", "one", ["bob"]);
  const bob = signed("bob", "other", ["alice"]);
  await launch(alice);
  await launch(bob);
  const host = { fa: identity(alice) };
  const guest = { fa: identity(bob) };
  const stranger = { fa: identity(signed("eve", "3")) };
  const room = { host: { socket: host }, password: "private" };
  assert.ok(canJoin(room, guest));
  assert.ok(!canJoin(room, stranger));
  assert.ok(canJoin({ host: room.host }, stranger));
  await call("/clan/season", signed(), "{}");
  await current(db, host.fa);
  assert.deepEqual(host.fa.friends, []);
  assert.ok(!canJoin(room, guest));
});

test("checkVersion configuration depends only on HTTPS CDN and Title domain", async t => {
  const { launch } = await setup(t);
  const result = await launch({ ...signed(), "x-forwarded-host": "malicious.test" });
  assert.equal(result.cdn, "https://cdn.example.test/release/ninja-saga/");
  assert.equal(result.pvp_socket, "wss://ninja-saga.play.example.test/pvp");
  assert.equal(result.chat_socket, "wss://ninja-saga.play.example.test/chat");
  assert.throws(() => endpoints({ ...env, FA_DOMAIN: "attacker.test/path" }));
  assert.throws(() => endpoints({ ...env, FA_ASSET_CDN_BASE_URL: "http://cdn.example.test" }));
});

test("no Filament, local authentication, arbitrary proxy or import routes", async t => {
  const { call, launch, seen } = await setup(t);
  await launch();
  for (const path of ["/admin", "/admin/login", "/admin/announce", "/login", "/register", "/import", "/save/import", "/up", "/socket.io/", "/chat/admin"]) {
    for (const body of [undefined, "payload"]) assert.equal((await call(path, signed(), body)).status, 404);
  }
  assert.equal(seen.length, 0);
});

test("internal health reports MySQL, Laravel, PvP, chat and asset failures independently", async t => {
  const { call, config, down, db } = await setup(t);
  const query = db.query;
  for (const failed of [null, "mysql", "php", "pvp", "chat", "assets"]) {
    down.clear();
    down.add(failed);
    config.FA_ASSET_CDN_BASE_URL = failed === "assets" ? "" : env.FA_ASSET_CDN_BASE_URL;
    db.query = failed === "mysql" ? async () => { throw Error("offline"); } : query;
    const response = await call("/health", {});
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.status, failed ? 503 : 200);
    const payload = AdapterHealthResponseSchema.parse(await response.json());
    assert.equal(payload.status, failed ? "degraded" : "ok");
    assert.equal(payload.titleSlug, "ninja-saga");
    assert.deepEqual(Object.keys(payload.checks).filter(key => payload.checks[key] === "error"), failed ? [failed] : []);
  }
});

test("Caddy clears spoofed headers and seeds an empty Friend list before forward auth", () => {
  const snippet = readFileSync(new URL("../Caddyfile.snippet", import.meta.url), "utf8");
  const directives = snippet.replace(/#.*$/gm, "").replace(/\s+/g, " ");
  assert.ok(directives.includes('handle { route { request_header -X-FA-* request_header X-FA-Friend-Ids "" forward_auth api:4000 {'));
  assert.match(directives, /copy_headers [^}]*X-FA-Friend-Ids [^}]*} reverse_proxy title-ninja-saga:5059 \{ header_up -Cookie/);
});

test("external client and asset packs only, private services with no published ports", () => {
  const dir = new URL("../", import.meta.url);
  const read = path => readFileSync(new URL(path, dir), "utf8");
  const { assets } = AssetManifestSchema.parse(JSON.parse(read("assets.manifest.json")));
  const origin = read("Caddyfile.assets");
  const packs = assets.filter(asset => asset.kind === "data-pack").map(asset => "/ninja-saga/" + asset.targetPath + "*");
  assert.deepEqual(origin.match(/\/ninja-saga\/[\w/]+\*/g)?.sort(), packs.sort());
  assert.match(origin, /Cache-Control "private, max-age=86400"\s+match status 200 206 304/);
  assert.match(origin, /handle_errors\s*\{\s*header Cache-Control "no-store"/);
  assert.match(origin, /encode @text gzip/);
  for (const name of ["NinjaSage.swf", "NSCUSTOM.exe", "Adobe AIR/Versions/1.0/", "enemy/", "skills/", "items/", "mission/", "pets/", "sounds/", "swfpanels/"]) {
    assert.ok(assets.some(a => a.targetPath === name && a.sourceUrl.startsWith("${FA_ASSET_CDN_BASE_URL}/ninja-saga/")));
  }
  assert.deepEqual(readdirSync(dir, { recursive: true }).filter(p => /\.(swf|warc(?:\.gz)?|exe|dll|msi|apk|air)$/i.test(p)), []);
  assert.doesNotMatch(read("docker-compose.title.yml"), /^\s*ports:/m);
  assert.match(read("Caddyfile.snippet"), /handle \/health\*[\s\S]*404/);
  assert.match(read("Caddyfile.snippet"), /handle \/_fa\/internal\*\s*\{\s*respond "Not Found" 404/);
});
