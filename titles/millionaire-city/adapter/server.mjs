import { createServer } from "node:http";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { assets } from "./assets.mjs";
import { execute, parseGameRequest, RequestError } from "./game.mjs";
import { grant, GrantError } from "./grants.mjs";
import { Saves } from "./storage.mjs";

const { slug, upstream: { repo, pinnedCommit } } = manifest;
const gif = Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");

async function readBody(req, allowForm = false, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413);
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString();
  const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (allowForm && type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(text));
  if (type !== "application/json") throw new RequestError(415);
  const body = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new RequestError(400);
  return body;
}

function send(res, type, body, status = 200) {
  res.writeHead(status, { "Content-Type": type }).end(body);
}

function json(res, value, status) {
  send(res, "application/json", JSON.stringify(value), status);
}

function facebook(res, path, { playerId, playerName }, origin) {
  const match = /^\/_fb_shim\/(graph|api)\.facebook\.com(\/.*)$/.exec(path);
  if (!match) throw new RequestError(404);
  const [, host, route] = match;
  const picture = origin + "/_fb_shim/graph.facebook.com/me/picture";
  if (route === "/crossdomain.xml") {
    return send(res, "application/xml",
      `<cross-domain-policy><allow-access-from domain="${new URL(origin).hostname}" secure="true"/></cross-domain-policy>`);
  }
  if (host === "graph") {
    if (route === "/me/friends") return json(res, []);
    if (route === "/me" || route === "/" + playerId) {
      return json(res, { id: playerId, name: playerName, first_name: playerName, last_name: "", locale: "en_US" });
    }
    if (/^\/[^/]+\/picture$/.test(route)) return send(res, "image/gif", gif);
  } else {
    if (route === "/method/friends.getAppUsers") return json(res, []);
    if (route === "/method/pages.isFan") return json(res, true);
    if (route === "/method/users.getInfo") {
      return json(res, [{ uid: playerId, first_name: playerName, last_name: "", locale: "en_US", pic_square: picture }]);
    }
  }
  throw new RequestError(404);
}

function resolveFrameAncestors(hubOrigin, localHttp) {
  if (typeof hubOrigin !== "string" || !hubOrigin) return "'none'";
  let url;
  try {
    url = new URL(hubOrigin);
  } catch {
    return "'none'";
  }
  const allowedProtocol = url.protocol === "https:" || (localHttp && url.protocol === "http:");
  if (!allowedProtocol || url.username || url.password || url.search || url.hash
      || url.origin !== hubOrigin || url.hostname.includes("*")) {
    return "'none'";
  }
  return hubOrigin;
}

