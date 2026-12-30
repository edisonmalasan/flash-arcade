#!/usr/bin/env node
/**
 * One-command local Docker Compose orchestrator for testing Flash Arcade locally
 * at http://localhost:8080 and http://<slug>.play.localhost:8080 without a public
 * domain, Cloudflare API token, or TLS certificates.
 *
 * Usage:
 *   node infra/scripts/docker-local.mjs up [--titles empires-and-allies,wild-ones] [--no-build]
 *   node infra/scripts/docker-local.mjs down
 *   node infra/scripts/docker-local.mjs status
 *   node infra/scripts/docker-local.mjs --print-commands
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverTitleComposeSpecs } from "./compose-merge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

const DEFAULT_LOCAL_HMAC = "local-docker-dev-hmac-secret-at-least-32-chars";

export function defaultAssetsRoot() {
  return process.env.FA_LOCAL_ASSETS_ROOT
    ? path.resolve(process.env.FA_LOCAL_ASSETS_ROOT)
    : path.join(os.homedir(), ".flash-arcade", "assets");
}

export function buildLocalDockerEnv(assetsRoot = defaultAssetsRoot()) {
  const hmac = process.env.FA_GATEWAY_HMAC_SECRET || DEFAULT_LOCAL_HMAC;
  return {
    ...process.env,
    FA_DOMAIN: "localhost",
    FA_PUBLIC_URL: "http://localhost:8080",
    FA_PLAY_SUBDOMAIN_SUFFIX: "play.localhost",
    FA_ASSET_CDN_BASE_URL: "http://assets.localhost:8080",
    FA_GATEWAY_HMAC_SECRET: hmac,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || "local-unused",
    FA_LOCAL_ASSETS_ROOT: assetsRoot,
    FA_EA_ASSET_DIR: process.env.FA_EA_ASSET_DIR || path.join(assetsRoot, "empires-and-allies"),
    FA_SOCIAL_EMPIRES_ASSETS:
      process.env.FA_SOCIAL_EMPIRES_ASSETS || path.join(assetsRoot, "social-empires", "assets"),
    FA_SOCIAL_WARS_ASSETS:
      process.env.FA_SOCIAL_WARS_ASSETS || path.join(assetsRoot, "social-wars"),
    FA_WILD_ONES_ASSETS: process.env.FA_WILD_ONES_ASSETS || path.join(assetsRoot, "wild-ones"),
    FA_PET_SOCIETY_STATIC_DIR:
      process.env.FA_PET_SOCIETY_STATIC_DIR || path.join(assetsRoot, "pet-society", "static"),
    FA_RESTAURANT_CITY_PUBLIC_DIR:
      process.env.FA_RESTAURANT_CITY_PUBLIC_DIR || path.join(assetsRoot, "restaurant-city", "public"),
    FA_RESTAURANT_CITY_DB_PASSWORD: process.env.FA_RESTAURANT_CITY_DB_PASSWORD || "local-rc-dev-pass",
    FA_FARMVILLE_ASSETS: process.env.FA_FARMVILLE_ASSETS || path.join(assetsRoot, "farmville"),
    FA_MILLIONAIRE_CITY_ASSETS:
      process.env.FA_MILLIONAIRE_CITY_ASSETS || path.join(assetsRoot, "millionaire-city"),
    FA_BYM_JWT_SECRET:
      process.env.FA_BYM_JWT_SECRET || "local-bym-dev-jwt-secret-at-least-32-chars",
    FA_BYM_DB_PASSWORD: process.env.FA_BYM_DB_PASSWORD || "local-bym-dev-pass",
    FA_NINJA_SAGA_MYSQL_PASSWORD: process.env.FA_NINJA_SAGA_MYSQL_PASSWORD || "local-ns-dev-pass",
    FA_NINJA_SAGA_APP_KEY:
      process.env.FA_NINJA_SAGA_APP_KEY || "base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  };
}

export function detectProvisionedLocalTitles(assetsRoot = defaultAssetsRoot()) {
  const ready = [];
  if (existsSync(path.join(assetsRoot, "empires-and-allies", "assets", "ZGame.109338_ruffle.swf"))) {
    ready.push("empires-and-allies");
  }
  if (existsSync(path.join(assetsRoot, "social-empires", "assets", "flash", "SELoader.swf"))) {
    ready.push("social-empires");
  }
  if (existsSync(path.join(assetsRoot, "social-wars", "flash", "SWLoader.swf"))) {
    ready.push("social-wars");
  }
  if (existsSync(path.join(assetsRoot, "farmville", "patched", "FV_Preloader_mod.swf"))) {
    ready.push("farmville");
  }
  if (existsSync(path.join(repoRoot, "titles", "backyard-monsters", "docker-compose.title.yml"))) {
    ready.push("backyard-monsters");
  }
  if (existsSync(path.join(assetsRoot, "pet-society", "static", "loader.swf"))) {
    ready.push("pet-society");
  }
  if (existsSync(path.join(assetsRoot, "restaurant-city", "public", "swf", "game.swf"))) {
    ready.push("restaurant-city");
  }
  if (existsSync(path.join(assetsRoot, "millionaire-city", "client", "Dollars.private.swf"))) {
    ready.push("millionaire-city");
  }
  if (existsSync(path.join(assetsRoot, "wild-ones", "gamewo-v26.swf"))) {
    ready.push("wild-ones");
  }
  if (existsSync(path.join(repoRoot, "titles", "ninja-saga", "docker-compose.title.yml"))) {
    ready.push("ninja-saga");
  }
  for (const html5Slug of ["car-town", "tetris-battle", "neon-nights-club"]) {
    if (existsSync(path.join(repoRoot, "titles", html5Slug, "docker-compose.title.yml"))) {
      ready.push(html5Slug);
    }
  }
  return ready;
}

export function buildLocalDockerPlan({ titles, build = true }) {
  const upArgs = build ? ["up", "-d", "--build"] : ["up", "-d"];
  const specsBySlug = new Map(discoverTitleComposeSpecs(repoRoot).map((s) => [s.slug, s]));
  const steps = [
    {
      name: "core",
      args: [
        "compose",
        "-f",
        "infra/docker-compose.yml",
        "-f",
        "infra/docker-compose.local.yml",
        ...upArgs,
      ],
    },
  ];

  for (const slug of titles) {
    const composePath = `titles/${slug}/docker-compose.title.yml`;
    if (!existsSync(path.join(repoRoot, composePath))) continue;
    const spec = specsBySlug.get(slug);
    const args = ["compose"];
    if (spec?.rawContext === "..") {
      args.push("--project-directory", "infra");
    }
    args.push("-p", `fa-${slug}`, "-f", composePath);
    if (slug === "wild-ones") {
      args.push("-f", "infra/docker-compose.wild-ones.local.yml");
    } else {
      const overrideRel = `infra/local-overrides/${slug}.yml`;
      if (existsSync(path.join(repoRoot, overrideRel))) {
        args.push("-f", overrideRel);
      }
    }
    args.push(...upArgs);
    steps.push({ name: slug, args });
  }
  return steps;
}

function runDocker(args, env) {
  const res = spawnSync("docker", args, {
    cwd: repoRoot,
    env,
    stdio: "inherit",
  });
  return res.status ?? 1;
}

function checkDockerReady() {
  const ver = spawnSync("docker", ["compose", "version"], { encoding: "utf8" });
  if (ver.status !== 0) {
    console.error("Docker Compose is not installed or not on PATH.");
    console.error("");
    console.error("To install Docker Desktop on Windows:");
    console.error("  winget install Docker.DockerDesktop");
    console.error("Then start Docker Desktop and re-run: pnpm docker:local:up");
    console.error("");
    console.error("Or test immediately WITHOUT Docker right now using:");
    console.error("  pnpm dev:arcade");
    process.exit(1);
  }
  const info = spawnSync("docker", ["info"], { encoding: "utf8" });
  if (info.status !== 0) {
    console.error("Docker is installed, but the Docker daemon is not running.");
    console.error("Start Docker Desktop, wait for the engine to be ready, then re-run: pnpm docker:local:up");
    process.exit(1);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const printOnly = argv.includes("--print-commands");
  const noBuild = argv.includes("--no-build");
  const titlesIdx = argv.indexOf("--titles");
  const action = argv.find((a) => !a.startsWith("--") && (titlesIdx < 0 || a !== argv[titlesIdx + 1])) ?? "up";

  const assetsRoot = defaultAssetsRoot();
  const titles =
    titlesIdx >= 0 && argv[titlesIdx + 1]
      ? argv[titlesIdx + 1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : detectProvisionedLocalTitles(assetsRoot);

  if (printOnly) {
    const plan = buildLocalDockerPlan({
      titles: titles.length > 0 ? titles : ["empires-and-allies", "wild-ones"],
      build: !noBuild,
    });
    for (const step of plan) {
      console.log(`docker ${step.args.join(" ")}`);
    }
    return;
  }

  checkDockerReady();
  mkdirSync(assetsRoot, { recursive: true });
  const env = buildLocalDockerEnv(assetsRoot);

  if (action === "down") {
    for (const slug of titles.length > 0 ? titles : ["empires-and-allies", "wild-ones"]) {
      const composeFile = `titles/${slug}/docker-compose.title.yml`;
      if (existsSync(path.join(repoRoot, composeFile))) {
        runDocker(["compose", "-p", `fa-${slug}`, "-f", composeFile, "down"], env);
      }
    }
    const code = runDocker(
      ["compose", "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.local.yml", "down"],
      env,
    );
    process.exit(code);
  }

  if (action === "status") {
    const code = runDocker(["ps", "--format", "table {{.Names}}\t{{.Status}}\t{{.Ports}}"], env);
    process.exit(code);
  }

  const plan = buildLocalDockerPlan({ titles, build: !noBuild });
  console.log(`Starting Flash Arcade local Docker stack (assets root: ${assetsRoot})`);
  console.log(
    titles.length > 0
      ? `Provisioned playable Title containers: ${titles.join(", ")}`
      : "No external Title assets detected yet — starting Core stack only (provision with `pnpm assets:provision`).",
  );

  for (const step of plan) {
    console.log(`\n==> [${step.name}] docker ${step.args.join(" ")}`);
    const code = runDocker(step.args, env);
    if (code !== 0) {
      process.exit(code);
    }
  }

  console.log("\nFlash Arcade local Docker stack is UP!");
  console.log("  Web Hub:   http://localhost:8080/");
  console.log("  Get Apps:  http://localhost:8080/downloads");
  console.log("  Admin:     arcade_admin / AdminPassword123!");
  console.log("  Player:    player_one   / Password123!");
  console.log("  Stop all:  pnpm docker:local:down");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
