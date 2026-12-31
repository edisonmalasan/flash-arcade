import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { frame, Protocol } from "../adapter/bridge.mjs";
import { gamePage } from "../adapter/page.mjs";
import { mongoStore } from "../adapter/store.mjs";
import { fixture, signed } from "./fixture.mjs";

test("only successful static responses are privately cacheable", async t => {
  const f = await fixture(t);
  const asset = await f.request("/images/rabbit.png?ignored");
  assert.equal(asset.status, 302);
  assert.equal(asset.headers.get("cache-control"), "private, max-age=86400");
  await f.play();
  for (const path of ["/health", "/play", "/api/profile", "/api/friends", "/_fa/internal/admin-grant",
    "/assets/forbidden.php", "/assets/%2e%2e/secret", "/images/no.zip"]) {
    const res = await f.request(path);
    assert.equal(res.headers.get("cache-control"), "no-store", path);
  }
  assert.match((await f.upgrade({})).headers, /Cache-Control: no-store/i);
});

test("local assets negotiate gzip, revalidate without bodies and invalidate on replacement", async t => {
  const assets = await mkdtemp(join(import.meta.dirname, ".assets-"));
  t.after(() => rm(assets, { recursive: true, force: true }));
  const f = await fixture(t, undefined, { assets });
  const path = "/assets/json/With%20Space.dat";
  const file = join(assets, "assets/json/With Space.dat");
  await mkdir(join(assets, "assets/json"), { recursive: true });
  const body = JSON.stringify({ value: "x".repeat(4096) });
  await writeFile(file, body);
  const get = (encoding, tag) => f.request(path, { ...signed(), "accept-encoding": encoding,
    ...(tag && { "if-none-match": tag }) });
  const responses = await Promise.all([get("br, gzip"), get("gzip;q=0.8")]);
  for (const res of responses) {
    assert.equal(res.headers.get("cache-control"), "private, max-age=86400");
    assert.equal(res.headers.get("vary"), "Accept-Encoding");
    assert.equal(res.headers.get("content-encoding"), "gzip");
    assert.equal(await res.text(), body);
  }
  const tag = responses[0].headers.get("etag");
  assert.match(tag, /^W\//);
  for (const value of [tag, "*", '"stale", ' + tag.slice(2)]) {
    const hit = await get("gzip", value);
    assert.equal(hit.status, 304);
    assert.equal(hit.headers.get("etag"), tag);
    assert.equal(await hit.text(), "");
  }
  const plain = await get("gzip;q=0, *;q=1");
  assert.equal(plain.headers.get("content-encoding"), null);
  assert.equal(await plain.text(), body);
  await writeFile(file, "[]");
  const changed = await get("gzip", tag);
  assert.notEqual(changed.headers.get("etag"), tag);
  assert.equal(await changed.text(), "[]");
  for (const res of [await f.request(path, {}), await f.request("/images/missing.png")]) {
    assert.ok([401, 404].includes(res.status));
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("many partial writes preserve UTF-8 frame lengths and following packets", async () => {
  const protocol = new Protocol({}, []);
  const ping = frame({ command: "ping", payload: "🌟".repeat(4096) });
  const preamble = Buffer.from("POST /fa/lobby HTTP/1.1\r\n\r\n");
  const bytes = Buffer.concat([preamble, ping, ping]);
  const output = protocol.toArray();
  for (let i = 0; i < bytes.length; i += 7) protocol.write(bytes.subarray(i, i + 7));
  protocol.end();
  assert.deepEqual(Buffer.concat(await output), bytes);
  assert.throws(() => frame({ payload: "🌟".repeat(250000) }), /Oversize/);
});

test("invitation cleanup has a sender index and an empty roster needs no queries", async () => {
  const indexes = [];
  const store = mongoStore({ collection: name => ({
    createIndex: keys => { if (name === "invites") indexes.push(keys); }
  }) }, {});
  await store.init();
  assert.ok(indexes.some(keys => Object.keys(keys)[0] === "sender"));
  assert.deepEqual(await store.friends({ playerId: "a", friendIds: [] }), []);
});

test("page script selects adaptive Ruffle quality and skips unchanged or hidden roster polls", async () => {
  const html = gamePage({ dname: "Alice", snum: "s" }, "https://wild-ones.play.arcade.test",
    "https://cdn.test/wild-ones");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const run = async (navigator, initialHidden = false) => {
    let rebuilds = 0;
    let fetches = 0;
    let payload = "[]";
    let tick;
    const friends = { value: "", options: [], replaceChildren(...opts) { rebuilds++; this.options = opts; },
      add(opt) { this.options.push(opt); } };
    const invite = { disabled: false, onclick: null };
    const status = { textContent: "" };
    const name = { textContent: "" };
    const els = { "#friends": friends, "#invite": invite, "#status": status, "#name": name };
    const document = { hidden: initialHidden, querySelector: sel => els[sel] };
    const window = {};
    window.parent = window;
    class Option { constructor(text, value) { this.text = text; this.value = value; } }
    const ctx = {
      window, document, navigator, Option,
      location: { protocol: "https:", hostname: "wild-ones.play.arcade.test", host: "wild-ones.play.arcade.test", port: "" },
      fetch: async () => { fetches++; return { ok: true, text: async () => payload }; },
      setInterval: fn => { tick = fn; return 1; }
    };
    runInNewContext(script, ctx);
    await new Promise(resolve => setImmediate(resolve));
    const initialRebuilds = rebuilds;
    document.hidden = true;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fetches, 1);
    document.hidden = false;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fetches, 2);
    assert.equal(rebuilds, initialRebuilds);
    payload = JSON.stringify([{ playerId: "b", dname: "Bob" }]);
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rebuilds, initialRebuilds + 1);
    return ctx.window.RufflePlayer.config;
  };
  const low = await run({ hardwareConcurrency: 4, deviceMemory: 8 });
  assert.equal(low.quality, "low");
  assert.equal(low.logLevel, "error");
  const memLow = await run({ hardwareConcurrency: 8, deviceMemory: 4 });
  assert.equal(memLow.quality, "low");
  const medium = await run({ hardwareConcurrency: 8, deviceMemory: 8 });
  assert.equal(medium.quality, "medium");
  const noMem = await run({ hardwareConcurrency: 8 });
  assert.equal(noMem.quality, "medium");
});
