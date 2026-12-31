import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { indexAssets } from "../adapter/assets.mjs";
import { createAdapter } from "../adapter/http.mjs";

test("only authenticated, indexed assets can be cached and conditionally reused", async t => {
  const root = await mkdtemp(join(tmpdir(), "restaurant-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const text = Buffer.from("fixture data ".repeat(500));
  for (const [dir, names] of Object.entries({
    data: ["menu[1].xml", "model.bin"], swf: ["game.swf"], ruffle: ["ruffle.js", "core.wasm"],
  })) {
    await mkdir(join(root, dir));
    for (const name of names) await writeFile(join(root, dir, name), text);
  }
  const files = await indexAssets(root);
  const secret = "cache-test";
  const signed = signGatewayHeaders({
    titleSlug: "restaurant-city", playerRole: "Player", playerId: "alice",
    playerName: "Alice", sessionId: "one", friendIds: [],
  }, secret);
  const server = createAdapter({
    secret, files, checkAssets() {},
    store: { check() {}, current() {}, rpc: () => text },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  async function send(path, headers = {}, method = "GET", auth = true) {
    const req = request({
      hostname: "127.0.0.1", port: server.address().port, method, path,
      headers: { ...(auth ? signed : {}), ...headers },
    });
    req.end();
    const [res] = await once(req, "response");
    const parts = [];
    for await (const chunk of res) parts.push(chunk);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) };
  }

  const gzip = { "Accept-Encoding": "br, GZip;q=0.8" };
  for (const path of ["/project/cooking/menu.xml?v=2", "/model.bin", "/game.swf", "/ruffle/ruffle.js", "/ruffle/core.wasm"]) {
    const first = await send(path, gzip);
    assert.equal(first.status, 200);
    assert.equal(first.headers["cache-control"], "private, max-age=86400");
    assert.equal(first.headers.vary, "Accept-Encoding");
    assert.equal(first.headers["content-encoding"], "gzip");
    assert.deepEqual(gunzipSync(first.body), text);
    const { etag } = first.headers;
    assert.ok(etag);
    const conditional = { ...gzip, "If-None-Match": '"other", W/' + etag };
    const hit = await send(path, conditional);
    assert.equal(hit.status, 304);
    assert.equal(hit.body.length, 0);
    assert.equal(hit.headers.etag, etag);
    assert.equal(hit.headers.vary, first.headers.vary);
    assert.equal(hit.headers["cache-control"], first.headers["cache-control"]);
    const denied = await send(path, conditional, "GET", false);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers["cache-control"], "no-store");
    const raw = await send(path, { "Accept-Encoding": "gzip;q=0, *;q=1", "If-None-Match": etag });
    assert.equal(raw.status, 200);
    assert.equal(raw.headers["content-encoding"], undefined);
    assert.deepEqual(raw.body, text);
    assert.notEqual(raw.headers.etag, etag);
    assert.equal((await send(path, { "If-None-Match": "*" })).status, 304);
  }
  for (const [path, status, method] of [
    ["/game.html", 200], ["/health", 200], ["/crossdomain.xml", 200],
    ["/__api/game/claim", 200], ["/g/rpc/" + "0".repeat(32) + "/cooking", 200, "POST"],
    ["/missing.xml", 404], ["/_fa/game.swf", 404], ["/_fa/internal/game.swf", 404],
    ["/__api/game/game.swf", 404], ["/g/rpc/game.swf", 403],
  ]) {
    const res = await send(path, { ...gzip, "If-None-Match": "*" }, method);
    assert.equal(res.status, status, path);
    assert.equal(res.headers["cache-control"], "no-store", path);
    assert.equal(res.headers.etag, undefined);
    if (path === "/game.html") assert.match(gunzipSync(res.body).toString(), /ruffle\.js/);
  }
});
