// Only serve inspected, byte-for-byte originals from our own origin. Never send
// Player browsers to third-party hosts. Missing art leaves the Title text-only.
import { extname } from "node:path";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";

const catalog = JSON.parse(await readFile(new URL("./artwork.json", import.meta.url), "utf8"));
const directory = new URL("./assets-cache/", import.meta.url);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function cache(slug, kind, { url, sha256 }) {
  const file = new URL(sha256 + extname(new URL(url).pathname), directory);
  try {
    const local = await readFile(file).catch(() => null);
    if (local && digest(local) === sha256) return;
    if (local) await unlink(file);
    if (process.env.FA_OFFLINE === "1") return;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (digest(bytes) !== sha256) throw new Error("source changed, review artwork");
    await writeFile(file, bytes);
  } catch (err) {
    console.warn(slug, kind, err.message);
  }
}
await mkdir(directory, { recursive: true });
await Promise.all(
  Object.entries(catalog).flatMap(([slug, art]) =>
    Object.entries(art).map(([kind, asset]) => cache(slug, kind, asset)),
  ),
);
