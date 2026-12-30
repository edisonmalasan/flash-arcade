"""Same-origin startup pack and restricted, path-only access to extracted objects."""

import gzip
import mimetypes
import re
import sqlite3
import threading
import urllib.request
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


class _LocalWarcResolver:
    """On-demand Archive.org WARC byte-range resolver backed by local .warc.os.cdx.gz indexes."""

    PREFIX = "/farmville/assets/hashed/assets/"

    def __init__(self, root: Path, cdx_dir: Path, cache_root: Path | None = None):
        self.root = root
        self.cdx_dir = cdx_dir
        self.cache_root = cache_root.resolve() if cache_root else root
        self.db_path = (cdx_dir / "cdx-index.sqlite")
        if not self.db_path.is_file() and cache_root:
            self.db_path = self.cache_root / "cdx-index.sqlite"
        self._lock = threading.Lock()
        self._ready = False

    def _ensure_index(self):
        if self._ready:
            return
        with self._lock:
            if self._ready:
                return
            if not self.db_path.is_file() or self.db_path.stat().st_size == 0:
                self.db_path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.db_path.with_suffix(".sqlite.tmp")
                if tmp.exists():
                    tmp.unlink()
                conn = sqlite3.connect(tmp)
                conn.execute("PRAGMA synchronous=OFF")
                conn.execute("PRAGMA journal_mode=MEMORY")
                conn.execute(
                    "CREATE TABLE entries (rel TEXT PRIMARY KEY, warc TEXT NOT NULL, offset INTEGER NOT NULL, length INTEGER NOT NULL)"
                )
                rows = []
                for cdx_file in sorted(self.cdx_dir.glob("*.cdx.gz")):
                    with gzip.open(cdx_file, "rt", encoding="utf-8", errors="ignore") as fh:
                        for line in fh:
                            if line.startswith(" CDX"):
                                continue
                            parts = line.split()
                            if len(parts) < 11 or parts[4] != "200":
                                continue
                            orig = parts[2]
                            idx = orig.find(self.PREFIX)
                            if idx < 0:
                                continue
                            rel = orig[idx + len(self.PREFIX):].split("?", 1)[0]
                            try:
                                length = int(parts[8])
                                offset = int(parts[9])
                            except ValueError:
                                continue
                            rows.append((rel, parts[10], offset, length))
                            if len(rows) >= 20000:
                                conn.executemany("INSERT OR IGNORE INTO entries VALUES (?,?,?,?)", rows)
                                rows.clear()
                if rows:
                    conn.executemany("INSERT OR IGNORE INTO entries VALUES (?,?,?,?)", rows)
                conn.commit()
                conn.close()
                tmp.replace(self.db_path)
            self._ready = True

    def fetch(self, key: str):
        for base in (self.root, self.cache_root):
            candidate = (base / key).resolve()
            if candidate.is_relative_to(base) and candidate.is_file():
                return candidate.read_bytes()
        cached = (self.cache_root / key).resolve()
        if not cached.is_relative_to(self.cache_root):
            return None
        self._ensure_index()
        rel = key.removeprefix("assets/")
        conn = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT warc, offset, length FROM entries WHERE rel = ?", (rel,)).fetchone()
            if not row:
                row = conn.execute("SELECT warc, offset, length FROM entries WHERE lower(rel) = lower(?) LIMIT 1", (rel,)).fetchone()
        finally:
            conn.close()
        if not row:
            return None
        warc, offset, length = row
        url = f"https://archive.org/download/{warc}"
        req = urllib.request.Request(
            url,
            headers={
                "Range": f"bytes={offset}-{offset + length - 1}",
                "User-Agent": "FlashArcade-Preservation/1.0",
            },
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            gz_chunk = resp.read(MAX_ASSET + 65536)
        raw = gzip.decompress(gz_chunk)
        # Split WARC record header, then embedded HTTP response header
        warc_sep = raw.find(b"\r\n\r\n")
        if warc_sep < 0:
            return None
        http_part = raw[warc_sep + 4:]
        http_sep = http_part.find(b"\r\n\r\n")
        if http_sep < 0:
            return None
        http_head = http_part[:http_sep]
        body = http_part[http_sep + 4:]
        if b"content-encoding: gzip" in http_head.lower():
            try:
                body = gzip.decompress(body)
            except OSError:
                pass
        # Strip trailing WARC record CRLF CRLF if exact length wasn't trimmed
        if b"content-length:" in http_head.lower():
            m = re.search(rb"(?im)^content-length:\s*(\d+)", http_head)
            if m:
                body = body[:int(m.group(1))]
        if len(body) > MAX_ASSET:
            return None
        try:
            cached.parent.mkdir(parents=True, exist_ok=True)
            tmp = cached.with_suffix(cached.suffix + ".tmp")
            tmp.write_bytes(body)
            tmp.replace(cached)
        except OSError:
            pass
        return body


class Assets:
    def __init__(self, root, cdn, *, local_warc_cdx=None, warc_cache_dir=None):
        self.root = Path(root).resolve()
        self.cdn = None
        self.local_warc = None
        try:
            base = urlsplit(cdn.rstrip("/"))
            if (base.scheme == "https" and base.hostname and not base.username and not base.password
                    and not base.query and not base.fragment and base.port in (None, 443)
                    and re.fullmatch(r"[a-zA-Z0-9.-]+", base.hostname)):
                self.cdn = base
        except ValueError:
            pass
        if local_warc_cdx:
            cdx_path = Path(local_warc_cdx).resolve()
            if cdx_path.is_dir() and any(cdx_path.glob("*.cdx.gz")):
                cache_root = Path(warc_cache_dir).resolve() if warc_cache_dir else self.root
                self.local_warc = _LocalWarcResolver(self.root, cdx_path, cache_root=cache_root)

    def ready(self):
        try:
            return (bool(self.cdn) or self.local_warc is not None) and all(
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
        if self.local_warc is not None:
            try:
                data = self.local_warc.fetch(key)
                if data is not None:
                    return 200, mime, data
                return 404, "text/plain", b""
            except OSError:
                return 502, "text/plain", b""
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