function launcher(res, game, files, origin, { playerId, playerName }, cityName, frameAncestors) {
  const cdn = files.cdnOrigin;
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'", "object-src 'self'",
    "style-src 'self' 'unsafe-inline' " + cdn, "img-src 'self' data: " + cdn,
    "connect-src 'self' https://graph.facebook.com https://api.facebook.com",
    "base-uri 'none'", "frame-ancestors " + frameAncestors, "form-action 'self'",
  ].join("; "));
  let html = game.renderLauncherHtml({
    appUrl: origin, serverBaseUrl: origin, assetsBaseUrl: files.assetsBaseUrl,
    userId: playerId, oauthToken: playerId, gameToken: playerId,
    facebookAppId: "315455798286", lang: "en_US", debugMode: false, climateMode: false, oldItemDesigns: false,
    localUserName: playerName, localCityName: cityName, localProfilePictureUrl: "/_fb_shim/graph.facebook.com/me/picture",
  });
  const ruffleSnippet = `<style>#flash,ruffle-object,ruffle-embed{width:760px!important;height:600px!important;display:block!important}</style>
<script>
(function(){
  if (window.parent === window) return;
  var m = location.hostname.match(/^[^.]+\\.play\\.(.+)$/);
  if (!m) return;
  var hub = location.protocol + "//" + m[1] + (location.port ? ":" + location.port : "");
  var sent = false;
  var observer, timeout;
  function stopWatching() {
    if (observer) observer.disconnect();
    clearTimeout(timeout);
  }
  window.__faNotifyReady = function() {
    if (sent) return;
    sent = true;
    stopWatching();
    try { window.parent.postMessage({ type: "fa:ready", slug: "millionaire-city" }, hub); } catch (e) {}
  };
  var bound = new WeakSet();
  function watch(el) {
    if (!el || bound.has(el)) return;
    bound.add(el);
    if (el.readyState >= 1) { window.__faNotifyReady(); return; }
    el.addEventListener("loadedmetadata", window.__faNotifyReady, { once: true });
    el.addEventListener("loadeddata", window.__faNotifyReady, { once: true });
  }
  function scan() {
    var nodes = document.querySelectorAll("ruffle-embed, ruffle-object, ruffle-player");
    for (var i = 0; i < nodes.length; i++) watch(nodes[i]);
  }
  function start() {
    scan();
    var frame = document.getElementById("game_frame");
    if (sent || !frame || !window.MutationObserver) return;
    observer = new MutationObserver(scan);
    observer.observe(frame, { childList: true });
    timeout = setTimeout(stopWatching, 60000);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
if (!(navigator.mimeTypes && navigator.mimeTypes["application/x-shockwave-flash"] && navigator.mimeTypes["application/x-shockwave-flash"].enabledPlugin)) {
  window.RufflePlayer = window.RufflePlayer || {};
  window.RufflePlayer.config = {
    publicPath: "/_fa/ruffle/",
    autoplay: "on",
    unmuteOverlay: "hidden",
    splashScreen: false,
    allowScriptAccess: true,
    quality: window.devicePixelRatio > 1 ? "medium" : "high",
    logLevel: "error",
    maxExecutionDuration: 60,
    urlRewriteRules: [
      ["^https?://graph\\\\.facebook\\\\.com/(.*)$", window.location.origin + "/_fb_shim/graph.facebook.com/$1"],
      ["^https?://api\\\\.facebook\\\\.com/(.*)$", window.location.origin + "/_fb_shim/api.facebook.com/$1"]
    ]
  };
  var ruffleScript = document.createElement("script");
  ruffleScript.src = "/_fa/ruffle/ruffle.js";
  document.head.appendChild(ruffleScript);
}
</script>`;
  html = html.includes("</head>") ? html.replace("</head>", `${ruffleSnippet}</head>`) : `${ruffleSnippet}${html}`;
  send(res, "text/html; charset=utf-8", html);
}

