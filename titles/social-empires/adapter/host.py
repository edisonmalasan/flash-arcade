"""PPAPI host and fixed-origin, cookie-free access to provisioned assets."""

import json
import time
from html import escape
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
        "staticUrl": static, "dynamicUrl": origin + DYNAMIC,
        "USERID": identity.player_id, "fb_sig_user": identity.player_id,
        "user_key": identity.player_id, "language": "en",
        "friendsInfo": json.dumps(friends, separators=(",", ":")),
        "serverTime": int(time.time()), "dailyBonus": 0,
        "forceSyncError": 1, "forceAttackReload": 0, "forceQuestReload": 0,
    })
    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Social Empires</title>
<style>body{{margin:0;display:grid;place-items:center;height:100vh;background:#15191f}}</style>
<embed name="se" type="application/x-shockwave-flash" width="760" height="600"
 allowFullScreen="true" allowScriptAccess="sameDomain" quality="high"
 src="{escape(src)}" flashvars="{escape(variables)}">
</html>""".encode()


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
