import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { AssetManifestSchema } from "../../../packages/shared/dist/index.js";
import { patchEngine } from "../patches/client.mjs";
import { lookup } from "../adapter/assets.mjs";
import manifest from "../assets.manifest.json" with { type: "json" };

const root = new URL("../", import.meta.url);

test("Engine.as overlay restricts HTTPS to one play subdomain and tags all three RPC paths", () => {
  const fixture = [
    "            rewriteServerHost(flashVars);",
    "      /**", "       * RC Reborn domain lock.", "       */",
    '      var original:Array = ["rc-reborn.uk"];',
    "      private function showDomainBlocked() : void",
  ].join("\n");
  assert.throws(() => patchEngine(fixture, "bad/domain"));
  assert.throws(() => patchEngine("unexpected upstream", "example.org"));
  const code = patchEngine(fixture, "example.org");
  assert.doesNotMatch(code, /rc-reborn\.uk|localhost/);
  assert.match(code, /loaderInfo\.parameters\.fa_tab/);
  assert.match(code, /\["pf_url","pf_feed_list","pf_purchase_base"\]/);
  assert.match(code, /rpc\|billing\|fbfeed/);
  // Execute just the generated domain predicate, stripping AS3 type annotations.
  const body = code.split("isDomainAllowed() : Boolean")[1].split("private function")[0];
  const inspect = new Function("instance", body.replace(/:(Array|String)\b/g, ""));
  const allowed = url => inspect({ loaderInfo: { url } });
  assert.equal(allowed("https://restaurant-city.play.example.org/game.swf"), true);
  assert.equal(allowed("https://ABC.play.example.org:443/game.swf"), true);
  for (const url of ["", "file:///game.swf", "https://rc-reborn.uk/game.swf",
    "https://a.b.play.example.org/game.swf", "https://play.example.org/game.swf",
    "https://a.play.example.org.evil/game.swf", "http://a.play.example.org/game.swf",
    "https://a.play.example.org@evil/game.swf"]) assert.equal(allowed(url), false);
  const localBody = patchEngine(fixture, "localhost").split("isDomainAllowed() : Boolean")[1].split("private function")[0];
  const local = new Function("instance", localBody);
  assert.equal(local({ loaderInfo: { url: "http://restaurant-city.play.localhost:8080/game.swf" } }), true);
  for (const host of ["other.play.localhost", "restaurant-city.play.localhost.evil", "localhost"]) {
    assert.equal(local({ loaderInfo: { url: "http://" + host + "/game.swf" } }), false);
  }
});

test("external manifest covers game, nine SWFs, data and pinned Ruffle with no prohibited binaries", () => {
  AssetManifestSchema.parse(manifest);
  const assets = manifest.assets;
  assert.ok(assets.every(a => a.sourceUrl.startsWith("$" + "{FA_ASSET_CDN_BASE_URL}/restaurant-city/")));
  assert.equal(assets.find(a => a.id === "game").targetPath, "public/swf/game.swf");
  assert.equal(assets.filter(a => a.kind === "swf" && a.id !== "game").length +
    assets.find(a => a.id === "additional-swfs").fileCount, 9);
  assert.equal(assets.find(a => a.id === "data").targetPath, "public/data/");
  assert.match(assets.find(a => a.kind === "ruffle-wasm").sourceUrl, /\/[a-f0-9]{40}\/ruffle\/$/);
  const files = new Map([["lang_en.bin", "/public/data/lang_en[1].bin"]]);
  assert.equal(lookup(files, "/project/cooking/swf/lang_en.bin"), "/public/data/lang_en[1].bin");
  assert.equal(lookup(files, "/../../config.js"), undefined);
  const prohibited = /\.(swf|warc(\.gz)?|exe|dll|msi|apk|air|wasm|bin)$/i;
  assert.deepEqual(readdirSync(root, { recursive: true }).filter(path => prohibited.test(path)), []);
});

test("Web and PPAPI hosts launch the claimed tab and stop when superseded", async () => {
  const html = readFileSync(new URL("adapter/game.html", root), "utf8");
  const script = html.split("<script>")[1].split("</script>")[0];
  for (const flash of [true, false]) {
    let timer, source, loaded;
    const tab = "a".repeat(32);
    const stage = { appendChild: movie => { source = movie.data; } };
    const player = { ruffle: () => ({ load: options => { loaded = options; } }) };
    await runInNewContext(script, {
      document: {
        querySelector: () => stage, createElement: () => ({}),
        head: { append: script => { assert.equal(script.src, "/ruffle/ruffle.js"); script.onload(); } },
      },
      navigator: { mimeTypes: flash ? { "application/x-shockwave-flash": { enabledPlugin: true } } : {} },
      window: { RufflePlayer: { newest: () => ({ createPlayer: () => player }) } },
      setInterval: callback => { timer = callback; }, clearInterval() {},
      fetch: async (path, options) => {
        assert.equal(path, "/__api/game/claim");
        if (options.method === "POST") {
          assert.equal(options.headers["X-RC-Claim"], "1");
          return { ok: true, json: async () => ({ tab }) };
        }
        assert.equal(options.headers["X-RC-Tab"], tab);
        return { ok: false };
      },
    });
    assert.equal(flash ? source : loaded.url, "/game.swf?fa_tab=" + tab);
    if (!flash) assert.equal(loaded.parameters.fa_tab, tab);
    await timer();
    assert.match(stage.textContent, /session ended/);
  }
});

test("private Compose services and Caddy strip caller credentials before proxying", () => {
  const read = name => readFileSync(new URL(name, root), "utf8");
  const compose = read("docker-compose.title.yml");
  assert.doesNotMatch(compose, /^\s*ports\s*:/m);
  assert.match(compose, /title-restaurant-city-db:[\s\S]*networks: \[restaurant-city-private\]/);
  assert.match(compose, /fa_restaurant_city_pg_data:\/var\/lib\/postgresql\/data/);
  const caddy = read("Caddyfile.snippet").replace(/#.*$/gm, "");
  assert.match(caddy, /handle \/_fa\/internal\*\s*\{\s*respond "Not Found" 404/);
  assert.match(caddy, /handle \/health\s*\{\s*respond "Not Found" 404/);
  assert.match(caddy, /handle\s*\{\s*route\s*\{\s*request_header -X-FA-\*\s*request_header X-FA-Friend-Ids ""\s*forward_auth api:4000/);
  assert.match(caddy, /reverse_proxy title-restaurant-city:5056\s*\{\s*header_up -Cookie\s*header_up -Authorization/);
  const copied = caddy.match(/^\s*copy_headers (.+)$/m)[1].split(/\s+/);
  for (const key of ["Player-Id", "Player-Name", "Player-Role", "Title-Slug", "Session-Id", "Friend-Ids", "Timestamp", "Signature"]) {
    assert.ok(copied.includes("X-FA-" + key));
  }
});
