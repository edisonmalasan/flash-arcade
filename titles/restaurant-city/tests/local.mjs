// Optional loopback check using a prepared, disposable local installation.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { signGatewayHeaders, signAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { AdapterHealthResponseSchema, InternalAdminGrantResponseSchema } from "../../../packages/shared/dist/index.js";

async function withRunner(work) {
  const child = fork(new URL("../local.mjs", import.meta.url), [], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
  const exit = once(child, "exit");
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const match = line.match(/^Restaurant City listening at (http:\/\/127\.0\.0\.1:\d+)$/);
      if (match) return await work(match[1]);
    }
    assert.fail("Local runner exited before startup");
  } finally {
    if (child.connected) child.disconnect();
    const [code] = await exit;
    assert.equal(code, 0);
  }
}

test("live loopback launch, native RPC, grant, revocation, restart and replay", { timeout: 60000 }, async () => {
  assert.equal(process.env.FA_RC_TEST_DATABASE, "disposable");
  const secret = process.env.FA_GATEWAY_HMAC_SECRET;
  const player = {
    playerId: randomUUID(), sessionId: randomUUID(), playerName: "GrantTest",
    playerRole: "Player", titleSlug: "restaurant-city", friendIds: [],
  };
  const body = {
    grantId: randomUUID(), adminPlayerId: randomUUID(), targetPlayerId: player.playerId,
    titleSlug: player.titleSlug, resourceKey: "playfish_cash", amount: 3, reason: "Local restart test",
  };
  const grant = async base => {
    const result = await fetch(base + "/_fa/internal/admin-grant", {
      method: "POST", body: JSON.stringify(body),
      headers: { ...signAdminGrantHeaders(body, secret), "Content-Type": "application/json" },
    });
    return InternalAdminGrantResponseSchema.parse(await result.json());
  };
  async function launch(base) {
    const headers = signGatewayHeaders(player, secret);
    const page = await fetch(base + "/game.html", { headers });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\/ruffle\/ruffle.js/);
    const response = await fetch(base + "/__api/game/claim", {
      method: "POST", headers: { ...headers, "X-RC-Claim": "1" },
    });
    assert.equal(response.status, 200);
    const { tab } = await response.json();
    const rpc = type => fetch(base + "/g/rpc/" + tab + "/cooking", {
      headers, method: "POST", body: Buffer.from([0, type, 0]),
    });
    const init = await rpc(1);
    assert.equal(init.status, 200);
    assert.equal(Buffer.from(await init.arrayBuffer())[1], 1);
    return rpc;
  }

  let receipt;
  await withRunner(async base => {
    const health = await fetch(base + "/health");
    const { checks } = AdapterHealthResponseSchema.parse(await health.json());
    assert.equal(checks.storage, "ok");
    assert.equal(health.status, checks.assets === "ok" ? 200 : 503);
    assert.equal((await fetch(base + "/game.html")).status, 401);
    assert.equal((await grant(base)).code, "GAME_SAVE_NOT_FOUND");
    const rpc = await launch(base);
    assert.deepEqual(Buffer.from(await (await rpc(248)).arrayBuffer()), Buffer.from([0, 248, 129, 122]));
    receipt = await grant(base);
    assert.equal(receipt.afterBalance, 253);
    assert.equal(receipt.idempotentReplay, false);
    assert.equal((await rpc(5)).status, 403);
  });

  await withRunner(async base => {
    player.sessionId = randomUUID();
    const rpc = await launch(base);
    assert.deepEqual(await grant(base), { ...receipt, idempotentReplay: true });
    assert.deepEqual(Buffer.from(await (await rpc(248)).arrayBuffer()), Buffer.from([0, 248, 129, 125]));
  });
});
