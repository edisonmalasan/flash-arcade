"""Same-origin startup pack and restricted, path-only access to extracted objects."""

import gzip
import mimetypes
import re
import sqlite3
import threading
import zlib
from contextlib import closing
from http.client import HTTPSConnection, HTTPException
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urljoin, urlsplit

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


class Connections(threading.local):
    def __init__(self):
        self.idle = {}

    def get(self, host, path, *, headers=None, timeout=12, limit):
        # One request per worker at a time. Retry a stale keep-alive once.
        conn = self.idle.pop(host, None)
        for attempt in range(2):
            reused = conn is not None
            if not reused:
                conn = HTTPSConnection(host, timeout=timeout)
            try:
                if headers:
                    conn.request("GET", path, headers=headers)
                else:
                    conn.request("GET", path)
                response = conn.getresponse()
                status = response.status
                if status not in (200, 206):
                    return status, response.getheader("Location"), b""
                data = response.read(limit + 1)
                if len(data) > limit or (isinstance(response.length, int) and response.length):
                    raise OSError("Invalid upstream asset length")
                if not response.will_close:
                    if len(self.idle) >= 2:
                        self.idle.pop(next(iter(self.idle))).close()
                    self.idle[host] = conn
                    conn = None
                return status, None, data
            except (OSError, HTTPException):
                if not reused or attempt:
                    raise
            finally:
                if conn is not None:
                    conn.close()
                    conn = None


def archive_range(pool, warc, offset, length):
    headers = {"Range": f"bytes={offset}-{offset + length - 1}",
               "User-Agent": "FlashArcade-Preservation/1.0"}
    url = f"https://archive.org/download/{warc}"
    for _ in range(5):
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if (parsed.scheme != "https" or parsed.port not in (None, 443)
                or parsed.username is not None
                or not (host == "archive.org" or host.endswith(".archive.org"))):
            raise OSError("Unexpected Archive.org redirect")
        path = parsed.path + ("?" + parsed.query if parsed.query else "")
        status, location, data = pool.get(host, path, headers=headers, timeout=20, limit=length)
        if status == 206 and len(data) == length:
            return data
        if status not in (301, 302, 303, 307, 308) or not location:
            break
        url = urljoin(url, location)
    raise OSError("Missing WARC range")


class _LocalWarcResolver:
    """On-demand Archive.org WARC byte-range resolver backed by local .warc.os.cdx.gz indexes."""

    PREFIX = "/farmville/assets/hashed/assets/"

    def __init__(self, root: Path, cdx_dir: Path, cache_root: Path | None = None):
        self.root = root
        self.cdx_dir = cdx_dir
        self.cache_root = cache_root.resolve() if cache_root else root
        self.pool = Connections()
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
                # A provisioned index can be read-only. Upgrade a private copy.
                existing = self.cdx_dir / "cdx-index.sqlite"
                if existing.is_file() and existing.stat().st_size:
                    with closing(sqlite3.connect(existing.as_uri() + "?mode=ro", uri=True)) as source:
                        with closing(sqlite3.connect(tmp)) as dest:
                            source.backup(dest)
                else:
                    with closing(sqlite3.connect(tmp)) as conn:
                        self._build_index(conn)
                tmp.replace(self.db_path)
            with closing(sqlite3.connect(self.db_path)) as conn:
                conn.execute("CREATE INDEX IF NOT EXISTS entries_nocase ON entries(rel COLLATE NOCASE)")
            self._ready = True

    def _build_index(self, conn):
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

    def fetch(self, key: str):
        for base in dict.fromkeys((self.root, self.cache_root)):
            candidate = (base / key).resolve()
            if candidate.is_relative_to(base) and candidate.is_file():
                return candidate.read_bytes()
        cached = (self.cache_root / key).resolve()
        if not cached.is_relative_to(self.cache_root):
            return None
        self._ensure_index()
        rel = key.removeprefix("assets/")
        conn = sqlite3.connect(self.db_path.as_uri() + "?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT warc, offset, length FROM entries WHERE rel = ?", (rel,)).fetchone()
            if not row:
                row = conn.execute("SELECT warc, offset, length FROM entries WHERE rel = ? COLLATE NOCASE LIMIT 1", (rel,)).fetchone()
        finally:
            conn.close()
        if not row:
            return None
        warc, offset, length = row
        if not 0 < length <= MAX_ASSET + 65536 or offset < 0:
            return None
        gz_chunk = archive_range(self.pool, warc, offset, length)
        with gzip.GzipFile(fileobj=BytesIO(gz_chunk)) as stream:
            raw = stream.read(MAX_ASSET + 65537)
        if len(raw) > MAX_ASSET + 65536:
            return None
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
        # Content-Length counts the encoded bytes, excluding the WARC trailer.
        match = re.search(rb"(?im)^content-length:\s*(\d+)", http_head)
        if match:
            size = int(match.group(1))
            if len(body) < size:
                raise OSError("Truncated WARC response")
            body = body[:size]
        else:
            body = body.removesuffix(b"\r\n\r\n")
        if b"content-encoding: gzip" in http_head.lower():
            with gzip.GzipFile(fileobj=BytesIO(body)) as stream:
                body = stream.read(MAX_ASSET + 1)
        if len(body) > MAX_ASSET:
            return None
        try:
            cached.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=cached.parent, delete=False) as stream:
                tmp = Path(stream.name)
                stream.write(body)
            try:
                tmp.replace(cached)
            finally:
                tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return body


class Assets:
    def __init__(self, root, cdn, *, local_warc_cdx=None, warc_cache_dir=None):
        self.root = Path(root).resolve()
        self.pool = Connections()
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
        if path == "/masterysigns/v1/masterysign_items.amf.gz":
            return 200, "application/x-amf", gzip.compress(b"", mtime=0)
        if path == "/crossdomain.xml":
            return 200, "text/xml", b'<cross-domain-policy><site-control permitted-cross-domain-policies="none"/></cross-domain-policy>'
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
            except (OSError, HTTPException, EOFError, sqlite3.Error, zlib.error):
                return 502, "text/plain", b""
        if not self.cdn:
            return 503, "text/plain", b""
        # Fixed HTTPS authority. No request headers, URL parameters or redirects
        # can change the origin, even if a CDN object responds with Location.
        try:
            status, _, data = self.pool.get(
                self.cdn.hostname, self.cdn.path + "/farmville/" + quote(key), limit=MAX_ASSET,
            )
            if status != 200:
                return (404 if status == 404 else 502), "text/plain", b""
            return 200, mime, data
        except (HTTPException, OSError):
            return 502, "text/plain", b""
