#!/usr/bin/env node
/**
 * Zero-dependency packager for optional HARMAN Adobe AIR 51.1 Android companion APKs.
 *
 * ADR 0003: Never commit external SWF bundles, keystores, or generated APKs into Git.
 * Supply your own external SWF bundle directory and signing certificate outside the repo.
 *
 * Usage:
 *   node apps/android/air-packager/package-air-android.mjs --title ninja-saga --dry-run
 *   node apps/android/air-packager/package-air-android.mjs \
 *     --title ninja-saga \
 *     --swf-dir /path/to/external-swf-bundle \
 *     --air-sdk /path/to/AIR_SDK \
 *     --keystore /path/to/release.p12 \
 *     --storepass <password> \
 *     --out /path/to/output/ninja-saga-companion.apk
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SUPPORTED_TITLES = {
  "ninja-saga": {
    packageName: "org.flasharcade.air.ninjasaga",
    descriptor: path.join(__dirname, "ninja-saga-app.xml"),
    defaultApkName: "flash-arcade-ninja-saga.apk",
    entrySwf: "Main.swf",
  },
  "backyard-monsters": {
    packageName: "org.flasharcade.air.bym",
    descriptor: path.join(__dirname, "backyard-monsters-app.xml"),
    defaultApkName: "flash-arcade-backyard-monsters.apk",
    entrySwf: "Main.swf",
  },
};

function parseArgs(argv) {
  const opts = {
    title: "",
    swfDir: "",
    airSdk: process.env.AIR_SDK_HOME || "",
    keystore: process.env.AIR_KEYSTORE_PATH || "",
    storeType: process.env.AIR_STORE_TYPE || "pkcs12",
    storePass: process.env.AIR_KEYSTORE_PASSWORD || "",
    out: "",
    arch: "armv8",
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--title" && argv[i + 1]) {
      opts.title = argv[++i];
    } else if (arg === "--swf-dir" && argv[i + 1]) {
      opts.swfDir = argv[++i];
    } else if (arg === "--air-sdk" && argv[i + 1]) {
      opts.airSdk = argv[++i];
    } else if (arg === "--keystore" && argv[i + 1]) {
      opts.keystore = argv[++i];
    } else if (arg === "--storetype" && argv[i + 1]) {
      opts.storeType = argv[++i];
    } else if (arg === "--storepass" && argv[i + 1]) {
      opts.storePass = argv[++i];
    } else if (arg === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (arg === "--arch" && argv[i + 1]) {
      opts.arch = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function quoteArg(value) {
  if (/^[a-zA-Z0-9_./:=\\-]+$/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node package-air-android.mjs --title <ninja-saga|backyard-monsters> [--swf-dir <dir>] [--air-sdk <dir>] [--keystore <file>] [--storepass <pw>] [--out <apk>] [--arch armv8] [--dry-run]");
    return;
  }

  const target = SUPPORTED_TITLES[opts.title];
  if (!target) {
    const valid = Object.keys(SUPPORTED_TITLES).join(", ");
    throw new Error(`Unsupported --title '${opts.title}'. Expected one of: ${valid}`);
  }

  if (!existsSync(target.descriptor)) {
    throw new Error(`Missing AIR descriptor template: ${target.descriptor}`);
  }

  const adtExeName = process.platform === "win32" ? "adt.bat" : "adt";
  const sdkRoot = opts.airSdk || "<AIR_SDK_HOME>";
  const adtBinary = opts.airSdk
    ? path.join(opts.airSdk, "bin", adtExeName)
    : path.join(sdkRoot, "bin", adtExeName);
  const swfDir = opts.swfDir ? path.resolve(opts.swfDir) : `<SWF_BUNDLE_DIR_${opts.title}>`;
  const keystorePath = opts.keystore ? path.resolve(opts.keystore) : "<RELEASE_KEYSTORE_P12>";
  const storePass = opts.storePass || "<AIR_KEYSTORE_PASSWORD>";
  const outApk = opts.out
    ? path.resolve(opts.out)
    : path.resolve(process.cwd(), "dist-air", target.defaultApkName);

  const adtArgs = [
    "-package",
    "-target",
    "apk-captive-runtime",
    "-arch",
    opts.arch,
    "-storetype",
    opts.storeType,
    "-keystore",
    keystorePath,
    "-storepass",
    storePass,
    outApk,
    target.descriptor,
    "-C",
    swfDir,
    ".",
  ];

  const printableCommand = [adtBinary, ...adtArgs].map((a) =>
    a === storePass && !opts.dryRun ? "***" : quoteArg(a),
  ).join(" ");

  if (opts.dryRun) {
    console.log(`[DRY RUN] Title: ${opts.title}`);
    console.log(`[DRY RUN] Package ID: ${target.packageName}`);
    console.log(`[DRY RUN] Descriptor: ${target.descriptor}`);
    console.log(`[DRY RUN] Output APK: ${outApk}`);
    console.log(`[DRY RUN] Checksum file: ${outApk}.sha256`);
    console.log(`[DRY RUN] Command: ${printableCommand}`);
    return;
  }

  if (!opts.swfDir || !existsSync(swfDir) || !statSync(swfDir).isDirectory()) {
    throw new Error(`--swf-dir must point to an existing external SWF bundle directory: ${swfDir}`);
  }
  const entrySwfPath = path.join(swfDir, target.entrySwf);
  if (!existsSync(entrySwfPath)) {
    throw new Error(`External SWF bundle is missing required entry file '${target.entrySwf}' in ${swfDir}`);
  }
  if (!opts.airSdk || !existsSync(adtBinary)) {
    throw new Error(`HARMAN AIR SDK 'adt' executable not found at ${adtBinary}. Set --air-sdk or AIR_SDK_HOME.`);
  }
  if (!opts.keystore || !existsSync(keystorePath)) {
    throw new Error(`Signing keystore not found at ${keystorePath}. Set --keystore or AIR_KEYSTORE_PATH.`);
  }
  if (!opts.storePass) {
    throw new Error("Signing keystore password is required via --storepass or AIR_KEYSTORE_PASSWORD.");
  }

  mkdirSync(path.dirname(outApk), { recursive: true });
  console.log(`Packaging ${opts.title} (${target.packageName}) via HARMAN AIR adt...`);
  console.log(`> ${printableCommand}`);

  const result = spawnSync(adtBinary, adtArgs, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`adt failed with exit code ${result.status}`);
  }
  if (!existsSync(outApk)) {
    throw new Error(`adt completed but expected APK was not written: ${outApk}`);
  }

  const digest = sha256File(outApk);
  const checksumPath = `${outApk}.sha256`;
  writeFileSync(checksumPath, `${digest}  ${path.basename(outApk)}\n`, "utf8");
  console.log(`[OK] Wrote ${outApk}`);
  console.log(`[OK] Wrote ${checksumPath} (sha256: ${digest})`);
}

try {
  main();
} catch (err) {
  console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
