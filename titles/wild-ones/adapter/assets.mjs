import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

export const assetCache = "private, max-age=86400";
const compress = promisify(gzip);
const types = new Map(Object.entries({
  ".swf": "application/x-shockwave-flash", ".wasm": "application/wasm", ".js": "text/javascript",
  ".dat": "application/json", ".json": "application/json", ".png": "image/png",
  ".gif": "image/gif", ".jpg": "image/jpeg", ".mp3": "audio/mpeg"
}));

function acceptsGzip(header = "") {
  let wildcard = false;
  for (const item of header.toLowerCase().split(",")) {
    const [encoding, weight] = item.trim().split(/\s*;\s*/);
    const enabled = weight === undefined || Number(weight.replace(/^q\s*=\s*/, "")) > 0;
    if (encoding === "gzip") return enabled;
    if (encoding === "*") wildcard = enabled;
  }
  return wildcard;
}

// The local pack is read-only. Bound retained representations and share work
// across launches, especially the large Ruffle WASM gzip operation.
export function localAssets(root) {
  const cache = new Map();
  const pending = new Map();
  const budget = 32 * 1024 * 1024;
  let retained = 0;

  async function load(file, key, encode) {
    const bytes = await readFile(file);
    // CWS and ZWS movies already have a compressed body.
    const zipped = encode && (extname(file) !== ".swf" || bytes.toString("ascii", 0, 3) === "FWS")
      ? await compress(bytes, { level: 1 }) : null;
    const result = zipped && zipped.length < bytes.length
      ? { body: zipped, gzip: true } : { body: bytes, gzip: false };
    if (result.body.length <= budget) {
      while (retained + result.body.length > budget || cache.size >= 512) {
        const oldest = cache.keys().next().value;
        retained -= cache.get(oldest).body.length;
        cache.delete(oldest);
      }
      cache.set(key, result);
      retained += result.body.length;
    }
    return result;
  }

  return async (path, req, res) => {
    const ext = extname(path);
    const type = types.get(ext);
    if (!root || !type) return res.writeHead(404).end();
    const file = join(root, decodeURIComponent(path));
    try {
      const info = await stat(file, { bigint: true });
      if (!info.isFile()) return res.writeHead(404).end();
      const encode = info.size >= 1024n && /^(?:\.dat|\.json|\.js|\.wasm|\.swf)$/.test(ext)
        && acceptsGzip(req.headers["accept-encoding"]);
      const tag = '"' + info.size + "-" + info.mtimeNs + '"';
      const headers = { "cache-control": assetCache, "content-type": type,
        etag: "W/" + tag, vary: "Accept-Encoding" };
      const matches = req.headers["if-none-match"]?.split(",").some(entry =>
        entry.trim() === "*" || entry.trim().replace(/^W\//, "") === tag);
      if (matches) return res.writeHead(304, headers).end();

      const key = file + tag + encode;
      if (!cache.has(key) && !pending.has(key)) {
        pending.set(key, load(file, key, encode).finally(() => pending.delete(key)));
      }
      const result = cache.get(key) ?? await pending.get(key);
      if (result.gzip) headers["content-encoding"] = "gzip";
      res.writeHead(200, headers).end(result.body);
    } catch {
      res.writeHead(404).end();
    }
  };
}
