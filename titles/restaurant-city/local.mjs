// Run the same patched Emulator as Docker, on loopback only.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { start } from "./adapter/main.mjs";
import manifest from "./title.manifest.json" with { type: "json" };

const env = process.env;
env.NODE_ENV = "development";
const prepare = process.argv.includes("--prepare");
const pin = "cdef695a4332464b25270c6b0a4b39a64feb3b8d";
const server = resolve(env.FA_RESTAURANT_CITY_SERVER_DIR ?? join(tmpdir(), "fa-restaurant-city-" + pin.slice(0, 7)));
const data = resolve(env.FA_RESTAURANT_CITY_DATA_DIR ?? join(homedir(), ".flash-arcade", "restaurant-city"));
const assets = resolve(env.FA_RESTAURANT_CITY_PUBLIC_DIR ?? join(data, "public"));
const port = Number(env.FA_RESTAURANT_CITY_PORT ?? 5056);
const pgPort = Number(env.FA_RESTAURANT_CITY_PG_PORT ?? 55456);
const windows = process.platform === "win32";
const portable = windows && process.arch === "x64" && !env.FA_RESTAURANT_CITY_PG_BIN;
const bin = env.FA_RESTAURANT_CITY_PG_BIN ? resolve(env.FA_RESTAURANT_CITY_PG_BIN) :
  portable ? join(data, "tools/node_modules/@embedded-postgres/windows-x64/native/bin") : "";
const repo = resolve(import.meta.dirname, "../..");
for (const path of [server, data, assets]) {
  if (path === repo || path.startsWith(repo + sep)) throw Error("Use external runtime and data directories.");
}
for (const value of [port, pgPort]) {
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw Error("Invalid local port.");
}
if (!env.FA_GATEWAY_HMAC_SECRET?.trim()) throw Error("Set FA_GATEWAY_HMAC_SECRET to the local gateway secret.");
if (env.RC_DB_PATH) throw Error("Unset RC_DB_PATH. Restaurant City requires PostgreSQL.");
// Never run prisma db push against a Core API URL inherited from the shell.
delete env.DATABASE_URL;
if (env.FA_RESTAURANT_CITY_DATABASE_URL) env.DATABASE_URL = env.FA_RESTAURANT_CITY_DATABASE_URL;
env.RC_SEED_STARTER_FRIENDS = env.FA_RESTAURANT_CITY_NPCS ?? "true";

function run(command, args, cwd = server) {
  execFileSync(command, args, { cwd, stdio: "inherit", windowsHide: true });
}
function npm(args, cwd) {
  if (windows) run(process.execPath, [join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), ...args], cwd);
  else run("npm", args, cwd);
}
const node = (...args) => run(process.execPath, args);
mkdirSync(data, { recursive: true });
if (prepare && !existsSync(join(server, "dist/db/client.js"))) {
  if (!existsSync(server)) {
    const temp = resolve(tmpdir());
    if (dirname(server) !== temp) throw Error("Prepare a new checkout directly under the OS temp directory.");
    run("git", ["clone", "--filter=blob:none", "--no-checkout", manifest.upstream.repo, server], temp);
    run("git", ["sparse-checkout", "init", "--no-cone"]);
    run("git", ["sparse-checkout", "set", "/src/", "/prisma/", "/scripts/generate-postgresql-schema.cjs",
      "/package*.json", "/tsconfig.json", "/prisma.config.ts"]);
    run("git", ["checkout", "--detach", pin]);
  }
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: server, encoding: "utf8" }).trim();
  if (head !== pin) throw Error("Unexpected Emulator checkout. Expected " + pin);
  npm(["ci", "--ignore-scripts", "--no-audit", "--no-fund"], server);
  node(join(import.meta.dirname, "patches/server.mjs"));
  npm(["run", "db:generate"], server);
  node("node_modules/typescript/bin/tsc", "-p", "tsconfig.json");
}
if (!existsSync(join(server, "dist/db/client.js"))) throw Error("Run local.mjs --prepare first.");
if (!readFileSync(join(server, "prisma/schema.postgresql.prisma"), "utf8").includes("model ArcadeGrant {")) {
  throw Error("This build lacks Admin Grant receipts. Prepare a fresh pinned server checkout.");
}
// Native catalog readers also resolve paths relative to the compiled server.
mkdirSync(assets, { recursive: true });
const mount = join(server, "public");
if (!existsSync(mount)) symlinkSync(assets, mount, windows ? "junction" : "dir");
if (realpathSync(mount) !== realpathSync(assets)) throw Error("Set FA_RESTAURANT_CITY_PUBLIC_DIR to the server's existing public directory.");

let stopDatabase;
function startDatabase() {
  const cluster = join(data, "pgdata");
  const password = join(data, "pg-password");
  if (portable && prepare && !existsSync(join(bin, "pg_ctl.exe"))) {
    const tools = join(data, "tools");
    mkdirSync(tools, { recursive: true });
    npm(["install", "--prefix", tools, "--ignore-scripts", "--no-audit", "--no-fund",
      "@embedded-postgres/windows-x64@17.12.0-beta.19"], tools);
  }
  if (!existsSync(cluster)) {
    if (!existsSync(password)) writeFileSync(password, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    run(join(bin, "initdb"), ["-D", cluster, "-U", "restaurant_city", "-A", "scram-sha-256",
      "--pwfile=" + password, "--locale=C", "-E", "UTF8"], data);
  }
  const pass = readFileSync(password, "utf8").trim();
  const ctl = (...args) => run(join(bin, "pg_ctl"), ["-D", cluster, "-w", ...args], data);
  let alreadyRunning = false;
  try {
    execFileSync(join(bin, "pg_ctl"), ["-D", cluster, "status"], { cwd: data, stdio: "ignore", windowsHide: true });
    alreadyRunning = true;
  } catch {
    alreadyRunning = false;
  }
  if (!alreadyRunning) {
    ctl("-l", join(data, "postgres.log"), "-o", "-h 127.0.0.1 -p " + pgPort, "start");
    stopDatabase = () => ctl("-m", "fast", "stop");
  }
  env.DATABASE_URL = "postgresql://restaurant_city:" + pass + "@127.0.0.1:" + pgPort + "/postgres";
}

try {
  if (!env.DATABASE_URL) startDatabase();
  if (prepare) node("node_modules/prisma/build/index.js", "db", "push");
  process.chdir(server);
  const close = await start({ host: "127.0.0.1", port, local: true });
  await new Promise(resolve => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    if (process.send) process.once("disconnect", resolve);
  });
  await close();
} finally {
  stopDatabase?.();
}
