#!/usr/bin/env node
/**
 * Flash Arcade External Asset Provisioning, Checksum Verification & R2 Sync CLI
 * (ADRs 0003, 0006, 0008, 0012).
 *
 * Modes:
 *   --status [--only <slug>] [--json]
 *       Report staged asset readiness and SHA-256 verification across all Titles.
 *   --verify [--only <slug>] [--strict]
 *       Verify SHA-256 checksums of all staged files (exits non-zero on mismatch,
 *       or also on missing files when --strict is set).
 *   --provision <slug|all> --from <dir|zip|tar.gz> [--lock-hashes]
 *       Stage external binaries/SWFs/WARCs from a user-supplied archive or directory
 *       into FA_ASSET_CACHE_DIR/<slug>/<targetPath>, verify hashes, and report gaps.
 *   --lock-hashes <slug|all>
 *       Replace PENDING_PROVISION single-file sha256 entries with verified local hashes.
 *   --upload-r2 [--only <slug>]
 *       Upload verified staged assets to Cloudflare R2 / S3 using SigV4 signing.
 *   --download [--dry-run] [--only <slug>]
 *       Download assets from FA_ASSET_CDN_BASE_URL and verify SHA-256 digests.
 */
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const defaultTitlesRoot = path.join(repoRoot, "titles");
const defaultCacheDir = path.join(homedir(), ".flash-arcade", "assets");

const PENDING_RE = /^PENDING/i;

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function isDirTarget(targetPath) {
  return targetPath.endsWith("/");
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function loadTitleAssetManifests(titlesRoot = defaultTitlesRoot, onlySlug = null) {
  if (!existsSync(titlesRoot)) return [];
  const dirs = readdirSync(titlesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => !onlySlug || onlySlug === "all" || name === onlySlug)
    .sort();

  const out = [];
  for (const slug of dirs) {
    const manifestPath = path.join(titlesRoot, slug, "assets.manifest.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    out.push({ slug, manifestPath, manifest });
  }
  return out;
}

export function inspectTitleAssets(slug, manifest, cacheDir) {
  const titleCache = path.join(cacheDir, slug);
  const items = [];
  let verifiedCount = 0;
  let presentUnpinnedCount = 0;
  let missingCount = 0;
  let mismatchCount = 0;

  for (const asset of manifest.assets ?? []) {
    const targetRel = asset.targetPath;
    const dest = path.join(titleCache, targetRel);
    const dirMode = isDirTarget(targetRel);
    const expectedHash = String(asset.sha256 ?? "");
    const pinned = expectedHash.length === 64 && !PENDING_RE.test(expectedHash);
    const isRequired = asset.required !== false;

    if (dirMode) {
      const files = existsSync(dest) && statSync(dest).isDirectory() ? walkFiles(dest) : [];
      if (files.length === 0) {
        if (isRequired) missingCount += 1;
        items.push({
          id: asset.id,
          targetPath: targetRel,
          kind: "directory",
          status: isRequired ? "missing" : "optional_missing",
          expectedSha256: expectedHash,
          actualSha256: null,
          fileCount: 0,
        });
      } else {
        presentUnpinnedCount += 1;
        items.push({
          id: asset.id,
          targetPath: targetRel,
          kind: "directory",
          status: "present_dir",
          expectedSha256: expectedHash,
          actualSha256: null,
          fileCount: files.length,
        });
      }
      continue;
    }

    if (!existsSync(dest) || !statSync(dest).isFile()) {
      if (isRequired) missingCount += 1;
      items.push({
        id: asset.id,
        targetPath: targetRel,
        kind: "file",
        status: isRequired ? "missing" : "optional_missing",
        expectedSha256: expectedHash,
        actualSha256: null,
        sizeBytes: 0,
      });
      continue;
    }

    const actual = sha256File(dest);
    const sizeBytes = statSync(dest).size;
    if (pinned) {
      if (actual === expectedHash.toLowerCase()) {
        verifiedCount += 1;
        items.push({
          id: asset.id,
          targetPath: targetRel,
          kind: "file",
          status: "verified",
          expectedSha256: expectedHash.toLowerCase(),
          actualSha256: actual,
          sizeBytes,
        });
      } else {
        mismatchCount += 1;
        items.push({
          id: asset.id,
          targetPath: targetRel,
          kind: "file",
          status: "mismatch",
          expectedSha256: expectedHash.toLowerCase(),
          actualSha256: actual,
          sizeBytes,
        });
      }
    } else {
      presentUnpinnedCount += 1;
      items.push({
        id: asset.id,
        targetPath: targetRel,
        kind: "file",
        status: "present_unpinned",
        expectedSha256: expectedHash,
        actualSha256: actual,
        sizeBytes,
      });
    }
  }

  return {
    slug,
    cacheDir: titleCache,
    total: items.length,
    verifiedCount,
    presentUnpinnedCount,
    missingCount,
    mismatchCount,
    ready: missingCount === 0 && mismatchCount === 0,
    items,
  };
}

function extractArchiveIfNeeded(sourcePath) {
  const resolved = path.resolve(sourcePath);
  if (!existsSync(resolved)) {
    throw new Error(`Provisioning source does not exist: ${resolved}`);
  }
  const st = statSync(resolved);
  if (st.isDirectory()) {
    return { rootDir: resolved, cleanup: null };
  }

  const lower = resolved.toLowerCase();
  const extractDir = mkdtempSync(path.join(tmpdir(), "fa-provision-"));
  try {
    if (lower.endsWith(".zip")) {
      if (process.platform === "win32") {
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${resolved.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
          ],
          { stdio: "inherit", windowsHide: true },
        );
      } else {
        execFileSync("unzip", ["-q", "-o", resolved, "-d", extractDir], { stdio: "inherit" });
      }
    } else if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".tar")) {
      execFileSync("tar", ["-xf", resolved, "-C", extractDir], { stdio: "inherit", windowsHide: true });
    } else {
      // Single file passed directly
      copyFileSync(resolved, path.join(extractDir, path.basename(resolved)));
    }
    return {
      rootDir: extractDir,
      cleanup: () => rmSync(extractDir, { recursive: true, force: true }),
    };
  } catch (err) {
    rmSync(extractDir, { recursive: true, force: true });
    throw err;
  }
}

