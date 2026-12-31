import { hash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip, gzip } from "node:zlib";
import manifest from "../assets.manifest.json" with { type: "json" };

const [client, cache] = manifest.assets;
const types = {
  ".swf": "application/x-shockwave-flash", ".xml": "application/xml", ".txt": "text/plain",
  ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg", ".css": "text/css", ".json": "application/json",
};
const compress = promisify(gzip);
const compressible = new Set([".xml", ".json", ".txt", ".css", ".swf"]);

function acceptsGzip(header = "") {
  let wildcard = false;
  for (const token of header.toLowerCase().split(",")) {
    const [encoding, weight] = token.trim().split(/\s*;\s*/);
    const allowed = weight === undefined || Number(weight.replace(/^q\s*=\s*/, "")) > 0;
    if (encoding === "gzip") return allowed;
    if (encoding === "*") wildcard = allowed;
  }
  return wildcard;
}

function fresh(req, res, etag) {
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("ETag", etag);
  const target = etag.replace(/^W\//, "");
  return req.headers["if-none-match"]?.split(",").some(value => {
    const tag = value.trim();
    return tag === "*" || tag.replace(/^W\//, "") === target;
  });
}

export function assets(game, root, baseUrl, { local = false, localOrigin = null } = {}) {
  const clientPath = join(root, client.targetPath);
  const data = join(root, cache.targetPath);
  const config = { assetRoot: join(data, "..") };
  const archived = game.createArchivedItemSwfSet(config);
  const directories = new Map();
  const rules = {
    rewards: game.loadGoldPackageRewards(join(data, "rules/fbcredits.xml")),
    cashToCoins: game.loadCashToCoins(join(data, "rules/settings.xml")),
    levelXp: game.loadLevelXpThresholds(join(data, "rules/XPTable.xml")),
  };
  const cdn = URL.parse(baseUrl);
  const isLocalHttp =
    local &&
    cdn?.protocol === "http:" &&
    ["127.0.0.1", "localhost", "assets.localhost", "millionaire-city.play.localhost"].includes(cdn.hostname);
  const valid =
    ((cdn?.protocol === "https:" || isLocalHttp) && !cdn.username && !cdn.password && !cdn.search && !cdn.hash) ||
    (local && Boolean(localOrigin));

  function ready() {
    if (!valid) return false;
    try {
      return [clientPath, join(data, "rules/settings.xml"), join(data, "rules/itemDefinitions.xml"),
        join(data, "rules/TutorialHQPositions.xml"), join(data, "splash.swf")].every(file => {
        const stat = statSync(file);
        return stat.isFile() && stat.size > 0;
      });
    } catch {
      return false;
    }
  }

  // Assets are mounted read-only for the process lifetime. Share filtering,
  // disk reads and compression across Players, never across save requests.
  const bodies = new Map();
  const loading = new Map();
  let bytes = 0;
  async function prepare(path) {
    let file;
    let body;
    if (path === "/" + client.targetPath) {
      file = clientPath;
    } else if (path.startsWith("/" + cache.targetPath)) {
      const name = path.slice(cache.targetPath.length + 1);
      const rule = /^rules\/([a-zA-Z]+\.xml)$/.exec(name);
      if (rule) {
        const xml = game.createAvailableItemRulesXml(config, rule[1], archived)
          ?? game.createAvailableCollectibleRulesXml(config, rule[1], archived);
        if (xml != null) body = Buffer.from(xml);
      }
      if (!body) file = game.resolveCaseInsensitiveFile(data, name, directories);
    }
    if (!file && !body) return null;
    const ext = extname(file ?? path).toLowerCase();
    const type = types[ext] ?? "application/octet-stream";
    const encode = compressible.has(ext);
    if (!body) {
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) return null;
      if (!types[ext] || relative(data, file).split(sep)[0].toLowerCase() === "userdata") {
        return { file, type };
      }
      if (!encode || info.size > 4 * 1024 * 1024) {
        const tag = `W/"${info.size}-${info.mtimeMs}"`;
        return {
          file, type, encode,
          etag: tag,
          gzipEtag: encode ? `W/"${info.size}-${info.mtimeMs}-gzip"` : null,
        };
      }
      body = await readFile(file);
    }
    const packed = encode ? await compress(body, { level: 1 }) : null;
    const zipped = packed && packed.length < body.length ? packed : null;
    const size = body.length + (zipped?.length ?? 0);
    const entry = {
      type, encode, body, zipped, size,
      etag: `"${hash("sha256", body)}"`,
      gzipEtag: zipped ? `"${hash("sha256", zipped)}"` : null,
    };
    bodies.set(path, entry);
    bytes += size;
    while (bodies.size > 512 || bytes > 24 * 1024 * 1024) {
      const oldest = bodies.keys().next().value;
      bytes -= bodies.get(oldest).size;
      bodies.delete(oldest);
    }
    return entry;
  }

  async function serve(path, req, res) {
    if (!bodies.has(path) && !loading.has(path)) {
      loading.set(path, prepare(path).finally(() => loading.delete(path)));
    }
    const asset = bodies.get(path) ?? await loading.get(path);
    if (!asset) return res.writeHead(404).end();
    res.setHeader("Content-Type", asset.type);
    if (asset.encode) res.setHeader("Vary", "Accept-Encoding");
    const useGzip = Boolean(asset.encode && acceptsGzip(req.headers["accept-encoding"]) && (asset.zipped || asset.file));
    const etag = useGzip ? asset.gzipEtag : asset.etag;
    if (etag && fresh(req, res, etag)) return res.writeHead(304).end();
    if (useGzip) {
      res.setHeader("Content-Encoding", "gzip");
      if (asset.zipped) return res.end(asset.zipped);
      return pipeline(createReadStream(asset.file), createGzip({ level: 1 }), res);
    }
    if (asset.body) return res.end(asset.body);
    return pipeline(createReadStream(asset.file), res);
  }
  const effectiveOrigin = cdn?.origin ?? localOrigin;
  const assetsBaseUrl = cdn
    ? cache.sourceUrl.replace("${FA_ASSET_CDN_BASE_URL}", cdn.href.replace(/\/$/, ""))
    : local && localOrigin
      ? `${localOrigin.replace(/\/$/, "")}/${cache.targetPath}`
      : null;
  return {
    ready, serve, rules,
    cdnOrigin: effectiveOrigin,
    assetsBaseUrl: valid ? assetsBaseUrl : null,
  };
}
