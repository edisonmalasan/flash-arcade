// Node 26 development only. Keep source, runtime dependencies and MongoDB outside Git.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webServer } from "./adapter/runtime.mjs";
import manifest from "./title.manifest.json" with { type: "json" };
import assetsManifest from "./assets.manifest.json" with { type: "json" };

const env = process.env;
const pin = "94c6a6b94e5b0b86f115f7b0e915ac6b79c1cdb1";
const data = resolve(env.FA_WILD_ONES_DATA_DIR || join(tmpdir(), "fa-wild-ones-local"));
const cache = join(data, "server-" + pin.slice(0, 7));
const host = "127.0.0.1";

function npm(cwd, ...args) {
  const windows = process.platform === "win32";
  const cli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  execFileSync(windows ? process.execPath : "npm",
    [...(windows ? [cli] : []), ...args, "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd, stdio: "inherit", windowsHide: true });
}

function prepare() {
  const relativeData = relative(fileURLToPath(new URL("../../", import.meta.url)), data);
  if (!isAbsolute(relativeData) && !relativeData.startsWith("..")) {
    throw new Error("Place FA_WILD_ONES_DATA_DIR outside Flash Arcade.");
  }
  mkdirSync(data, { recursive: true });
  const source = resolve(env.FA_WILD_ONES_UPSTREAM || join(data, "upstream"));
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { windowsHide: true });
  if (!env.FA_WILD_ONES_UPSTREAM && !existsSync(join(source, ".git"))) {
    mkdirSync(source, { recursive: true });
    git("init", "--quiet");
    git("remote", "add", "origin", manifest.upstream.repo + ".git");
  }
  if (!env.FA_WILD_ONES_UPSTREAM && !existsSync(join(source, ".git/refs/fa/" + pin))) {
    git("fetch", "--depth=1", "--filter=blob:none", "origin", pin);
    git("update-ref", "refs/fa/" + pin, pin);
  }
  // Read only the pinned objects. Never copy a caller's working files or web assets.
  const paths = git("ls-tree", "-r", "--name-only", pin, "game", "shared", "web/package.json",
    "web/package-lock.json").toString().trim().split("\n");
  for (const path of paths) {
    const file = join(cache, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git("show", pin + ":" + path));
  }
  mkdirSync(join(cache, "adapter"), { recursive: true });
  copyFileSync(new URL("./adapter/rooms.mjs", import.meta.url), join(cache, "adapter/rooms.mjs"));
  execFileSync(process.execPath, [fileURLToPath(new URL("./patches/apply.mjs", import.meta.url))],
    { cwd: cache, stdio: "inherit", windowsHide: true });
  const web = join(cache, "web");
  const pkg = JSON.parse(readFileSync(join(web, "package.json")));
  delete pkg.dependencies.bcrypt;
  delete pkg.dependencies.express;
  writeFileSync(join(web, "package.json"), JSON.stringify(pkg));
  for (const dir of [web, join(cache, "game")]) {
    if (!existsSync(join(dir, "node_modules/.package-lock.json"))) npm(dir, "ci", "--omit=dev");
  }
}

const types = { ".swf": "application/x-shockwave-flash", ".wasm": "application/wasm", ".js": "text/javascript",
  ".dat": "application/json", ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".mp3": "audio/mpeg" };

async function start() {
  if (!env.FA_GATEWAY_HMAC_SECRET) throw new Error("Set FA_GATEWAY_HMAC_SECRET to match the Core API.");
  const assets = env.FA_WILD_ONES_ASSETS && resolve(env.FA_WILD_ONES_ASSETS);
  if (assets) {
    env.ASSETS_DIR = join(assets, "assets/json");
    env.IMAGES_DIR = join(assets, "images");
    if (!env.FA_ASSET_CDN_BASE_URL) {
      const client = assetsManifest.assets.find(asset => asset.id === "client");
      const digest = createHash("sha256").update(readFileSync(join(assets, client.targetPath))).digest("hex");
      if (digest !== client.sha256) throw new Error("Local v26 digest does not match assets.manifest.json");
      if (!existsSync(join(assets, "ruffle/ruffle.js"))) throw new Error("Missing Ruffle loader");
    }
  }
  prepare();
  mkdirSync(join(cache, "logs"), { recursive: true });
  process.chdir(cache);
  const load = createRequire(join(cache, "web/package.json"));
  if (!env.MONGO_URI) {
    if (!existsSync(join(data, "node_modules/mongodb-memory-server-core"))) {
      npm(data, "install", "--prefix", data, "mongodb-memory-server-core@11.6.0");
    }
    const dbPath = join(data, "db");
    mkdirSync(dbPath, { recursive: true });
    const { MongoMemoryServer } = load("mongodb-memory-server-core");
    const mongo = await MongoMemoryServer.create({
      binary: { version: "8.2.1", downloadDir: join(data, "bin") },
      instance: {
        dbPath, ip: host, storageEngine: "wiredTiger",
        launchTimeout: Number(env.FA_WILD_ONES_MONGO_TIMEOUT_MS || 45000)
      }
    });
    env.MONGO_URI = mongo.getUri();
    const stop = async () => {
      await mongo.stop({ doCleanup: false });
      process.exit(0);
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  }
  env.DB_NAME ||= "wild_ones_local";
  env.GAME_HOST = host;
  env.GAME_PORT = env.FA_WILD_ONES_GAME_PORT || "0";
  const Game = load("../game/wopw.js");
  const game = new Game();
  if (assets) {
    await game.start();
    if (!game.mapManifest.names.length) throw new Error("No usable map assets");
  } else {
    console.warn("Lobby check only. Set FA_WILD_ONES_ASSETS for Ruffle gameplay.");
    await game.db.connect();
    // No catalogs or terrain. Permit a real login and ping only.
    const dispatch = game.packetHandler.dispatch.bind(game.packetHandler);
    game.packetHandler.dispatch = (client, packet) => {
      if (packet.command === "logIn" || packet.command === "ping") return dispatch(client, packet);
    };
    game.run();
  }
  if (!game.tcpServer.listening) await once(game.tcpServer, "listening");
  const { MongoClient } = load("mongodb");
  const mongo = await new MongoClient(env.MONGO_URI, { serverSelectionTimeoutMS: 1500 }).connect();
  const origin = env.TITLE_ORIGIN || "http://wild-ones.play.localhost:" + (env.FA_EDGE_PORT || 8080);
  const server = await webServer({
    origin, secret: env.FA_GATEWAY_HMAC_SECRET, cdnBase: env.FA_ASSET_CDN_BASE_URL,
    game: { host, port: game.tcpServer.address().port },
    local: {
      lobbyOnly: !assets,
      async serve(path, res) {
        const type = types[extname(path)];
        if (!assets || !type) return res.writeHead(404).end();
        try {
          const file = await readFile(join(assets, decodeURIComponent(path)));
          res.writeHead(200, { "content-type": type }).end(file);
        } catch {
          res.writeHead(404).end();
        }
      }
    }
  }, mongo.db(env.DB_NAME), load("../shared/profile.js"), load("ws"));
  server.listen(Number(env.FA_WILD_ONES_PORT || env.PORT || 5058), host);
  await once(server, "listening");
  console.log("Wild Ones listening on http://" + host + ":" + server.address().port + " for " + origin);
}

start().catch(error => { console.error(error.message); process.exit(1); });
