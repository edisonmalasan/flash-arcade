#!/usr/bin/env node
/**
 * Activates `build.rs` and optional `tauri-build` build-dependency for `--features tauri-desktop`
 * builds (Windows MSVC / GitHub Actions CI).
 *
 * Usage:
 *   node apps/launcher/src-tauri/prepare-tauri-build.mjs
 *   node apps/launcher/src-tauri/prepare-tauri-build.mjs --restore
 */
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildRsTemplate = path.join(__dirname, "build.rs.tauri");
const buildRsTarget = path.join(__dirname, "build.rs");
const cargoTomlPath = path.join(__dirname, "Cargo.toml");

const restore = process.argv.includes("--restore");

const BUILD_DEP_MARKER = "\n[build-dependencies]\ntauri-build = { version = \"2\", optional = true }\n";

if (restore) {
  if (existsSync(buildRsTarget)) {
    rmSync(buildRsTarget);
  }
  const toml = readFileSync(cargoTomlPath, "utf8");
  const cleaned = toml
    .replace(/\r?\n  "dep:tauri-build",/, "")
    .replace(/\r?\n\[build-dependencies\]\r?\ntauri-build = \{ version = "2", optional = true \}\r?\n?/, "\n")
    .trimEnd() + "\n";
  if (cleaned !== toml) {
    writeFileSync(cargoTomlPath, cleaned, "utf8");
  }
  console.log("Restored default zero-build-dep Cargo.toml and removed generated build.rs.");
  process.exit(0);
}

copyFileSync(buildRsTemplate, buildRsTarget);

let toml = readFileSync(cargoTomlPath, "utf8");
if (!toml.includes('"dep:tauri-build"')) {
  toml = toml.replace(
    '  "dep:serde_json",\n]',
    '  "dep:serde_json",\n  "dep:tauri-build",\n]',
  );
  if (!toml.includes('"dep:tauri-build"')) {
    toml = toml.replace(
      '  "dep:serde_json",\r\n]',
      '  "dep:serde_json",\r\n  "dep:tauri-build",\r\n]',
    );
  }
}
if (!toml.includes("[build-dependencies]")) {
  toml = toml.trimEnd() + "\n" + BUILD_DEP_MARKER;
}
writeFileSync(cargoTomlPath, toml, "utf8");
console.log("Prepared apps/launcher/src-tauri for --features tauri-desktop build.");
