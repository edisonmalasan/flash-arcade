import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectTitleAssets, provisionFromSource } from "../sync-assets.mjs";

test("provisionFromSource stages matching files, verifies SHA-256, and rejects tampered files", () => {
  const workDir = mkdtempSync(path.join(tmpdir(), "fa-sync-assets-test-"));
  try {
    const srcDir = path.join(workDir, "drop-in");
    const cacheDir = path.join(workDir, "cache");
    mkdirSync(path.join(srcDir, "assets"), { recursive: true });
    mkdirSync(path.join(srcDir, "ruffle"), { recursive: true });

    const swfBytes = Buffer.from("FWS-dummy-verified-client-payload");
    const swfHash = createHash("sha256").update(swfBytes).digest("hex");
    writeFileSync(path.join(srcDir, "game.swf"), swfBytes);
    writeFileSync(path.join(srcDir, "assets", "map.dat"), '{"ok":true}');
    writeFileSync(path.join(srcDir, "ruffle", "ruffle.js"), "// ruffle");

    const manifestPath = path.join(workDir, "assets.manifest.json");
    const manifest = {
      titleSlug: "demo-title",
      assets: [
        { id: "client", targetPath: "game.swf", sha256: swfHash, sourceUrl: "https://cdn.invalid/game.swf" },
        { id: "maps", targetPath: "assets/", sha256: "PENDING_PROVISION", sourceUrl: "https://cdn.invalid/assets/" },
        { id: "ruffle", targetPath: "ruffle/", sha256: "PENDING_PROVISION", sourceUrl: "https://cdn.invalid/ruffle/" },
      ],
    };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const res = provisionFromSource({
      slug: "demo-title",
      manifest,
      manifestPath,
      sourcePath: srcDir,
      cacheDir,
    });

    assert.equal(res.mismatches.length, 0);
    assert.equal(res.staged.length, 3);
    assert.equal(res.inspection.ready, true);
    assert.equal(res.inspection.verifiedCount, 1);
    assert.equal(res.inspection.presentUnpinnedCount, 2);

    // Tampered file fails SHA-256 verification and is not kept in cache
    const tamperedDir = path.join(workDir, "tampered");
    mkdirSync(tamperedDir, { recursive: true });
    writeFileSync(path.join(tamperedDir, "game.swf"), "CORRUPTED");
    const badRes = provisionFromSource({
      slug: "demo-title",
      manifest,
      manifestPath,
      sourcePath: tamperedDir,
      cacheDir: path.join(workDir, "cache-bad"),
    });
    assert.equal(badRes.mismatches.length, 1);
    assert.equal(badRes.inspection.ready, false);
    assert.equal(badRes.inspection.missingCount, 3);

    // Lock-hashes replaces PENDING_PROVISION on single-file entries cleanly
    const lockManifestPath = path.join(workDir, "lock.manifest.json");
    const lockManifest = {
      titleSlug: "lock-title",
      assets: [
        { id: "client", targetPath: "game.swf", sha256: "PENDING_PROVISION", sourceUrl: "https://cdn.invalid/game.swf" },
      ],
    };
    writeFileSync(lockManifestPath, JSON.stringify(lockManifest, null, 2));
    const lockRes = provisionFromSource({
      slug: "lock-title",
      manifest: lockManifest,
      manifestPath: lockManifestPath,
      sourcePath: srcDir,
      cacheDir: path.join(workDir, "cache-lock"),
      lockHashes: true,
    });
    assert.equal(lockRes.updatedManifest, true);
    const persisted = JSON.parse(readFileSync(lockManifestPath, "utf8"));
    assert.equal(persisted.assets[0].sha256, swfHash);
    const recheck = inspectTitleAssets("lock-title", persisted, path.join(workDir, "cache-lock"));
    assert.equal(recheck.verifiedCount, 1);
    assert.equal(recheck.ready, true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
