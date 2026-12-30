// Optional integration test against an isolated disposable instance, bypassing Caddy.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signAdminGrantHeaders, signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";

const origin = "http://127.0.0.1:" + (process.env.PORT || 5054);
const secret = process.env.FA_GATEWAY_HMAC_SECRET;
assert.ok(secret, "Set the disposable instance's gateway secret");

function player() {
  const id = randomUUID();
  let token;
  const identity = { titleSlug: "backyard-monsters", playerName: id.slice(0, 12),
    playerRole: "Player", playerId: id, sessionId: randomUUID(), friendIds: [] };
  const headers = () => ({
    ...signGatewayHeaders(identity, secret),
    ...(token && { Authorization: "Bearer " + token }),
  });
  async function request(path, body, expected = 200) {
    const response = await fetch(origin + path, {
      method: body ? "POST" : "GET",
      headers: { ...headers(), ...(body && { "Content-Type": "application/json" }) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expected, path + " returned " + response.status);
    if (expected !== 200) return;
    const result = await response.json();
    assert.ok(!result.error, path + " " + result.error);
    if (result.token) token = result.token;
    return result;
  }
  async function relaunch() {
    identity.sessionId = randomUUID();
    token = null;
    await request("/launch");
  }
  return { id, identity, headers, request, relaunch };
}

const adminPlayerId = randomUUID();
async function issue(targetPlayerId, resourceKey, grantId, expected = 200, amount = 25) {
  const body = { titleSlug: "backyard-monsters", grantId, adminPlayerId, targetPlayerId,
    resourceKey, amount, reason: "Isolated live smoke test", itemId: null, characterId: null };
  const response = await fetch(origin + "/_fa/internal/admin-grant", {
    method: "POST", headers: { "Content-Type": "application/json", ...signAdminGrantHeaders(body, secret) },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

const a = player(), b = player();
a.identity.friendIds = [b.id];
const build = { type: "build", baseid: "0", userid: "9000", mapversion: "1" };
assert.equal((await a.request("/health")).status, "ok");
for (const path of ["/launch", "/chat", "/api/v1/friends"]) {
  assert.equal((await fetch(origin + path)).status, 401);
}
await a.request("/launch");
await b.request("/launch");
assert.equal((await issue(a.id, "shiny", randomUUID(), 404)).code, "GAME_SAVE_NOT_FOUND");
assert.equal((await issue(a.id, "points", randomUUID(), 400)).code, "UNKNOWN_RESOURCE");
const info = await a.request("/api/v1/player/getinfo", { token: "spoof", email: "other" });
const [own, repeated] = await Promise.all([a.request("/base/load", build), a.request("/base/load", build)]);
const other = await b.request("/base/load", build);
assert.equal(own.userid, info.userId);
assert.equal(own.basesaveid, repeated.basesaveid);
assert.notEqual(own.basesaveid, other.basesaveid);
const save = { basesaveid: String(own.basesaveid), baseid: own.baseid, points: "12", basevalue: "30" };
await a.request("/base/save", save);
assert.equal((await a.request("/base/load", build)).points, "12");
await b.request("/base/save", save, 403);
await b.request("/base/save/", save, 404);
await b.request("/BASE/SAVE", save, 404);
await b.request("/base/load", { ...build, baseid: own.baseid }, 403);
await b.request("/worldmapv2/transferassets", { frombaseid: own.baseid, tobaseid: other.baseid }, 403);
await b.request("/api/v1/gifts/send", { recipients: [own.userid] }, 403);
await b.request("/api/v1/player/register", {}, 404);
await b.request("/save/import", {}, 404);
assert.deepEqual((await a.request("/api/v1/friends")).friends.map(f => f.user_id), [other.userid]);
const gifts = await a.request("/api/v1/gifts/send", { recipients: "all" });
assert.deepEqual(gifts.sent, [other.userid]);
const neighbors = await a.request("/api/v1/bm/neighbours/get", {});
assert.deepEqual(neighbors.bases.map(row => row.userid), [other.userid]);
const npc = await a.request("/base/load", { ...build, type: "wmview", baseid: "1" });
assert.equal(npc.userid, 0);
const view = await a.request("/base/load", { ...build, type: "view", baseid: other.baseid });
assert.equal(view.credits, undefined);
a.identity.friendIds = [];
await a.request("/base/load", { ...build, type: "view", baseid: other.baseid }, 403);

const chat = await new Promise((resolve, reject) => {
  const socket = new WebSocket(origin.replace("http:", "ws:") + "/chat", { headers: a.headers() });
  const timer = setTimeout(() => { socket.close(); reject(Error("chat timeout")); }, 5000);
  socket.onopen = () => socket.send(JSON.stringify({ type: "auth", userId: own.userid, token: own.chattoken }));
  socket.onerror = () => reject(Error("chat upgrade failed"));
  socket.onmessage = event => {
    clearTimeout(timer);
    if (JSON.parse(event.data).type === "auth_ok") resolve(socket);
    else reject(Error("chat auth failed"));
  };
});

const closed = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error("chat remained active after grant")), 5000);
  chat.onclose = event => { clearTimeout(timer); resolve(event.code); };
});
const grantId = randomUUID();
const results = await Promise.all([issue(a.id, "shiny", grantId), issue(a.id, "shiny", grantId)]);
assert.deepEqual(results.map(r => r.idempotentReplay).sort(), [false, true]);
assert.equal(await closed, 1008);
assert.equal((await issue(b.id, "shiny", grantId, 409)).code, "GRANT_ID_CONFLICT");
await a.request("/base/save", save, 401);
await a.request("/launch", undefined, 401);
await a.relaunch();
assert.equal((await a.request("/base/load", build)).credits, own.credits + 25);
assert.equal((await issue(a.id, "r1", randomUUID(), 409, 10001)).code, "BALANCE_CAP_EXCEEDED");
for (const key of ["r1", "r2", "r3", "r4"]) {
  const result = await issue(a.id, key, randomUUID());
  assert.equal(result.afterBalance, own.resources[key] + 25);
}
await a.relaunch();
const granted = await a.request("/base/load", build);
for (const key of ["r1", "r2", "r3", "r4"]) assert.equal(granted.resources[key], own.resources[key] + 25);
assert.equal(granted.points, "12");
assert.deepEqual(granted.buildingdata, own.buildingdata);
assert.deepEqual((await b.request("/base/load", build)).resources, other.resources);
await a.request("/save/reset", { confirm: "RESET", userid: other.userid });
assert.equal((await issue(a.id, "shiny", grantId)).idempotentReplay, true);
assert.notEqual((await a.request("/base/load", build)).baseid, own.baseid);
assert.equal((await b.request("/base/load", build)).baseid, other.baseid);
const replacement = player();
replacement.identity.playerId = a.id;
await replacement.request("/launch");
await a.request("/base/load", build, 401);
console.log("PASS - live BYM HTTP, saves, Friends, NPC, chat, grants, replay, reset and session replacement");
