import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, isAbsolute, sep } from "node:path";
import { gateway } from "./adapter/gateway.mjs";
import { endpoints } from "./adapter/identity.mjs";
import { sqliteStore } from "./adapter/sqlite.mjs";

const env = { FA_DOMAIN: "flasharcade.local", ...process.env };
const port = Number(env.FA_NINJA_SAGA_PORT ?? 5059);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid local port.");
if (!env.FA_GATEWAY_HMAC_SECRET?.trim()) throw Error("Set FA_GATEWAY_HMAC_SECRET to the local gateway secret.");
const data = resolve(env.FA_NINJA_SAGA_DATA_DIR ?? join(homedir(), ".flash-arcade", "ninja-saga"));
function external(path) {
  const rel = relative(resolve(import.meta.dirname, "../.."), path);
  if (!isAbsolute(rel) && !rel.startsWith(".." + sep)) throw Error("Use a data directory outside the checkout.");
}
external(data);
mkdirSync(data, { recursive: true, mode: 0o700 });
external(realpathSync(data));

const native = process.argv.includes("--laravel");
const path = join(data, native ? "laravel.sqlite" : "adapter.sqlite");
const servers = {};
let php;
if (native) {
  const cwd = env.FA_NS_LARAVEL;
  if (!cwd) throw Error("Set FA_NS_LARAVEL to a prepared, patched Emulator checkout.");
  external(realpathSync(cwd));
  const urls = endpoints(env);
  writeFileSync(path, "", { flag: "a", mode: 0o600 });
  const options = { cwd, windowsHide: true, env: {
    ...env, DB_URL: "", DB_CONNECTION: "sqlite", DB_DATABASE: path, APP_ENV: "local", APP_DEBUG: "false",
    APP_KEY: "base64:" + randomBytes(32).toString("base64"), APP_URL: "https://ninja-saga.play." + env.FA_DOMAIN,
    SESSION_DRIVER: "array", CACHE_STORE: "file", FA_ENDPOINTS: JSON.stringify(urls),
  } };
  execFileSync("php", ["artisan", "migrate", "--force"], { ...options, stdio: "inherit" });
  php = spawn("php", ["-S", "127.0.0.1:0", "public/index.php"], options);
  process.on("exit", () => php.kill());
  const [start] = await once(php.stderr, "data");
  servers.php = start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  if (!servers.php) throw Error("Laravel server failed to start.");
  php.stderr.pipe(process.stderr);
  php.stdout.pipe(process.stdout);
  php.on("exit", () => process.exit(1));
}
const db = sqliteStore(path, !native);
const server = gateway(db, env, servers);
server.listen(port, "127.0.0.1", () => {
  console.log("Ninja Saga " + (native ? "Laravel" : "adapter") + " listening on http://127.0.0.1:" + port);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  server.close(() => { db.sqlite.close(); process.exit(0); });
});
