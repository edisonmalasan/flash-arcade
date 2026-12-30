#!/usr/bin/env node
/**
 * Compose orchestration helper for Flash Arcade.
 *
 * Usage:
 *   node infra/scripts/compose-merge.mjs              # prints combined `-f` flags (default)
 *   node infra/scripts/compose-merge.mjs --commands   # prints per-Title standalone docker compose commands
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, "..", "..");

export function discoverTitleComposeSpecs(repoRoot = defaultRepoRoot) {
  const titlesRoot = path.join(repoRoot, "titles");
  const specs = [];
  if (!existsSync(titlesRoot)) return specs;

  for (const dirent of readdirSync(titlesRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!dirent.isDirectory()) continue;
    const relFile = `titles/${dirent.name}/docker-compose.title.yml`;
    const absFile = path.join(repoRoot, relFile);
    if (!existsSync(absFile)) continue;

    const raw = readFileSync(absFile, "utf8");
    const match = raw.match(/^\s*context:\s*([^\s#]+)/m);
    const rawContext = match ? match[1].trim() : "../..";
    const resolvedContext = rawContext.includes("${")
      ? rawContext.replace(/^\$\{[^:}]+:-([^}]+)\}$/, "$1")
      : rawContext;

    // Files written with `context: ..` resolve to repoRoot when `--project-directory infra` is used;
    // files written with `context: ../..` resolve to repoRoot directly from `titles/<slug>`.
    const projectDir = resolvedContext === ".." ? "infra" : `titles/${dirent.name}`;
    const expectedRoot = path.resolve(repoRoot, projectDir, resolvedContext);

    specs.push({
      slug: dirent.name,
      file: relFile,
      rawContext: resolvedContext,
      projectDir,
      resolvesToRepoRoot: expectedRoot === path.resolve(repoRoot),
      command:
        resolvedContext === ".."
          ? `docker compose --env-file .env --project-directory infra -p fa-${dirent.name} -f ${relFile} up -d --build`
          : `docker compose --env-file .env -p fa-${dirent.name} -f ${relFile} up -d --build`,
    });
  }

  return specs;
}

export function buildMergedComposeArgs(repoRoot = defaultRepoRoot) {
  const specs = discoverTitleComposeSpecs(repoRoot);
  return ["infra/docker-compose.yml", ...specs.map((s) => s.file)]
    .map((f) => `-f ${f}`)
    .join(" ");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes("--commands")) {
    console.log("# 1. Core platform (creates flash-arcade-internal network, PostgreSQL 17, Redis 7, API, Web, Caddy):");
    console.log("docker compose --env-file .env -f infra/docker-compose.yml up -d --build");
    console.log("\n# 2. Integrated Titles (start all or any subset whose external assets are provisioned):");
    for (const spec of discoverTitleComposeSpecs(defaultRepoRoot)) {
      console.log(spec.command);
    }
  } else {
    console.log(buildMergedComposeArgs(defaultRepoRoot));
  }
}