const userData = "/mcity/0.501/Datas/userData/";
export function createAdapter({ game, secret, domain, dbPath, assetRoot, cdn, local = false, publicUrl = null, hubOrigin = null }) {
  if (!secret?.trim() || !domain || !/^[a-z0-9.-]+(?::\d+)?$/i.test(domain)) {
    throw new Error("Set FA_GATEWAY_HMAC_SECRET and FA_DOMAIN");
  }
  const origin = local && publicUrl ? new URL(publicUrl).origin : new URL(`https://${slug}.play.${domain}`).origin;
  const frameAncestors = resolveFrameAncestors(hubOrigin, local);
  const saves = new Saves(dbPath);
  const files = assets(game, assetRoot, cdn, { local, localOrigin: local ? origin : null });
  // Core revokes the session before dispatch. Reject writes that already passed
  // forward_auth but are still streaming an old client snapshot when we commit.
  const pending = new Set();
  async function playerBody(req, playerId, allowForm) {
    const write = { playerId, revoked: false };
    pending.add(write);
    try {
      const body = await readBody(req, allowForm);
      if (write.revoked) throw new RequestError(401);
      return body;
    } finally {
      pending.delete(write);
    }
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const path = req.url.split("?", 1)[0];
    const get = req.method === "GET";
    const post = req.method === "POST";
    if (get && path === "/health") {
      const checks = { storage: saves.writable() ? "ok" : "error", assets: files.ready() ? "ok" : "error" };
      const ok = Object.values(checks).every(value => value === "ok");
      return json(res, {
        status: ok ? "ok" : "degraded", titleSlug: slug, emulator: { repo, pinnedCommit },
        checks, timestamp: new Date().toISOString(),
      }, ok ? 200 : 503);
    }
    if (path === manifest.adminGrants.endpoint) {
      if (!post) throw new RequestError(404);
      if (!req.headers["x-fa-admin-grant-id"] || !req.headers["x-fa-signature"]) {
        return json(res, { ok: false, code: "MISSING_HEADERS", message: "Signed Admin Grant required." }, 401);
      }
      try {
        const body = await readBody(req, false, 8192);
        const result = grant(req.headers, body, secret, saves, game, files.rules);
        if (!result.idempotentReplay) {
          for (const write of pending) {
            if (write.playerId === result.targetPlayerId) write.revoked = true;
          }
        }
        return json(res, result);
      } catch (error) {
        if (error instanceof GrantError) {
          return json(res, { ok: false, code: error.code, message: error.message }, error.status);
        }
        if (error instanceof SyntaxError || error instanceof RequestError) {
          return json(res, { ok: false, code: "INVALID_REQUEST", message: "Expected a JSON grant." }, error.status ?? 400);
        }
        console.error("[millionaire-city] grant failed", error.code ?? error.name);
        return json(res, { ok: false, code: "STORAGE_ERROR", message: "Unable to commit the grant." }, 503);
      }
    }
    const auth = verifyGatewayHeaders(req.headers, { expectedTitleSlug: slug, secret });
    if (!auth.ok) throw new RequestError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401);
    const player = auth.identity;
    const withSave = (fn, options) => saves.withPlayer(player, game, fn, options);

    if ((get || post) && path.startsWith("/_fb_shim/")) return facebook(res, path, player, origin);
    if (get && path === "/launcher") {
      if (!files.ready()) throw new RequestError(503);
      return launcher(res, game, files, origin, player, withSave((_, profile) => profile.cityname), frameAncestors);
    }
    if (post && path === "/Game") {
      const request = parseGameRequest(await playerBody(req, player.playerId, true), player.playerId, game);
      const heartbeat = request.cmd === "cmdList" && request.list.every(({ _cmd }) => _cmd === "ping" || _cmd === "empty");
      const xml = withSave(repo => execute(game, repo, player.playerId, request, files.rules), { heartbeat });
      return send(res, "application/xml", xml);
    }
    if (post && path === "/_fa/reset") {
      if (req.headers.origin && req.headers.origin !== origin) throw new RequestError(403);
      const body = await playerBody(req, player.playerId, false);
      if (body.confirm !== "RESET" || Object.keys(body).length !== 1) throw new RequestError(400);
      saves.reset(player.playerId);
      return res.writeHead(204).end();
    }
    if ((get || post) && path === "/event/track") return send(res, "text/plain", "ok");
    if (get) {
      if (path === userData + "fan.xml") return send(res, "application/xml", '<fan value="2" bookmark="0" />');
      if (path === userData + "giftsList.xml") return send(res, "application/xml", "<giftsList />");
      if (path === userData + "checkMail.html" || /^\/registration\/isconfirmed\/?$/.test(path)) {
        return send(res, "text/plain", withSave((_, profile) => profile.checkmail === "0" ? "0" : "1"));
      }
      if (path === userData + "checkSendMail.xml" || /^\/registration\/register\/?$/.test(path)) {
        withSave((_, profile) => { if (profile.checkmail !== "2") profile.checkmail = "1"; });
        return send(res, "application/xml", "<response><status>0</status></response>");
      }
      return files.serve(path, req, res);
    }
    throw new RequestError(404);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      const status = error instanceof RequestError ? error.status : error instanceof SyntaxError ? 400 : 500;
      if (status === 500) console.error("[millionaire-city]", error.code ?? error.name);
      res.writeHead(status).end();
    });
  });
  server.on("close", () => saves.close());
  return server;
}
