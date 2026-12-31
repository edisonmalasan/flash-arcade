import hashlib
from html import escape
from urllib.parse import urlencode, urlsplit

from flash_arcade_adapter import GatewayAuthError, build_health_payload, verify_gateway_headers

from .game import playfish_uid, session_token
from .grants import CONFIG, admin_grant
from .storage import validate_player

SLUG = "pet-society"
MAX_BODY = 2 * 1024 * 1024


def asset_base(url: str) -> str:
    parsed = urlsplit(url)
    local = parsed.hostname in ("127.0.0.1", "localhost", "::1", "pet-society.play.localhost")
    if (not (parsed.scheme == "https" or parsed.scheme == "http" and local)
            or not parsed.hostname or parsed.username is not None
            or parsed.query or parsed.fragment):
        raise ValueError("Expected an HTTPS base URL")
    return url.rstrip("/")


class Adapter:
    def __init__(self, game, secret, public_url, cdn_base, loader, *, local_asset=None):
        if not secret.strip():
            raise ValueError("Missing gateway secret")
        self.game = game
        self.secret = secret
        self.origin = asset_base(public_url)
        self.cdn = asset_base(cdn_base) + "/pet-society"
        self.loader = loader
        self.local_asset = local_asset

    def index(self, identity):
        variables = urlencode({
            "pf_network": "facebook",
            "facebook_user_id": playfish_uid(identity.player_id),
            "pf_pets_debug": "false",
            "pf_deploy_version": "2259.13",
            "pf_manifest_url": self.cdn + "/res/iEZxrLoUmL",
            "pf_url": self.origin + "/api",
            "pf_session_id": session_token(identity),
        }, safe=":/")
        return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pet Society · Flash Arcade</title>
