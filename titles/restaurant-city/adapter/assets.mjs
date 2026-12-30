import { readdir, stat } from "node:fs/promises";
import { join, extname, basename } from "node:path";

export const types = {
  ".swf": "application/x-shockwave-flash", ".bin": "application/octet-stream",
  ".xml": "application/xml", ".js": "text/javascript", ".wasm": "application/wasm",
};

function key(name) {
  return basename(name).toLowerCase().replace(/\[\d+\]/g, "");
}

// Mirror the emulator's basename lookup, including archive names like
// lang_en[1].bin. Only index regular files from the three read-only trees.
export async function indexAssets(root) {
  const files = new Map();
  for (const [dir, extensions] of Object.entries({
    swf: [".swf"], data: [".bin", ".xml"], ruffle: [".js", ".wasm"],
  })) {
    const folder = join(root, dir);
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !extensions.includes(extname(entry.name))) continue;
      const path = join(folder, entry.name);
      const name = dir === "ruffle" ? "/ruffle/" + entry.name : key(entry.name);
      files.set(name, path);
    }
  }
  return files;
}

export function lookup(files, path) {
  return files.get(path.startsWith("/ruffle/") ? path : key(path));
}

export async function checkAssets(root, cdn, mounted, local = false) {
  if (!local && !["http:", "https:"].includes(new URL(cdn).protocol)) throw new Error("Invalid CDN");
  const files = await indexAssets(root);
  if (mounted && (mounted.size !== files.size || [...mounted].some(([name, path]) => files.get(name) !== path))) {
    throw new Error("Asset mount changed. Restart to reindex.");
  }
  const names = [...files.keys()];
  const required = [
    "game.swf", "/ruffle/ruffle.js", "resconfig.xml",
    ...["avatar", "game", "indoor", "outdoor", "perk", "ingredient", "sound"].map(n => n + "_asset.swf"),
    ...["front", "restaurant", "ingredient", "recipe", "perk", "avatar", "appointment"].map(n => n + ".xml"),
    ...["ingredient", "model", "perk", "quiz", "recipe", "challenge", "lang_en", "lang_fr",
        "avatar", "front", "restaurant", "appointment"].map(n => n + ".bin"),
  ];
  if (required.some(n => !files.has(n)) || !names.some(n => n.endsWith(".wasm")) ||
      names.filter(n => n.endsWith(".swf")).length < 10 ||
      !(files.has("newsletter.bin") || files.has("newsletter.xml"))) throw new Error("Incomplete assets");
  for (const path of files.values()) {
    if (!(await stat(path)).size) throw new Error("Empty asset");
  }
}