function findMatchingSource(rootDir, slug, targetPath) {
  const cleanRel = targetPath.replace(/^\/+/, "").replace(/\/+$/, "");
  const baseName = path.basename(cleanRel);
  const directCandidates = [
    path.join(rootDir, slug, cleanRel),
    path.join(rootDir, cleanRel),
    path.join(rootDir, "web", cleanRel),
    path.join(rootDir, "web", "web", cleanRel),
    path.join(rootDir, "public", cleanRel),
    path.join(rootDir, "static", cleanRel),
  ];

  for (const candidate of directCandidates) {
    if (existsSync(candidate)) {
      const st = statSync(candidate);
      if (isDirTarget(targetPath) ? st.isDirectory() : st.isFile()) {
        return candidate;
      }
    }
  }

  // Fallback recursive search by suffix or basename (for single files or named directories)
  const queue = [rootDir];
  const normalizedSuffix = `/${cleanRel.replace(/\\/g, "/").toLowerCase()}`;
  let basenameMatch = null;
  while (queue.length > 0) {
    const dir = queue.shift();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const unixRel = `/${path.relative(rootDir, full).replace(/\\/g, "/").toLowerCase()}`;
      if (isDirTarget(targetPath)) {
        if (entry.isDirectory()) {
          if (unixRel.endsWith(normalizedSuffix)) return full;
          if (entry.name.toLowerCase() === baseName.toLowerCase() && !basenameMatch) {
            basenameMatch = full;
          }
          queue.push(full);
        }
      } else if (entry.isFile()) {
        if (unixRel.endsWith(normalizedSuffix)) return full;
        if (entry.name.toLowerCase() === baseName.toLowerCase() && !basenameMatch) {
          basenameMatch = full;
        }
      } else if (entry.isDirectory()) {
        queue.push(full);
      }
    }
  }
  return basenameMatch;
}

