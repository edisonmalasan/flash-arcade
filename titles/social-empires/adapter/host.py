"""PPAPI/Ruffle host and fixed-origin, cookie-free access to provisioned assets."""

import hashlib
import json
import mimetypes
import time
from html import escape
from stat import S_ISREG
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

from patches import frame_seeks
from .cache import cache_headers, not_modified

CLIENT = "flash/SocialEmpires0926bsec.swf"
_PATCH_LOCK = Lock()
_PATCH_CACHE = {}

DYNAMIC = "/dynamic.flash1.dev.socialpoint.es/appsfb/socialempiresdev/srvempires/"
STATIC = "/default01.static.socialpointgames.com/static/socialempires/"
ALIASES = {
    "swf/05122012_projectiles.swf": "swf/20130417_projectiles.swf",
    "swf/05122012_magicParticles.swf": "swf/20131010_magicParticles.swf",
    "swf/05122012_dynamic.swf": "swf/120608_dynamic.swf",
}


def base_url(value, *, origin=False):
    parsed = urlsplit(value)
    local = origin and parsed.scheme == "http" and parsed.hostname in (
        "127.0.0.1", "localhost", "social-empires.play.localhost",
    )
    if ((parsed.scheme != "https" and not local) or not parsed.hostname or parsed.username is not None
            or parsed.query or parsed.fragment or (origin and parsed.path.strip("/"))):
        raise ValueError("Expected a configured HTTPS URL")
    return value.rstrip("/")


def play_html(origin, identity, friends):
    static = origin + STATIC
    src = static + "flash/SELoader.swf?" + urlencode({
        "swftoload": static + "flash/SocialEmpires0926bsec.swf",
    })
    variables = urlencode({
        "spdebug": "notnull",
        "staticUrl": static, "dynamicUrl": origin + DYNAMIC,
        "skiphash12341": "notnull",
        "USERID": identity.player_id, "fb_sig_user": identity.player_id,
        "user_key": identity.player_id, "language": "en",
        "accessToken": "", "sex": "m", "lastLoggedIn": 0,
        "friendsInfo": json.dumps(friends, separators=(",", ":")),
        "serverTime": int(time.time()), "dailyBonus": 0,
        "forceSyncError": 1, "forceAttackReload": 0, "forceQuestReload": 0,
    })
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Social Empires · Flash Arcade</title>
<style>
  html,body{{margin:0;width:100%;height:100%;background:#15191f;display:grid;place-items:center;overflow:hidden}}
  #stage{{width:min(100vw,calc(100vh * 760 / 600));height:min(100vh,calc(100vw * 600 / 760));display:grid;place-items:center}}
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
    try {{ window.parent.postMessage({{ type: "fa:ready", slug: "social-empires" }}, hub); }} catch (e) {{}}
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
  window.RufflePlayer = window.RufflePlayer || {{}};
  var stageWidth = Math.min(window.innerWidth, window.innerHeight * 760 / 600);
  window.RufflePlayer.config = {{
    publicPath: "/_fa/ruffle/",
    autoplay: "on",
    unmuteOverlay: "hidden",
    splashScreen: false,
    logLevel: "error",
    quality: stageWidth * (window.devicePixelRatio || 1) > 760 ? "medium" : "high",
    allowScriptAccess: true,
    maxExecutionDuration: 60,
    letterbox: "on",
    scale: "showAll"
  }};
  var s = document.createElement("script");
  s.src = "/_fa/ruffle/ruffle.js";
  document.head.appendChild(s);
}}
</script></head>
<body><div id="stage">
<embed name="se" type="application/x-shockwave-flash" width="760" height="600"
 allowFullScreen="true" allowScriptAccess="sameDomain"
 src="{escape(src)}" flashvars="{escape(variables)}">
</div></body></html>""".encode()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _client_response(key, read_bytes, fallback_etag, env, start_response):
    with _PATCH_LOCK:
        cached = _PATCH_CACHE.get(key) if key is not None else None
    if cached is None:
        raw = read_bytes()
        data = frame_seeks.optimize_movie(raw)
        etag = fallback_etag if data is raw else f'"{hashlib.sha256(data).hexdigest()}"'
        if key is not None:
            with _PATCH_LOCK:
                _PATCH_CACHE.clear()
                _PATCH_CACHE[key] = (data, etag)
    else:
        data, etag = cached
    headers = cache_headers(etag)
    if not_modified(env, headers):
        start_response("304 Not Modified", headers)
        return []
    start_response("200 OK", headers + [
        ("Content-Type", "application/x-shockwave-flash"),
        ("Content-Length", str(len(data))),
        ("X-Content-Type-Options", "nosniff"),
    ])
    return [data]


def asset(cdn, path, env, start_response):
    # The kiosk sees only the Title origin. No client headers or query parameters
    # are sent to storage, even when a relative movie path is requested.
    if any(part in ("", ".", "..") for part in path.split("/")) or "\\" in path:
        return None
    mapped = ALIASES.get(path, path)
    relative = quote(mapped, safe="/")
    for prefix in ("assets", "fallback"):
        try:
            stream = build_opener(NoRedirect).open(
                f"{cdn}/social-empires/{prefix}/{relative}", timeout=10)
        except HTTPError as exc:
            exc.close()
            if exc.code == 404:
                continue
            raise
        if mapped == CLIENT and frame_seeks.enabled():
            source_etag = stream.headers.get("ETag")
            key = ("cdn", cdn, prefix, mapped, source_etag) if source_etag else None

            def read_stream():
                with stream:
                    return stream.read()

            try:
                return _client_response(key, read_stream, source_etag, env, start_response)
            finally:
                stream.close()
        content_type = stream.headers.get_content_type()
        if relative.endswith(".swf"):
            content_type = "application/x-shockwave-flash"
        headers = cache_headers(stream.headers.get("ETag"))
        if not_modified(env, headers):
            stream.close()
            start_response("304 Not Modified", headers)
            return []
        start_response("200 OK", headers + [("Content-Type", content_type),
                                            ("X-Content-Type-Options", "nosniff")])
        return chunks(stream)
    return None


def chunks(stream):
    with stream:
        while block := stream.read(65536):
            yield block


def local_asset(root, path, env, start_response):
    if any(part in ("", ".", "..") for part in path.split("/")) or "\\" in path:
        return None
    relative = ALIASES.get(path, path)
    candidates = [root / "assets" / relative, root / "fallback" / relative, root / relative]
    for candidate in candidates:
        resolved = candidate.resolve()
        if not resolved.is_relative_to(root):
            continue
        try:
            stat = resolved.stat()
        except (FileNotFoundError, NotADirectoryError):
            continue
        if not S_ISREG(stat.st_mode):
            continue
        fallback_etag = f'W/"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
        if relative == CLIENT and frame_seeks.enabled():
            key = ("local", str(resolved), stat.st_mtime_ns, stat.st_size)
            return _client_response(key, resolved.read_bytes, fallback_etag, env, start_response)
        headers = cache_headers(fallback_etag)
        if not_modified(env, headers):
            start_response("304 Not Modified", headers)
            return []
        content_type = mimetypes.guess_type(resolved.name)[0] or "application/octet-stream"
        if resolved.suffix.lower() == ".swf":
            content_type = "application/x-shockwave-flash"
        data = resolved.read_bytes()
        start_response("200 OK", headers + [
            ("Content-Type", content_type),
            ("Content-Length", str(len(data))),
            ("X-Content-Type-Options", "nosniff"),
        ])
        return [data]
    return None
