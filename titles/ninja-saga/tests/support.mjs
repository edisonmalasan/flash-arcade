import { sqliteStore } from "../adapter/sqlite.mjs";
import { once } from "node:events";

import { randomUUID } from "node:crypto";
import { signGatewayHeaders, signAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/admin-grants.js";
import assert from "node:assert/strict";

export const env = {
  FA_DOMAIN: "example.test",
  FA_ASSET_CDN_BASE_URL: "https://cdn.example.test/release/",
  FA_GATEWAY_HMAC_SECRET: "test-secret",
};

export function signed(player = "alice", session = "one", friends = [], overrides = {}) {
  return signGatewayHeaders({
    titleSlug: "ninja-saga", playerId: player, playerName: player, playerRole: "Player",
    sessionId: session, friendIds: friends, ...overrides,
  }, env.FA_GATEWAY_HMAC_SECRET);
}

export async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return "http://127.0.0.1:" + server.address().port;
}

export function database(t, path = ":memory:") {
  const db = sqliteStore(path, path === ":memory:");
  t.after(() => db.sqlite.close());
  return db;
}

export function grant(targetPlayerId, overrides = {}) {
  return {
    grantId: randomUUID(), titleSlug: "ninja-saga", adminPlayerId: randomUUID(), targetPlayerId,
    resourceKey: "tokens", amount: 3, reason: "Test award", ...overrides,
  };
}

export const authorize = body => signAdminGrantHeaders(body, env.FA_GATEWAY_HMAC_SECRET);

export async function send(base, body, status = 200, headers = authorize(body)) {
  const response = await fetch(base + "/_fa/internal/admin-grant", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const result = InternalAdminGrantResponseSchema.parse(await response.json());
  assert.equal(response.status, status, JSON.stringify(result));
  assert.equal(result.ok, status === 200);
  return result;
}
