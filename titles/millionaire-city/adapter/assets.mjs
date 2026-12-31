import { createReadStream, statSync } from "node:fs";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import manifest from "../assets.manifest.json" with { type: "json" };

const [client, cache] = manifest.assets;
const types = {
  ".swf": "application/x-shockwave-flash", ".xml": "application/xml", ".txt": "text/plain",
  ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg", ".css": "text/css",
};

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

  async function serve(path, res) {
    let file;
    if (path === "/" + client.targetPath) {
      file = clientPath;
    } else if (path.startsWith("/" + cache.targetPath)) {
      const relative = path.slice(cache.targetPath.length + 1);
      const rule = /^rules\/([a-zA-Z]+\.xml)$/.exec(relative);
      if (rule) {
        const xml = game.createAvailableItemRulesXml(config, rule[1], archived)
          ?? game.createAvailableCollectibleRulesXml(config, rule[1], archived);
        if (xml != null) {
          res.writeHead(200, { "Content-Type": "application/xml" }).end(xml);
          return;
        }
      }
      file = game.resolveCaseInsensitiveFile(data, relative, directories);
    }
    if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": types[extname(file).toLowerCase()] ?? "application/octet-stream" });
    await pipeline(createReadStream(file), res);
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
