// Run with Bun 1.4.2 and dedicated PostgreSQL and Redis instances.
// Use the same sparse checkout, shared bundles and overlay as the image.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import manifest from "./title.manifest.json" with { type: "json" };

if (process.versions.bun !== "1.4.2") throw new Error("Run native.mjs with Bun 1.4.2");
const env = process.env;
for (const key of ["FA_GATEWAY_HMAC_SECRET", "FA_BYM_JWT_SECRET", "DB_NAME", "DB_USER", "DB_PASSWORD", "REDIS_URL"]) {
  if (!env[key]) throw new Error("Missing " + key);
}
const port = Number(env.PORT || 5054);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid PORT");
const origin = "http://127.0.0.1:" + port;
// Never run the destructive smoke fixture against a service already on this port.
const probe = createServer().listen(port, "127.0.0.1");
await once(probe, "listening");
await new Promise(resolve => probe.close(resolve));
const pin = "4be7fb255297139f5eaf8dfeadaf811760d9e49a";
const root = mkdtempSync(join(tmpdir(), "fa-bym-native-"));
const server = join(root, "server");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const bun = (...args) => run(process.execPath, args, server);
let child;
try {
  run("git", ["init", "--quiet"]);
  run("git", ["remote", "add", "origin", manifest.upstream.repo + ".git"]);
  run("git", ["fetch", "--depth=1", "--filter=blob:none", "origin", pin]);
  run("git", ["sparse-checkout", "set", "--no-cone", "/LICENSE", "/server/src/",
    "/server/package.json", "/server/tsconfig.json", "/server/bun.lock"]);
  run("git", ["-c", "core.autocrlf=false", "checkout", "--detach", pin]);
  bun("install", "--frozen-lockfile");
  const copy = (src, dst) => cpSync(join(import.meta.dirname, src), join(server, dst), { recursive: true });
  copy("../../packages/shared/src", "shared");
  copy("adapter", "src/fa");
  copy("title.manifest.json", "src/title.manifest.json");
  mkdirSync(join(server, "public"));
  mkdirSync(join(root, "packages/shared/dist"), { recursive: true });
  bun("build", "shared/headers-node.ts", "shared/admin-grants.ts", "--target=bun", "--outdir", "../packages/shared/dist");
  bun(join(import.meta.dirname, "patches/apply.mjs"));

  child = spawn(process.execPath, ["src/server.ts"], {
    cwd: server, stdio: "inherit",
    env: {
      ...env, ENV: "production", FA_BYM_BIND_HOST: "127.0.0.1", PORT: String(port),
      SECRET_KEY: env.FA_BYM_JWT_SECRET, BASE_URL: env.BASE_URL || origin,
      DB_HOST: env.DB_HOST || "127.0.0.1", DB_PORT: env.DB_PORT || "5432",
      CHAT_WS_PORT: env.CHAT_WS_PORT || "3010", CHAT_WS_HOST: "127.0.0.1:" + port + "/chat",
      FA_ASSET_CDN_BASE_URL: env.FA_ASSET_CDN_BASE_URL || "https://assets.invalid",
    },
  });
  const done = once(child, "exit");
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (process.argv.includes("--smoke")) {
    try {
      for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null) throw new Error("BYM exited during startup");
        const health = await fetch(origin + "/health", { signal: AbortSignal.timeout(3000) }).catch(() => null);
        if (health?.ok) break;
        if (i === 119) throw new Error("BYM did not become healthy");
        await Bun.sleep(250);
      }
      bun(join(import.meta.dirname, "tests/live.mjs"));
    } finally {
      child.kill();
      await done;
    }
  } else {
    console.log("Starting native BYM on " + origin);
    const [code] = await done;
    if (code) process.exitCode = code;
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