export function provisionFromSource({
  slug,
  manifest,
  manifestPath,
  sourcePath,
  cacheDir,
  lockHashes = false,
}) {
  const { rootDir, cleanup } = extractArchiveIfNeeded(sourcePath);
  const titleCache = path.join(cacheDir, slug);
  mkdirSync(titleCache, { recursive: true });

  const staged = [];
  const skipped = [];
  const mismatches = [];
  let updatedManifest = false;

  try {
    for (const asset of manifest.assets ?? []) {
      const targetRel = asset.targetPath;
      const src = findMatchingSource(rootDir, slug, targetRel);
      if (!src) {
        skipped.push(asset.id);
        continue;
      }

      const dest = path.join(titleCache, targetRel);
      if (isDirTarget(targetRel)) {
        mkdirSync(dest, { recursive: true });
        cpSync(src, dest, { recursive: true, force: true });
        staged.push({ id: asset.id, targetPath: targetRel, source: src, sha256: null });
      } else {
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        const actual = sha256File(dest);
        const expected = String(asset.sha256 ?? "");
        const pinned = expected.length === 64 && !PENDING_RE.test(expected);
        if (pinned && actual !== expected.toLowerCase()) {
          mismatches.push({
            id: asset.id,
            targetPath: targetRel,
            expected: expected.toLowerCase(),
            actual,
          });
          rmSync(dest, { force: true });
          continue;
        }
        if (lockHashes && !pinned) {
          asset.sha256 = actual;
          updatedManifest = true;
        }
        staged.push({ id: asset.id, targetPath: targetRel, source: src, sha256: actual });
      }
    }

    if (updatedManifest && manifestPath) {
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
  } finally {
    cleanup?.();
  }

  return {
    slug,
    staged,
    skipped,
    mismatches,
    updatedManifest,
    inspection: inspectTitleAssets(slug, manifest, cacheDir),
  };
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function uploadBufferToR2({ endpoint, bucket, accessKeyId, secretAccessKey, key, body }) {
  const endpointUrl = new URL(endpoint);
  const host = endpointUrl.host;
  const encodedKey = key
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  const canonicalUri = `/${encodeURIComponent(bucket)}/${encodedKey}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const payloadHash = sha256Hex(body);

  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(Buffer.from(canonicalRequest, "utf8")),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const uploadUrl = `${endpointUrl.origin}${canonicalUri}`;
  const res = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      authorization,
    },
    body,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`R2 upload failed for ${key}: HTTP ${res.status} ${errText.slice(0, 200)}`);
  }
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

async function main() {
  const args = process.argv.slice(2);
  const cacheDir = path.resolve(process.env.FA_ASSET_CACHE_DIR ?? defaultCacheDir);
  const cdnBase = (process.env.FA_ASSET_CDN_BASE_URL ?? "https://assets.flasharcade.local").replace(/\/$/, "");
  const onlySlug = getArgValue(args, "--only") ?? getArgValue(args, "--provision") ?? getArgValue(args, "--lock-hashes");
  const jsonOutput = args.includes("--json");
  const dryRun = args.includes("--dry-run");
  const strict = args.includes("--strict");
  const lockHashes = args.includes("--lock-hashes");

  const isStatus = args.includes("--status");
  const isVerify = args.includes("--verify");
  const isProvision = args.includes("--provision");
  const isUploadR2 = args.includes("--upload-r2");

  const manifests = loadTitleAssetManifests(defaultTitlesRoot, onlySlug);
  if (manifests.length === 0) {
    console.error(`No matching Title asset manifests found${onlySlug ? ` for '${onlySlug}'` : ""}.`);
    process.exit(1);
  }

  if (isProvision) {
    const fromPath = getArgValue(args, "--from");
    if (!fromPath) {
      console.error("Usage: node infra/scripts/sync-assets.mjs --provision <slug|all> --from <dir|zip|tar.gz> [--lock-hashes]");
      process.exit(1);
    }
    const results = [];
    let hasMismatch = false;
    for (const { slug, manifest, manifestPath } of manifests) {
      const res = provisionFromSource({
        slug,
        manifest,
        manifestPath,
        sourcePath: fromPath,
        cacheDir,
        lockHashes,
      });
      results.push(res);
      if (res.mismatches.length > 0) hasMismatch = true;
      if (!jsonOutput) {
        console.log(
          `[provision] ${slug}: staged=${res.staged.length}, missing=${res.inspection.missingCount}, mismatches=${res.mismatches.length}`,
        );
        for (const m of res.mismatches) {
          console.error(`  [MISMATCH] ${m.id} (${m.targetPath}): expected ${m.expected}, got ${m.actual}`);
        }
        for (const item of res.inspection.items.filter((i) => i.status === "missing")) {
          console.log(`  [missing] ${item.id} -> ${item.targetPath} (sha256=${item.expectedSha256})`);
        }
      }
    }
    if (jsonOutput) console.log(JSON.stringify({ cacheDir, results }, null, 2));
    if (hasMismatch) process.exit(1);
    return;
  }

  if (isStatus || isVerify || (lockHashes && !isProvision)) {
    const reports = [];
    let totalMismatches = 0;
    let totalMissing = 0;
    for (const { slug, manifest, manifestPath } of manifests) {
      const report = inspectTitleAssets(slug, manifest, cacheDir);
      if (lockHashes && !isProvision) {
        let changed = false;
        for (const item of report.items) {
          if (item.status === "present_unpinned" && item.actualSha256) {
            const entry = manifest.assets.find((a) => a.id === item.id);
            if (entry) {
              entry.sha256 = item.actualSha256;
              changed = true;
            }
          }
        }
        if (changed) {
          writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        }
      }
      totalMismatches += report.mismatchCount;
      totalMissing += report.missingCount;
      reports.push(report);

      if (!jsonOutput) {
        const badge = report.ready ? "READY" : report.mismatchCount > 0 ? "HASH_MISMATCH" : "INCOMPLETE";
        console.log(
          `[assets] ${slug.padEnd(20)} ${badge.padEnd(14)} verified=${report.verifiedCount} staged=${report.presentUnpinnedCount} missing=${report.missingCount} mismatch=${report.mismatchCount}`,
        );
        for (const item of report.items) {
          if (item.status === "mismatch") {
            console.error(`  [MISMATCH] ${item.id} (${item.targetPath}): expected ${item.expectedSha256}, got ${item.actualSha256}`);
          } else if (item.status === "missing") {
            console.log(`  [missing]  ${item.id} -> ${item.targetPath} (expected=${item.expectedSha256})`);
          } else if (item.status === "present_unpinned") {
            console.log(`  [unpinned] ${item.id} -> ${item.targetPath} (sha256=${item.actualSha256})`);
          }
        }
      }
    }
    if (jsonOutput) console.log(JSON.stringify({ cacheDir, reports }, null, 2));
    if (isVerify && (totalMismatches > 0 || (strict && totalMissing > 0))) {
      process.exit(1);
    }
    return;
  }

  if (isUploadR2) {
    const endpoint = process.env.R2_ENDPOINT;
    const bucket = process.env.R2_BUCKET;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      console.error("R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY are required for --upload-r2.");
      process.exit(1);
    }
    let uploaded = 0;
    for (const { slug, manifest } of manifests) {
      const report = inspectTitleAssets(slug, manifest, cacheDir);
      if (report.mismatchCount > 0) {
        throw new Error(`Refusing to upload ${slug}: SHA-256 mismatch detected.`);
      }
      const titleCache = path.join(cacheDir, slug);
      for (const filePath of walkFiles(titleCache)) {
        const rel = path.relative(titleCache, filePath).replace(/\\/g, "/");
        const objectKey = `${slug}/${rel}`;
        if (dryRun) {
          console.log(`  [dry-run upload] ${objectKey}`);
          continue;
        }
        await uploadBufferToR2({
          endpoint,
          bucket,
          accessKeyId,
          secretAccessKey,
          key: objectKey,
          body: readFileSync(filePath),
        });
        uploaded += 1;
        console.log(`  [uploaded] ${objectKey}`);
      }
    }
    console.log(`[r2] Uploaded ${uploaded} file(s) to ${bucket}.`);
    return;
  }

  // Default CDN download mode
  for (const { slug, manifest } of manifests) {
    console.log(`[assets] ${slug}: ${manifest.assets.length} external asset(s)`);
    for (const item of manifest.assets) {
      const resolvedUrl = item.sourceUrl.replace("${FA_ASSET_CDN_BASE_URL}", cdnBase);
      const dest = path.join(cacheDir, slug, item.targetPath);
      if (dryRun || isDirTarget(item.targetPath)) {
        console.log(`  [dry-run] ${item.id} -> ${resolvedUrl} (sha256=${item.sha256})`);
        continue;
      }
      mkdirSync(path.dirname(dest), { recursive: true });
      const res = await fetch(resolvedUrl);
      if (!res.ok) {
        throw new Error(`Failed downloading ${resolvedUrl}: HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const actualHash = sha256Hex(buf);
      if (!PENDING_RE.test(item.sha256) && actualHash !== item.sha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch for ${item.id}: expected ${item.sha256}, got ${actualHash}`);
      }
      writeFileSync(dest, buf);
      console.log(`  [ok] ${item.id} (${buf.length} bytes, sha256=${actualHash.slice(0, 12)}...)`);
    }
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
