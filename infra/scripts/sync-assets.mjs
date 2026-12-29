#!/usr/bin/env node
/**
 * Reads titles/<slug>/assets.manifest.json files and checks or downloads external
 * R2/CDN game assets with SHA-256 verification (ADR 0003 & ADR 0006).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const titlesRoot = path.join(repoRoot, "titles");

const dryRun = process.argv.includes("--dry-run");
const cacheDir = process.env.FA_ASSET_CACHE_DIR ?? path.join(repoRoot, "assets-cache");
const cdnBase = (process.env.FA_ASSET_CDN_BASE_URL ?? "https://assets.flasharcade.local").replace(/\/$/, "");

async function main() {
  if (!existsSync(titlesRoot)) return;
  const dirs = readdirSync(titlesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const slug of dirs) {
    const manifestPath = path.join(titlesRoot, slug, "assets.manifest.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    console.log(`[assets] ${slug}: ${manifest.assets.length} external asset(s)`);

    for (const item of manifest.assets) {
      const resolvedUrl = item.sourceUrl.replace("${FA_ASSET_CDN_BASE_URL}", cdnBase);
      const dest = path.join(cacheDir, slug, item.targetPath);
      if (dryRun) {
        console.log(`  [dry-run] ${item.id} -> ${resolvedUrl} (sha256=${item.sha256})`);
        continue;
      }
      mkdirSync(path.dirname(dest), { recursive: true });
      const res = await fetch(resolvedUrl);
      if (!res.ok) {
        throw new Error(`Failed downloading ${resolvedUrl}: HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const actualHash = createHash("sha256").update(buf).digest("hex");
      if (item.sha256 !== "PENDING_PROVISION" && actualHash !== item.sha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch for ${item.id}: expected ${item.sha256}, got ${actualHash}`);
      }
      writeFileSync(dest, buf);
      console.log(`  [ok] ${item.id} (${buf.length} bytes, sha256=${actualHash.slice(0, 12)}...)`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