<style>
  html,body{{margin:0;width:100%;height:100%;background:#0a0d12;display:grid;place-items:center;overflow:hidden}}
  #stage{{width:min(100vw,calc(100vh * 860 / 700));height:min(100vh,calc(100vw * 700 / 860));display:grid;place-items:center}}
  #stage embed,#stage ruffle-embed,#stage ruffle-player{{width:100%!important;height:100%!important;display:block}}
</style>
<script>
(function(){{
  if (window.parent === window) return;
  var m = location.hostname.match(/^[^.]+\\.play\\.(.+)$/);
  if (!m) return;
  var hub = location.protocol + "//" + m[1] + (location.port ? ":" + location.port : "");
  var sent = false;
  var observer, timeout;
  function stopWatching() {{
    if (observer) observer.disconnect();
    clearTimeout(timeout);
  }}
  window.__faNotifyReady = function() {{
    if (sent) return;
    sent = true;
    stopWatching();
    try {{ window.parent.postMessage({{ type: "fa:ready", slug: "pet-society" }}, hub); }} catch (e) {{}}
  }};
  var bound = new WeakSet();
  function watch(el) {{
    if (!el || bound.has(el)) return;
    bound.add(el);
    if (el.readyState >= 1) {{ window.__faNotifyReady(); return; }}
    el.addEventListener("loadedmetadata", window.__faNotifyReady, {{ once: true }});
    el.addEventListener("loadeddata", window.__faNotifyReady, {{ once: true }});
  }}
  function scan() {{
    var nodes = document.querySelectorAll("ruffle-embed, ruffle-object, ruffle-player");
    for (var i = 0; i < nodes.length; i++) watch(nodes[i]);
  }}
  function start() {{
    scan();
    if (sent || !document.body || !window.MutationObserver) return;
    observer = new MutationObserver(scan);
    observer.observe(document.body, {{ childList: true, subtree: true }});
    timeout = setTimeout(stopWatching, 30000);
  }}
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, {{ once: true }});
}})();
if (!(navigator.mimeTypes && navigator.mimeTypes["application/x-shockwave-flash"] && navigator.mimeTypes["application/x-shockwave-flash"].enabledPlugin)) {{
  // Use 2x instead of 4x MSAA when the backing canvas already exceeds
  // the movie's native 860 x 700 resolution.
  var stageWidth = Math.min(innerWidth, innerHeight * 860 / 700);
  window.RufflePlayer = window.RufflePlayer || {{}};
  window.RufflePlayer.config = {{
    publicPath: "/_fa/ruffle/",
    autoplay: "on",
    unmuteOverlay: "hidden",
    splashScreen: false,
    logLevel: "error",
    quality: stageWidth * (window.devicePixelRatio || 1) > 860 ? "medium" : "high",
    allowScriptAccess: true,
    letterbox: "on",
    scale: "showAll"
  }};
  var s = document.createElement("script");
  s.src = "/_fa/ruffle/ruffle.js";
  document.head.appendChild(s);
}}
</script></head>
<body><div id="stage">
<embed id="myFlashMovie" src="/loader.swf" type="application/x-shockwave-flash"
 width="860" height="700" allowFullScreen="true" allowScriptAccess="sameDomain" flashvars="{escape(variables)}">
</div></body></html>"""

    def dispatch(self, method, path, headers, read_body):
        if (method, path) == ("GET", "/health"):
            code, data = build_health_payload(
                title_slug=SLUG, repo="https://github.com/DexterX12/mascotsociety",
                pinned_commit="1c6de79",
                checks={"storage": "ok" if self.game.store.check_writable() else "error",
                        "assets": "ok" if self.loader else "error"},
            )
            return data, code

        if (method, path) == ("POST", CONFIG["endpoint"]):
            return admin_grant(self.game, self.secret, headers, read_body())

        try:
            identity = verify_gateway_headers(headers, expected_title_slug=SLUG, secret=self.secret)
            validate_player(identity.player_id)
        except GatewayAuthError as exc:
            return {"error": exc.code}, exc.status_code
        except (ValueError, TypeError):
            return {"error": "Invalid gateway headers"}, 401

        if method == "GET" and path in ("/", "/index.html"):
            return self.index(identity), 200
        if method == "GET" and path == "/loader.swf":
            if not self.loader:
                return {"error": "External loader not provisioned"}, 503
            return self.loader, 200, {"Content-Type": "application/x-shockwave-flash"}
        if method == "GET" and self.local_asset and path.startswith("/pet-society/"):
            return self.local_asset(path.removeprefix("/pet-society/"))
        if method == "POST" and path == "/_fa/reset":
            if headers.get("X-Confirm-Reset") != SLUG:
                return {}, 403
            self.game.reset(identity.player_id)
            return {}, 200
        if method == "POST" and path == "/api":
            content_type = headers.get("Content-Type", "").partition(";")[0].strip().lower()
            if content_type not in ("", "application/octet-stream", "application/x-amf"):
                return {}, 415
            body = read_body()
            if len(body) > MAX_BODY:
                return {}, 413
            try:
                reply = self.game.rpc(identity, body)
            except (EOFError, ValueError, IndexError, KeyError, OverflowError):
                return {}, 400
            return reply, 200, {"Content-Type": "application/octet-stream"}
        return {}, 404


def make_app(adapter):
    from flask import Flask, request

    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = MAX_BODY
    loader_tag = hashlib.sha256(adapter.loader).hexdigest() if adapter.loader else None

    @app.before_request
    def route():
        return adapter.dispatch(request.method, request.path, request.headers, request.get_data)

    @app.after_request
    def cache_policy(response):
        # Only successful, authenticated, player-independent assets may be reused.
        asset = request.method == "GET" and (
            request.path == "/loader.swf" or request.path.startswith("/pet-society/")
        )
        if asset and request.path == "/loader.swf" and response.status_code == 200:
            response.set_etag(loader_tag)
            response.make_conditional(request)
        if asset and response.status_code in (200, 206, 304):
            response.headers["Cache-Control"] = "private, max-age=86400"
        else:
            response.headers["Cache-Control"] = "private, no-store"
        return response

    return app
