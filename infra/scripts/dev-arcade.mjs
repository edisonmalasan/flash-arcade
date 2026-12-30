#!/usr/bin/env node
/**
 * One-command local Flash Arcade stack launcher (PostgreSQL 17 + Core API + Edge Proxy + Web Hub + Local Titles).
 *
 * Usage:
 *   pnpm dev:arcade
 *   node infra/scripts/dev-arcade.mjs [--titles empires-and-allies,wild-ones,...] [--all-titles] [--memory-db] [--no-build]
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

const args = process.argv.slice(2);
const useMemoryDb = args.includes("--memory-db");
const skipBuild = args.includes("--no-build");
const allTitlesFlag = args.includes("--all-titles");
const titlesArgIdx = args.indexOf("--titles");
const requestedTitles =
  titlesArgIdx >= 0 && args[titlesArgIdx + 1]
    ? args[titlesArgIdx + 1]
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : null;

const EDGE_PORT = Number.parseInt(process.env.FA_EDGE_PORT ?? "8080", 10);
const API_PORT = Number.parseInt(process.env.PORT ?? "4000", 10);
const PG_PORT = Number.parseInt(process.env.FA_CORE_PG_PORT ?? "55432", 10);
const HMAC_SECRET =
  process.env.FA_GATEWAY_HMAC_SECRET ?? "flash-arcade-local-dev-hmac-secret-32-bytes";
const DATA_ROOT = path.resolve(
  process.env.FA_LOCAL_DATA_DIR ?? path.join(homedir(), ".flash-arcade"),
);
const ASSET_CACHE = path.resolve(
  process.env.FA_ASSET_CACHE_DIR ?? path.join(DATA_ROOT, "assets"),
);

const children = [];
let stopCorePg = null;

function runSync(command, cmdArgs, cwd = repoRoot, extraEnv = {}) {
  execFileSync(command, cmdArgs, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    windowsHide: true,
  });
}

function runNpm(cmdArgs, cwd) {
  if (process.platform === "win32") {
    const cli = path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
    runSync(process.execPath, [cli, ...cmdArgs], cwd);
  } else {
    runSync("npm", cmdArgs, cwd);
  }
}

function spawnManaged(label, command, cmdArgs, extraEnv = {}, cwd = repoRoot) {
  const child = spawn(command, cmdArgs, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim()) console.log(`[${label}] ${line}`);
    }
  });
  child.stderr?.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim()) console.error(`[${label}] ${line}`);
    }
  });
  child.on("exit", (code, signal) => {
    if (code !== null && code !== 0 && !shuttingDown) {
      console.error(`[${label}] exited unexpectedly (code=${code}, signal=${signal})`);
    }
  });
  children.push({ label, child });
  return child;
}

async function waitForHttp(url, timeoutMs = 45_000, acceptStatuses = [200]) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (acceptStatuses.includes(res.status)) return res.status;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

function startCorePostgres() {
  if (process.env.DATABASE_URL) {
    console.log(`[core-pg] Using external DATABASE_URL`);
    return process.env.DATABASE_URL;
  }

  const pgDir = path.join(DATA_ROOT, "core-pg");
  const cluster = path.join(pgDir, "pgdata");
  const passwordFile = path.join(pgDir, "pg-password");
  const toolsDir = path.join(pgDir, "tools");
  mkdirSync(pgDir, { recursive: true });

  const windows = process.platform === "win32";
  let pgBin = process.env.FA_CORE_PG_BIN ? path.resolve(process.env.FA_CORE_PG_BIN) : "";
  if (!pgBin && windows && process.arch === "x64") {
    const sharedRcBin = path.join(
      DATA_ROOT,
      "restaurant-city",
      "tools",
      "node_modules/@embedded-postgres/windows-x64/native/bin",
    );
    const localCoreBin = path.join(
      toolsDir,
      "node_modules/@embedded-postgres/windows-x64/native/bin",
    );
    if (existsSync(path.join(sharedRcBin, "pg_ctl.exe"))) {
      pgBin = sharedRcBin;
    } else {
      pgBin = localCoreBin;
      if (!existsSync(path.join(pgBin, "pg_ctl.exe"))) {
        console.log("[core-pg] Installing portable PostgreSQL 17 (@embedded-postgres/windows-x64)...");
        mkdirSync(toolsDir, { recursive: true });
        runNpm(
          [
            "install",
            "--prefix",
            toolsDir,
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "@embedded-postgres/windows-x64@17.12.0-beta.19",
          ],
          toolsDir,
        );
      }
    }
  }

  const pgCtl = pgBin ? path.join(pgBin, windows ? "pg_ctl.exe" : "pg_ctl") : "pg_ctl";
  const initDb = pgBin ? path.join(pgBin, windows ? "initdb.exe" : "initdb") : "initdb";

  if (!existsSync(cluster)) {
    if (!existsSync(passwordFile)) {
      writeFileSync(passwordFile, randomBytes(24).toString("hex"), { mode: 0o600 });
    }
    console.log(`[core-pg] Initializing PostgreSQL 17 cluster at ${cluster}...`);
    runSync(
      initDb,
      [
        "-D",
        cluster,
        "-U",
        "flasharcade",
        "-A",
        "scram-sha-256",
        `--pwfile=${passwordFile}`,
        "--locale=C",
        "-E",
        "UTF8",
      ],
      pgDir,
    );
  }

  const pass = readFileSync(passwordFile, "utf8").trim();
  const logFile = path.join(pgDir, "postgres.log");
  try {
    runSync(pgCtl, ["-D", cluster, "status"], pgDir);
    console.log(`[core-pg] PostgreSQL 17 already running on 127.0.0.1:${PG_PORT}`);
  } catch {
    console.log(`[core-pg] Starting PostgreSQL 17 on 127.0.0.1:${PG_PORT}...`);
    runSync(
      pgCtl,
      ["-D", cluster, "-w", "-l", logFile, "-o", `-h 127.0.0.1 -p ${PG_PORT}`, "start"],
      pgDir,
    );
    stopCorePg = () => {
      try {
        runSync(pgCtl, ["-D", cluster, "-w", "-m", "fast", "stop"], pgDir);
      } catch {
        // ignore stop failure on exit
      }
    };
  }

  return `postgresql://flasharcade:${pass}@127.0.0.1:${PG_PORT}/postgres`;
}

function findPy311() {
  const eaVenvPy = path.join(tmpdir(), "fa-ea-2065a43", "venv", "Scripts", "python.exe");
  if (existsSync(eaVenvPy)) return eaVenvPy;
  const cachedPy = path.join(DATA_ROOT, "tools", "py311", "python.exe");
  if (existsSync(cachedPy)) return cachedPy;
  return null;
}

function buildTitleLaunchSpecs() {
  const py311 = findPy311();
  const eaCheckout = path.join(tmpdir(), "fa-ea-2065a43", "src");
  const eaAssets = existsSync(path.join(ASSET_CACHE, "empires-and-allies", "assets", "ZGame.109338_ruffle.swf"))
    ? path.join(ASSET_CACHE, "empires-and-allies")
    : existsSync(path.join(eaCheckout, "assets", "ZGame.109338_ruffle.swf"))
      ? eaCheckout
      : null;

  const woAssets = existsSync(path.join(ASSET_CACHE, "wild-ones", "gamewo-v26.swf"))
    ? path.join(ASSET_CACHE, "wild-ones")
    : null;

  const rcPrepared = existsSync(
    path.join(tmpdir(), "fa-restaurant-city-cdef695", "dist", "db", "client.js"),
  );

  return [
    {
      slug: "empires-and-allies",
      port: 5050,
      readyToBoot: Boolean(py311 && existsSync(eaCheckout) && eaAssets),
      reason: !py311 || !eaAssets ? "Needs FA_EA_SOURCE checkout + Python 3.11 venv" : "Full Ruffle WASM + Py3AMF3",
      command: py311 ?? "python",
      args: ["titles/empires-and-allies/local.py"],
      env: {
        PYTHONUTF8: "1",
        PORT: "5050",
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_EA_SOURCE: eaCheckout,
        FA_EA_ASSET_DIR: eaAssets ?? eaCheckout,
        FA_DATA_DIR: path.join(DATA_ROOT, "empires-and-allies"),
      },
    },
    {
      slug: "wild-ones",
      port: 5058,
      readyToBoot: true,
      reason: woAssets ? "Full Ruffle WASM + MongoDB 8.2.1 + TCP engine" : "MongoDB 8.2.1 + TCP lobby diagnostic",
      command: process.execPath,
      args: ["titles/wild-ones/local.mjs"],
      env: {
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_WILD_ONES_PORT: "5058",
        FA_EDGE_PORT: String(EDGE_PORT),
        FA_WILD_ONES_DATA_DIR: path.join(DATA_ROOT, "wild-ones"),
        ...(woAssets ? { FA_WILD_ONES_ASSETS: woAssets } : {}),
      },
    },
    {
      slug: "restaurant-city",
      port: 5056,
      readyToBoot: rcPrepared || allTitlesFlag || Boolean(requestedTitles?.includes("restaurant-city")),
      reason: rcPrepared ? "PostgreSQL 17 + Prisma + patched server" : "Prepared on --all-titles / --titles",
      command: process.execPath,
      args: rcPrepared
        ? ["titles/restaurant-city/local.mjs"]
        : ["titles/restaurant-city/local.mjs", "--prepare"],
      env: {
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_RESTAURANT_CITY_PORT: "5056",
        FA_RESTAURANT_CITY_DATA_DIR: path.join(DATA_ROOT, "restaurant-city"),
        ...(existsSync(path.join(ASSET_CACHE, "restaurant-city", "public"))
          ? { FA_RESTAURANT_CITY_PUBLIC_DIR: path.join(ASSET_CACHE, "restaurant-city", "public") }
          : {}),
      },
    },
    {
      slug: "backyard-monsters",
      port: 5054,
      readyToBoot: true,
      reason: "SQLite local adapter",
      command: process.execPath,
      args: ["titles/backyard-monsters/local.mjs"],
      env: {
        PORT: "5054",
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_BYM_LOCAL_DB: path.join(DATA_ROOT, "backyard-monsters", "local.sqlite"),
      },
    },
    {
      slug: "millionaire-city",
      port: 5057,
      readyToBoot: true,
      reason: "Full Ruffle WASM + Node engine + SQLite WAL",
      command: process.execPath,
      args: ["titles/millionaire-city/local.mjs"],
      env: {
        FA_MCITY_PORT: "5057",
        FA_EDGE_PORT: String(EDGE_PORT),
        PUBLIC_URL: `http://millionaire-city.play.localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_DOMAIN: "localhost",
        FA_MCITY_DATA_DIR: path.join(DATA_ROOT, "millionaire-city"),
        ...(existsSync(path.join(ASSET_CACHE, "millionaire-city"))
          ? { FA_MILLIONAIRE_CITY_ASSETS: path.join(ASSET_CACHE, "millionaire-city") }
          : {}),
      },
    },
    {
      slug: "ninja-saga",
      port: 5059,
      readyToBoot: true,
      reason: "SQLite gateway adapter + character slots",
      command: process.execPath,
      args: ["titles/ninja-saga/local.mjs"],
      env: {
        FA_NINJA_SAGA_PORT: "5059",
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_DOMAIN: "localhost",
        FA_NINJA_SAGA_DATA_DIR: path.join(DATA_ROOT, "ninja-saga"),
      },
    },
    {
      slug: "social-empires",
      port: 5051,
      readyToBoot: true,
      reason: "Full Ruffle WASM + Waitress + locked atomic JSON",
      command: "python",
      args: ["titles/social-empires/run_local.py"],
      env: {
        PYTHONUTF8: "1",
        FA_PORT: "5051",
        FA_EDGE_PORT: String(EDGE_PORT),
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_TITLE_ORIGIN: `http://social-empires.play.localhost:${EDGE_PORT}`,
        FA_DATA_DIR: path.join(DATA_ROOT, "social-empires", "saves"),
        ...(existsSync(path.join(ASSET_CACHE, "social-empires", "assets"))
          ? { FA_SOCIAL_EMPIRES_ASSETS: path.join(ASSET_CACHE, "social-empires", "assets") }
          : {}),
      },
    },
    {
      slug: "social-wars",
      port: 5052,
      readyToBoot: existsSync(path.join(ASSET_CACHE, "social-wars", "flash", "SWLoader.swf")) || allTitlesFlag || Boolean(requestedTitles?.includes("social-wars")),
      reason: "Full Ruffle WASM + Waitress + locked atomic JSON",
      command: "python",
      args: ["titles/social-wars/run_local.py"],
      env: {
        PYTHONUTF8: "1",
        PORT: "5052",
        PUBLIC_URL: `http://social-wars.play.localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_DATA_DIR: path.join(DATA_ROOT, "social-wars", "saves"),
        ...(existsSync(path.join(ASSET_CACHE, "social-wars"))
          ? { FA_SOCIAL_WARS_ASSETS: path.join(ASSET_CACHE, "social-wars") }
          : {}),
      },
    },
    {
      slug: "farmville",
      port: 5053,
      readyToBoot: existsSync(path.join(ASSET_CACHE, "farmville", "patched", "FV_Preloader_mod.swf")) || allTitlesFlag || Boolean(requestedTitles?.includes("farmville")),
      reason: "Desktop Flash 32 + Py3AMF + CDX WARC resolver",
      command: "python",
      args: ["titles/farmville/run_local.py"],
      env: {
        PYTHONUTF8: "1",
        FA_PORT: "5053",
        PUBLIC_URL: `http://farmville.play.localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_DATA_DIR: path.join(DATA_ROOT, "farmville", "saves"),
        ...(existsSync(path.join(ASSET_CACHE, "farmville"))
          ? { FA_FARMVILLE_ASSETS: path.join(ASSET_CACHE, "farmville") }
          : {}),
      },
    },
    {
      slug: "pet-society",
      port: 5055,
      readyToBoot: existsSync(path.join(ASSET_CACHE, "pet-society", "static", "loader.swf")) || allTitlesFlag || Boolean(requestedTitles?.includes("pet-society")),
      reason: "Full Ruffle WASM + Waitress + binary profile.pet",
      command: "python",
      args: ["titles/pet-society/run_local.py"],
      env: {
        PYTHONUTF8: "1",
        PORT: "5055",
        PUBLIC_URL: `http://pet-society.play.localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_DATA_DIR: path.join(DATA_ROOT, "pet-society", "saves"),
        ...(existsSync(path.join(ASSET_CACHE, "pet-society", "static"))
          ? { FA_PET_SOCIETY_STATIC_DIR: path.join(ASSET_CACHE, "pet-society", "static") }
          : {}),
      },
    },
    {
      slug: "car-town",
      port: 5063,
      readyToBoot: existsSync(path.join(repoRoot, "titles", "car-town", "local.mjs")),
      reason: "Clean-room Native HTML5 Canvas + SQLite WAL",
      command: process.execPath,
      args: ["titles/car-town/local.mjs"],
      env: {
        FA_CAR_TOWN_PORT: "5063",
        PORT: "5063",
        FA_HUB_ORIGIN: `http://localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_CAR_TOWN_DATA_DIR: path.join(DATA_ROOT, "car-town"),
      },
    },
    {
      slug: "tetris-battle",
      port: 5064,
      readyToBoot: existsSync(path.join(repoRoot, "titles", "tetris-battle", "local.mjs")),
      reason: "Clean-room Native HTML5 Canvas + SQLite WAL",
      command: process.execPath,
      args: ["titles/tetris-battle/local.mjs"],
      env: {
        FA_TETRIS_BATTLE_PORT: "5064",
        PORT: "5064",
        FA_HUB_ORIGIN: `http://localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_TETRIS_BATTLE_DATA_DIR: path.join(DATA_ROOT, "tetris-battle"),
      },
    },
    {
      slug: "neon-nights-club",
      port: 5062,
      readyToBoot: existsSync(path.join(repoRoot, "titles", "neon-nights-club", "local.mjs")),
      reason: "Clean-room Native HTML5 Canvas + SQLite WAL",
      command: process.execPath,
      args: ["titles/neon-nights-club/local.mjs"],
      env: {
        FA_NEON_NIGHTS_CLUB_PORT: "5062",
        PORT: "5062",
        FA_HUB_ORIGIN: `http://localhost:${EDGE_PORT}`,
        FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
        FA_NEON_NIGHTS_CLUB_DATA_DIR: path.join(DATA_ROOT, "neon-nights-club"),
      },
    },
  ];
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[dev-arcade] Shutting down local Flash Arcade stack...");
  for (const { child } of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  stopCorePg?.();
  process.exit(code);
}

process.once("SIGINT", () => shutdown(0));
process.once("SIGTERM", () => shutdown(0));

async function main() {
  mkdirSync(DATA_ROOT, { recursive: true });
  mkdirSync(path.join(DATA_ROOT, "backyard-monsters"), { recursive: true });

  if (!skipBuild && (!existsSync(path.join(repoRoot, "apps/api/dist/index.js")) || !existsSync(path.join(repoRoot, "apps/web/dist/index.html")))) {
    console.log("[dev-arcade] Building workspace packages...");
    const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    runSync(pnpmCmd, ["build"], repoRoot);
  }

  let databaseUrl = undefined;
  let storageBackend = "memory";
  if (!useMemoryDb) {
    databaseUrl = startCorePostgres();
    storageBackend = "postgres";
  }

  const allSpecs = buildTitleLaunchSpecs();
  const selectedSpecs = allSpecs.filter((spec) => {
    if (requestedTitles) return requestedTitles.includes(spec.slug);
    return spec.readyToBoot;
  });

  const overrides = [];
  for (const spec of selectedSpecs) {
    console.log(`[dev-arcade] Starting ${spec.slug} on 127.0.0.1:${spec.port} (${spec.reason})...`);
    spawnManaged(spec.slug, spec.command, spec.args, spec.env);
    overrides.push(`${spec.slug}=http://127.0.0.1:${spec.port}`);
  }

  const apiEnv = {
    NODE_ENV: "development",
    PORT: String(API_PORT),
    FA_PUBLIC_URL: `http://localhost:${EDGE_PORT}`,
    FA_PLAY_SUBDOMAIN_SUFFIX: "play.localhost",
    FA_GATEWAY_HMAC_SECRET: HMAC_SECRET,
    FA_STORAGE_BACKEND: storageBackend,
    ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
    FA_SEED_ADMIN_USERNAME: process.env.FA_SEED_ADMIN_USERNAME ?? "arcade_admin",
    FA_SEED_ADMIN_EMAIL: process.env.FA_SEED_ADMIN_EMAIL ?? "admin@gmail.com",
    FA_SEED_ADMIN_PASSWORD: process.env.FA_SEED_ADMIN_PASSWORD ?? "AdminPassword123!",
    FA_SEED_PLAYER_USERNAME: process.env.FA_SEED_PLAYER_USERNAME ?? "player_one",
    FA_SEED_PLAYER_EMAIL: process.env.FA_SEED_PLAYER_EMAIL ?? "playerone@gmail.com",
    FA_SEED_PLAYER_PASSWORD: process.env.FA_SEED_PLAYER_PASSWORD ?? "Password123!",
    FA_DEV_EXPOSE_VERIFY_TOKEN: "true",
    FA_HEALTH_POLL_INTERVAL_MS: "10000",
    FA_HEALTH_FAILURE_THRESHOLD: "3",
    FA_TITLE_UPSTREAM_OVERRIDES: overrides.join(","),
  };

  spawnManaged("api", process.execPath, ["apps/api/dist/index.js"], apiEnv);
  const apiReady = await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 30_000, [200]);
  if (!apiReady) {
    throw new Error("Core API did not become healthy in time.");
  }

  spawnManaged("edge", process.execPath, ["infra/scripts/dev-edge-proxy.mjs"], {
    FA_EDGE_PORT: String(EDGE_PORT),
    FA_API_URL: `http://127.0.0.1:${API_PORT}`,
    FA_PLAY_SUBDOMAIN_SUFFIX: "play.localhost",
    FA_TITLE_UPSTREAM_OVERRIDES: overrides.join(","),
  });
  const edgeReady = await waitForHttp(`http://127.0.0.1:${EDGE_PORT}/_dev/proxy-health`, 15_000, [200]);
  if (!edgeReady) {
    throw new Error("Dev Edge Proxy did not become healthy in time.");
  }

  console.log("\n==============================================================");
  console.log("  FLASH ARCADE LOCAL STACK READY");
  console.log("==============================================================");
  console.log(`  Web Hub:      http://localhost:${EDGE_PORT}/`);
  console.log(`  Core API:     http://127.0.0.1:${API_PORT} (storage=${storageBackend})`);
  console.log(`  Admin Login:  ${apiEnv.FA_SEED_ADMIN_USERNAME} / ${apiEnv.FA_SEED_ADMIN_PASSWORD}`);
  console.log(`  Player Login: ${apiEnv.FA_SEED_PLAYER_USERNAME} / ${apiEnv.FA_SEED_PLAYER_PASSWORD}`);
  console.log("  Title probes:");
  for (const spec of selectedSpecs) {
    const status = await waitForHttp(`http://127.0.0.1:${spec.port}/health`, 35_000, [200, 503]);
    console.log(
      `    - ${spec.slug.padEnd(20)} :${spec.port}  HTTP ${status ?? "TIMEOUT"}  (${spec.reason})`,
    );
  }
  console.log("==============================================================\n");
}

main().catch((err) => {
  console.error("[dev-arcade] Fatal error:", err instanceof Error ? err.message : err);
  shutdown(1);
});
