"""PPAPI/Ruffle host and fixed-origin, cookie-free access to provisioned assets."""

import json
import mimetypes
import time
from html import escape
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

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
  window.__faNotifyReady = function() {{
    if (sent) return;
    sent = true;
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
    if (!document.body || !window.MutationObserver) return;
    var obs = new MutationObserver(function() {{
      if (sent) {{ obs.disconnect(); return; }}
      scan();
    }});
    obs.observe(document.body, {{ childList: true, subtree: true }});
  }}
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, {{ once: true }});
}})();
if (!(navigator.mimeTypes && navigator.mimeTypes["application/x-shockwave-flash"] && navigator.mimeTypes["application/x-shockwave-flash"].enabledPlugin)) {{
  window.RufflePlayer = window.RufflePlayer || {{}};
  window.RufflePlayer.config = {{
    publicPath: "/_fa/ruffle/",
    autoplay: "on",
    unmuteOverlay: "hidden",
    splashScreen: false,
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
 allowFullScreen="true" allowScriptAccess="sameDomain" quality="high"
 src="{escape(src)}" flashvars="{escape(variables)}">
</div></body></html>""".encode()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def asset(cdn, path, start_response):
    # The kiosk sees only the Title origin. No client headers or query parameters
    # are sent to storage, even when a relative movie path is requested.
    if any(part in ("", ".", "..") for part in path.split("/")) or "\\" in path:
        return None
    relative = quote(ALIASES.get(path, path), safe="/")
    for prefix in ("assets", "fallback"):
        try:
            stream = build_opener(NoRedirect).open(
                f"{cdn}/social-empires/{prefix}/{relative}", timeout=10)
        except HTTPError as exc:
            exc.close()
            if exc.code == 404:
                continue
            raise
        content_type = stream.headers.get_content_type()
        if relative.endswith(".swf"):
            content_type = "application/x-shockwave-flash"
        start_response("200 OK", [("Content-Type", content_type),
                                  ("X-Content-Type-Options", "nosniff"),
                                  ("Cache-Control", "private, max-age=3600")])
        return chunks(stream)
    return None


def chunks(stream):
    with stream:
        while block := stream.read(65536):
            yield block


def local_asset(asset_dir, path, start_response):
    if any(part in ("", ".", "..") for part in path.split("/")) or "\\" in path:
        return None
    relative = ALIASES.get(path, path)
    root = Path(asset_dir).resolve()
    candidates = [root / "assets" / relative, root / "fallback" / relative, root / relative]
    for candidate in candidates:
        resolved = candidate.resolve()
        if not resolved.is_relative_to(root) or not resolved.is_file():
            continue
        content_type = mimetypes.guess_type(resolved.name)[0] or "application/octet-stream"
        if resolved.suffix.lower() == ".swf":
            content_type = "application/x-shockwave-flash"
        data = resolved.read_bytes()
        start_response("200 OK", [
            ("Content-Type", content_type),
            ("Content-Length", str(len(data))),
            ("X-Content-Type-Options", "nosniff"),
            ("Cache-Control", "private, max-age=3600"),
        ])
        return [data]
    return None
