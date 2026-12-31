const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

const page = readFileSync(0, "utf8");
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];

for (const mode of ["already loaded", "inserted", "event", "timeout"]) {
  const messages = [];
  const listeners = {};
  const player = {
    readyState: mode === "already loaded" ? 1 : 0,
    addEventListener(name, fn) { listeners[name] = fn; },
  };
  let players = mode === "inserted" ? [] : [player];
  let scan, timer;
  let watching = false;
  const context = {
    innerWidth: 860, innerHeight: 700, devicePixelRatio: mode === "event" ? 2 : 1,
    location: new URL("https://pet-society.play.example.org:8443/index.html"),
    navigator: {},
    parent: { postMessage(data, origin) { messages.push([data.type, data.slug, origin]); } },
    document: {
      body: {}, head: { appendChild() {} }, createElement: () => ({}),
      querySelectorAll: () => players,
    },
    MutationObserver: class {
      constructor(fn) { scan = fn; }
      observe() { watching = true; }
      disconnect() { watching = false; }
    },
    setTimeout(fn, delay) { assert.equal(delay, 30000); timer = fn; return 1; },
    clearTimeout() { timer = undefined; },
  };
  context.window = context;
  runInNewContext(script, context);
  const config = context.RufflePlayer.config;
  assert.equal(config.quality, mode === "event" ? "medium" : "high");
  assert.equal(config.logLevel, "error");
  assert.equal(config.splashScreen, false);
  assert.equal(config.unmuteOverlay, "hidden");
  assert.equal(config.autoplay, "on");
  assert.equal(config.publicPath, "/_fa/ruffle/");

  if (mode === "inserted") {
    player.readyState = 1;
    players = [player];
    scan();
  }
  if (mode === "timeout") {
    timer();
    assert.equal(watching, false);
    assert.equal(messages.length, 0);
  }
  if (mode === "event" || mode === "timeout") {
    listeners.loadedmetadata();
    listeners.loadeddata();
  }
  assert.equal(watching, false);
  assert.equal(timer, undefined);
  assert.deepEqual(messages, [["fa:ready", "pet-society", "https://example.org:8443"]]);
}
