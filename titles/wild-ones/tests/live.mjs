// Optional smoke test for a disposable local runner. Uses its pinned ws client.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { frame } from "../adapter/bridge.mjs";

const env = process.env;
const data = resolve(env.FA_WILD_ONES_DATA_DIR || join(tmpdir(), "fa-wild-ones-local"));
const load = createRequire(join(data, "server-94c6a6b/web/package.json"));
const WebSocket = load("ws");
const secret = env.FA_GATEWAY_HMAC_SECRET;
const origin = env.TITLE_ORIGIN || "http://wild-ones.play.localhost:" + (env.FA_EDGE_PORT || 8080);
const address = "127.0.0.1:" + (env.FA_WILD_ONES_PORT || env.PORT || 5058);
const base = "http://" + address;
const playerId = randomUUID();
const titleSlug = "wild-ones";
const playerName = "Smoke" + playerId.slice(0, 8);
const headers = signGatewayHeaders({ playerId, titleSlug, playerName, playerRole: "Player",
  friendIds: [], sessionId: randomUUID() }, secret);
const grant = { grantId: randomUUID(), adminPlayerId: randomUUID(), targetPlayerId: playerId,
  titleSlug, resourceKey: "gold", amount: 50, reason: "Local smoke test" };

async function send(body, status) {
  const response = await fetch(base + "/_fa/internal/admin-grant", {
    method: "POST", headers: { ...signAdminGrantHeaders(body, secret), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

async function login() {
  const page = await (await fetch(base + "/play", { headers })).text();
  const { snum } = JSON.parse(/const parameters = (.*);/.exec(page)[1]);
  const ws = new WebSocket("ws://" + address + "/socket", { headers, origin });
  const signal = AbortSignal.timeout(5000);
  await once(ws, "open", { signal });
  const response = new Promise((resolve, reject) => {
    signal.onabort = () => reject(signal.reason);
    let buffer = Buffer.alloc(0);
    ws.on("message", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      const start = buffer.indexOf("\r\n\r\n") + 4;
      if (start < 4 || buffer.length < start + 6) return;
      const end = start + 6 + Number(buffer.toString("ascii", start, start + 6));
      if (buffer.length >= end) resolve(JSON.parse(buffer.toString("utf8", start + 6, end)));
    });
  });
  ws.send(Buffer.from("POST /fa/lobby HTTP/1.1\r\n\r\n"));
  ws.send(frame({ command: "logIn", dname: "spoof", snum }));
  const player = await response;
  assert.equal(player.command, "setPlayer");
  assert.equal(player.dname, playerName);
  assert.equal(player.faGrants, undefined);
  assert.equal(player.faLastGrant, undefined);
  return { ws, player };
}

async function disconnect(ws) {
  const closed = once(ws, "close");
  ws.close();
  await closed;
}

assert.equal((await fetch(base + "/health")).status, 200);
assert.equal((await send(grant, 404)).code, "GAME_SAVE_NOT_FOUND");
const first = await login();
try {
  assert.equal((await send(grant, 409)).code, "ACTIVE_SESSION_CONFLICT");
} finally { await disconnect(first.ws); }
const credited = await send(grant, 200);
assert.equal(credited.beforeBalance, first.player.gold);
assert.equal(credited.idempotentReplay, false);
assert.equal((await send(grant, 200)).idempotentReplay, true);
const treats = await send({ ...grant, grantId: randomUUID(), resourceKey: "treats", amount: 3 }, 200);
const second = await login();
try {
  assert.equal(second.player.gold, first.player.gold + 50);
  assert.equal(second.player.treats, first.player.treats + 3);
  assert.equal(second.player.treats, treats.afterBalance);
  assert.equal((await send(grant, 200)).idempotentReplay, true);
} finally { await disconnect(second.ws); }
console.log("PASS health, missing save, WebSocket login, active conflict, gold, treats, replay and native reload");
