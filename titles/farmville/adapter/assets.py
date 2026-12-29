"""Same-origin startup pack and restricted, path-only access to extracted objects."""

import mimetypes
import re
from http.client import HTTPSConnection, HTTPException
from pathlib import Path
from urllib.parse import quote, urlsplit

PRELOADER = "patched/FV_Preloader_mod.swf"
MOVIE = "embeds/Flash/v855097-855094/FarmGame.swf"
CONFIG = "xml/gz/v855098/"
REQUIRED = (
    PRELOADER, MOVIE, "assethash/v9/assethash.master.amf.gz", "xml/gz/v855038/items_opt.amf",
    CONFIG + "FarmConfig.swf", CONFIG + "en_US.swf", CONFIG + "gameSettings.xml.gz",
    CONFIG + "gameSettingsCMS.xml.gz", CONFIG + "questSettings_0.xml.gz", CONFIG + "avatar.xml.gz",
    "img/profile/acid.48.jpg",
)
ALIASES = {
    "embeds/Flash/v855097-855094/FV_Preloader.swf": PRELOADER,
    "assets/Environment/grass_themeBackground_7.swf": "assets/Environment/df0a488eac94bee5d6eca26fd6114603.swf",
    "assets/Environment/grass_themeBackground_8.25.swf": "assets/Environment/df0a488eac94bee5d6eca26fd6114603.swf",
    "assets/decorations/toolbar32x32.png": "assets/promo_bar/8c22dd1b08e3909a073485e7fa956758.png",
}
MAX_ASSET = 64 * 1024 * 1024


class Assets:
    def __init__(self, root, cdn):
        self.root = Path(root).resolve()
        self.cdn = None
        try:
            base = urlsplit(cdn.rstrip("/"))
            if (base.scheme == "https" and base.hostname and not base.username and not base.password
                    and not base.query and not base.fragment and base.port in (None, 443)
                    and re.fullmatch(r"[a-zA-Z0-9.-]+", base.hostname)):
                self.cdn = base
        except ValueError:
            pass

    def ready(self):
        try:
            return bool(self.cdn) and all(
                (self.root / name).is_file() and (self.root / name).stat().st_size > 0
                for name in REQUIRED
            )
        except OSError:
            return False

    def read(self, path):
        key = ALIASES.get(path[1:], path[1:])
        if any(part in ("", ".", "..") for part in key.split("/")) or any(c in key for c in "\\:%\0"):
            return 403, "text/plain", b""
        mime = mimetypes.guess_type(key)[0] or "application/octet-stream"
        if key.endswith(".swf"):
            mime = "application/x-shockwave-flash"
        elif key.endswith((".amf", ".amf.gz")):
            mime = "application/x-amf"
        if key.startswith("assets/"):
            return self._object(key, mime)
        if key not in (MOVIE, PRELOADER) and not key.startswith(("xml/", "assethash/", "img/")):
            return 404, "text/plain", b""
        file = (self.root / key).resolve()
        if not file.is_relative_to(self.root) or not file.is_file():
            return 404, "text/plain", b""
        return 200, mime, file.read_bytes()

    def _object(self, key, mime):
        if not self.cdn:
            return 503, "text/plain", b""
        # Fixed HTTPS authority. No request headers, URL parameters or redirects
        # can change the origin, even if a CDN object responds with Location.
        conn = HTTPSConnection(self.cdn.hostname, timeout=12)
        try:
            conn.request("GET", self.cdn.path + "/farmville/" + quote(key))
            response = conn.getresponse()
            if response.status != 200:
                return (404 if response.status == 404 else 502), "text/plain", b""
            data = response.read(MAX_ASSET + 1)
            if len(data) > MAX_ASSET:
                return 502, "text/plain", b""
            return 200, mime, data
        except (HTTPException, OSError):
            return 502, "text/plain", b""
        finally:
            conn.close()
