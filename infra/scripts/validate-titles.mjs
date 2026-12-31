#!/usr/bin/env node
/**
 * Validates every per-Title integration directory under titles/<slug>/ against
 * docs/game-adapter-contract.md and ADRs 0003, 0005, 0006, 0009, 0010, 0013.
 *
 * Usage:
 *   node infra/scripts/validate-titles.mjs [--run-tests] [--only <slug>]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const titlesRoot = path.join(repoRoot, "titles");

const FORBIDDEN_EXTENSIONS = [
  ".swf",
  ".warc",
  ".warc.gz",
  ".exe",
  ".dll",
  ".msi",
  ".apk",
  ".air",
];

const args = process.argv.slice(2);
const runTests = args.includes("--run-tests");
const onlyIdx = args.indexOf("--only");
const onlySlug = onlyIdx >= 0 ? args[onlyIdx + 1] : null;

async function loadSharedSchemas() {
  const sharedDist = path.join(repoRoot, "packages", "shared", "dist", "index.js");
  if (!existsSync(sharedDist)) {
    console.error("ERROR: @flash-arcade/shared is not built. Run `pnpm --filter @flash-arcade/shared build` first.");
    process.exit(1);
  }
  return import(`file://${sharedDist.replace(/\\/g, "/")}`);
}

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__pycache__") continue;
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function validateComposeFile(composeText, slug) {
  const errors = [];
  const lines = composeText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s+ports:\s*(#.*)?$/.test(line)) {
      errors.push(`docker-compose.title.yml line ${i + 1}: public 'ports:' mapping is forbidden by ADR 0005 (use 'expose:' on internal network only).`);
    }
  }
  if (!composeText.includes("flash-arcade-internal")) {
    errors.push("docker-compose.title.yml must attach services to the 'flash-arcade-internal' network.");
  }
  if (!composeText.includes(`title-${slug}`)) {
    errors.push(`docker-compose.title.yml must define service 'title-${slug}'.`);
  }
  return errors;
}

function validateCaddySnippet(caddyText, slug, requireInternalBlock = false) {
  const errors = [];
  if (!caddyText.includes(`${slug}.play.`)) {
    errors.push(`Caddyfile.snippet must declare subdomain '${slug}.play.{$FA_DOMAIN}'.`);
  }
  if (!caddyText.includes("/_fa/redeem")) {
    errors.push("Caddyfile.snippet must route '/_fa/redeem*' to api:4000.");
  }
  if (!caddyText.includes("forward_auth")) {
    errors.push("Caddyfile.snippet must protect game routes with Caddy 'forward_auth'.");
  }
  if (!/\broute\s*\{/.test(caddyText) || !caddyText.includes('request_header X-FA-Friend-Ids ""')) {
    errors.push(
      'Caddyfile.snippet must wrap forward_auth in `route { ... }` and seed `request_header X-FA-Friend-Ids ""` so 0-friend Players pass HMAC verification.',
    );
  }
  if (!caddyText.includes("X-FA-Signature")) {
    errors.push("Caddyfile.snippet must copy 'X-FA-Signature' (and all X-FA-* headers) from forward_auth.");
  }
  if (!caddyText.includes("/health")) {
    errors.push("Caddyfile.snippet must block public '/health' access (ADR 0005).");
  }
  if (requireInternalBlock && !caddyText.includes("/_fa/internal")) {
    errors.push("Caddyfile.snippet must explicitly block public '/_fa/internal*' access when adminGrants.supported is true.");
  }
  return errors;
}

async function main() {
  const { TitleManifestSchema, AssetManifestSchema } = await loadSharedSchemas();

  // Whole-repo ADR 0003 prohibited binary scan across all Git-tracked files
  const gitList = spawnSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" });
  if (gitList.status === 0 && gitList.stdout) {
    const repoViolations = gitList.stdout
      .split("\0")
      .filter(Boolean)
      .filter((rel) => FORBIDDEN_EXTENSIONS.some((ext) => rel.toLowerCase().endsWith(ext)));
    if (repoViolations.length > 0) {
      console.error("\n[FAIL] Whole-repo ADR 0003 prohibited binary scan:");
      for (const rel of repoViolations) {
        console.error(`  - Forbidden tracked binary in Git: ${rel}`);
      }
      process.exit(1);
    }
    console.log("[PASS] Whole-repo Git tracked-file scan: 0 prohibited binaries (ADR 0003)");
  }

  if (!existsSync(titlesRoot)) {
    console.log("No titles/ directory found.");
    return;
  }

  const dirs = readdirSync(titlesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => !onlySlug || name === onlySlug)
    .sort();

  const seenPorts = new Map();
  const seenServices = new Map();

  if (dirs.length === 0) {
    console.log(onlySlug ? `No title directory matching '${onlySlug}'.` : "No per-Title integrations under titles/ yet (0 validated).");
    if (onlySlug) process.exit(1);
    return;
  }

  let totalErrors = 0;

  for (const dirName of dirs) {
    const titleDir = path.join(titlesRoot, dirName);
    const errors = [];

    const requiredFiles = [
      "title.manifest.json",
      "assets.manifest.json",
      "Dockerfile",
      "docker-compose.title.yml",
      "Caddyfile.snippet",
      "README.md",
    ];
    for (const rel of requiredFiles) {
      if (!existsSync(path.join(titleDir, rel))) {
        errors.push(`Missing required file: ${rel}`);
      }
    }
    for (const reqDir of ["adapter", "patches", "tests"]) {
      const p = path.join(titleDir, reqDir);
      if (!existsSync(p) || !statSync(p).isDirectory()) {
        errors.push(`Missing required directory: ${reqDir}/`);
      }
    }

    // ADR 0003 binary scan
    for (const file of walkFiles(titleDir)) {
      const lower = file.toLowerCase();
      if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        errors.push(`Forbidden binary/asset in Git (ADR 0003): ${path.relative(repoRoot, file)}`);
      }
    }

    let manifest = null;
    const manifestPath = path.join(titleDir, "title.manifest.json");
    if (existsSync(manifestPath)) {
      try {
        manifest = TitleManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
        if (manifest.slug !== dirName) {
          errors.push(`Manifest slug '${manifest.slug}' does not match directory name '${dirName}'.`);
        }
        if (manifest.service.composeService !== `title-${dirName}`) {
          errors.push(`composeService must be 'title-${dirName}', got '${manifest.service.composeService}'.`);
        }
        if (seenPorts.has(manifest.service.internalPort)) {
          errors.push(
            `internalPort ${manifest.service.internalPort} collides with '${seenPorts.get(manifest.service.internalPort)}'.`,
          );
        } else {
          seenPorts.set(manifest.service.internalPort, dirName);
        }
        if (seenServices.has(manifest.service.composeService)) {
          errors.push(
            `composeService '${manifest.service.composeService}' collides with '${seenServices.get(manifest.service.composeService)}'.`,
          );
        } else {
          seenServices.set(manifest.service.composeService, dirName);
        }
        if (manifest.adminGrants?.supported && manifest.adminGrants.resources.length === 0) {
          errors.push("title.manifest.json declares adminGrants.supported=true but defines zero safe resources.");
        }
      } catch (err) {
        errors.push(`Invalid title.manifest.json: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const assetsPath = path.join(titleDir, "assets.manifest.json");
    if (existsSync(assetsPath)) {
      try {
        const assetManifest = AssetManifestSchema.parse(JSON.parse(readFileSync(assetsPath, "utf8")));
        if (assetManifest.titleSlug !== dirName) {
          errors.push(`assets.manifest.json titleSlug '${assetManifest.titleSlug}' does not match '${dirName}'.`);
        }
      } catch (err) {
        errors.push(`Invalid assets.manifest.json: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const composePath = path.join(titleDir, "docker-compose.title.yml");
    if (existsSync(composePath)) {
      errors.push(...validateComposeFile(readFileSync(composePath, "utf8"), dirName));
    }

    const caddyPath = path.join(titleDir, "Caddyfile.snippet");
    if (existsSync(caddyPath)) {
      errors.push(
        ...validateCaddySnippet(
          readFileSync(caddyPath, "utf8"),
          dirName,
          Boolean(manifest?.adminGrants?.supported),
        ),
      );
    }

    const dockerfilePath = path.join(titleDir, "Dockerfile");
    if (existsSync(dockerfilePath)) {
      const df = readFileSync(dockerfilePath, "utf8");
      if (!df.includes("FROM ")) {
        errors.push("Dockerfile must contain a valid FROM instruction.");
      }
      if (manifest && !df.includes(manifest.upstream.pinnedCommit)) {
        errors.push(`Dockerfile should reference pinned upstream commit '${manifest.upstream.pinnedCommit}'.`);
      }
    }

    if (errors.length > 0) {
      totalErrors += errors.length;
      console.error(`\n[FAIL] titles/${dirName}`);
      for (const e of errors) console.error(`  - ${e}`);
      continue;
    }

    console.log(`[PASS] titles/${dirName} contract & security checks`);

    if (runTests && manifest) {
      console.log(`  -> Running tests: ${manifest.testing.command}`);
      const res = spawnSync(manifest.testing.command, {
        cwd: repoRoot,
        shell: true,
        stdio: "inherit",
      });
      if (res.status !== 0) {
        totalErrors += 1;
        console.error(`[FAIL] titles/${dirName} automated test suite exited with code ${res.status}`);
      } else {
        console.log(`[PASS] titles/${dirName} automated tests`);
      }
    }
  }

  if (totalErrors > 0) {
    console.error(`\nTitle validation failed with ${totalErrors} error(s).`);
    process.exit(1);
  }
  console.log(`\nValidated ${dirs.length} Title integration(s) with 0 errors.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
