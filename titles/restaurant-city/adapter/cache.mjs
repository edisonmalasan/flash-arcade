import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { types } from "./assets.mjs";

const compress = promisify(gzip);

export function acceptsGzip(header = "") {
  let wildcard = false;
  for (const entry of header.toLowerCase().split(",")) {
    const [encoding, q = "q=1"] = entry.trim().split(/\s*;\s*/);
    const accepts = Number(q.replace(/^q\s*=\s*/, "")) > 0;
    if (encoding === "gzip") return accepts;
    if (encoding === "*") wildcard = accepts;
  }
  return wildcard;
}

function representation(body, encoding) {
  const etag = '"' + createHash("sha256").update(body).digest("base64url") + '"';
  return { body, etag, encoding };
}

// Only the finite, read-only asset index supplies paths. Share work between
// concurrent loads and aliases. Restart after replacing a mounted pack.
export function assetResponder() {
  const cache = new Map();
  async function load(file) {
    const body = await readFile(file);
    const identity = representation(body);
    let gzip;
    return async accepts => {
      if (!accepts) return identity;
      // Processed SWFs and data packs can already be compressed.
      gzip ??= compress(body, { level: 4 }).then(compressed =>
        compressed.length < body.length ? representation(compressed, "gzip") : identity);
      return gzip;
    };
  }

  return async (file, headers, res) => {
    if (!cache.has(file)) cache.set(file, load(file).catch(error => {
      cache.delete(file);
      throw error;
    }));
    const variant = await cache.get(file);
    const { body, etag, encoding } = await variant(acceptsGzip(headers["accept-encoding"]));
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("ETag", etag);
    const tags = headers["if-none-match"]?.split(",") ?? [];
    if (tags.some(tag => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag)) {
      res.writeHead(304);
      return res.end();
    }
    if (encoding) res.setHeader("Content-Encoding", encoding);
    res.writeHead(200, { "Content-Type": types[extname(file)], "Content-Length": body.length });
    res.end(body);
  };
}
