#!/usr/bin/env node
/**
 * Emits the modular docker compose `-f` arguments combining infra/docker-compose.yml
 * with every integrated titles/<slug>/docker-compose.title.yml.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const titlesRoot = path.join(repoRoot, "titles");

const files = ["infra/docker-compose.yml"];
if (existsSync(titlesRoot)) {
  for (const dirent of readdirSync(titlesRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!dirent.isDirectory()) continue;
    const candidate = path.join(titlesRoot, dirent.name, "docker-compose.title.yml");
    if (existsSync(candidate)) {
      files.push(`titles/${dirent.name}/docker-compose.title.yml`);
    }
  }
}

console.log(files.map((f) => `-f ${f}`).join(" "));
