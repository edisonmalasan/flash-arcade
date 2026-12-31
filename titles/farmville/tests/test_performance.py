import gzip
import io
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from support import ALICE, SECRET, request, signed
from test_adapter import TestRuntime, starter
from adapter.assets import Assets
from adapter.catalog import Catalog
from adapter.farms import Farms, NPC
from adapter.http import Application, GATEWAY


class PerformanceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.assets = Assets(self.root, "https://cdn.example.org")
        self.farms = Farms(self.root / "saves", starter, starter(NPC))
        self.app = Application(SECRET, self.farms, self.assets, TestRuntime())

    def get(self, path, headers=None, method="GET", body=b""):
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "CONTENT_LENGTH": str(len(body)),
               "wsgi.input": io.BytesIO(body)}
        for k, v in (signed() if headers is None else headers).items():
            env["HTTP_" + k.upper().replace("-", "_")] = v
        response = {}
        data = b"".join(self.app(env, lambda status, h: response.update(h, status=int(status.split()[0]))))
        return response, data

    def test_gzip_and_conditional_requests_still_require_auth(self):
        (self.root / "xml").mkdir()
        plain = b"<item/>" * 2000
        path = "/xml/items.xml"
        (self.root / path[1:]).write_bytes(plain)
        identity, body = self.get(path, signed() | {"Accept-Encoding": "gzip;q=0, *;q=1"})
        self.assertEqual(body, plain)
        self.assertEqual(identity["Vary"], "Accept-Encoding")
        headers = signed() | {"Accept-Encoding": "br, gzip"}
        compressed, body = self.get(path, headers)
        self.assertEqual(compressed["Cache-Control"], "private, max-age=86400")
        self.assertEqual(compressed["Content-Encoding"], "gzip")
        self.assertNotEqual(identity["ETag"], compressed["ETag"])
        self.assertEqual(gzip.decompress(body), plain)
        conditional = {"If-None-Match": '"other", W/' + compressed["ETag"]}
        with patch.object(self.assets, "read", side_effect=AssertionError):
            h, body = self.get(path, headers | conditional)
            self.assertEqual((h["status"], body), (304, b""))
            self.assertNotIn("Content-Length", h)
            self.assertEqual(h["ETag"], compressed["ETag"])
            self.assertEqual(self.get(path, signed() | conditional)[1], plain)
            self.assertEqual(self.get(path, conditional)[0]["status"], 401)

    def test_native_compression_and_eviction(self):
        (self.root / "assethash").mkdir()
        path = "/assethash/master.amf.gz"
        file = self.root / path[1:]
        file.write_bytes(b"native" * 2000)
        with patch("adapter.cache.MAX_ENTRIES", 1):
            h, data = self.get(path, signed() | {"Accept-Encoding": "gzip"})
            self.assertNotIn("Content-Encoding", h)
            self.assertEqual(data, file.read_bytes())
            self.get("/crossdomain.xml")
            file.write_bytes(b"updated")
            self.assertEqual(self.get(path)[1], b"updated")

    def test_no_store_on_dynamic_responses_and_errors(self):
        body = json.dumps([{}, [{"sequence": 1, "functionName": "increment", "params": []}]]).encode()
        for path, method, data in [("/play.html", "GET", b""), ("/health", "GET", b""),
                                  (GATEWAY, "POST", body), ("/_fa/reset", "POST", b""),
                                  ("/proxy", "GET", b""), ("/xml/missing", "GET", b""),
                                  ("/_fa/internal/admin-grant", "POST", b"{}")]:
            h, _ = self.get(path, signed() | {"If-None-Match": "*", "X-Confirm-Reset": "farmville"},
                            method, data)
            self.assertIn("no-store", h["Cache-Control"], path)
            self.assertNotIn("ETag", h)
            self.assertNotEqual(h["status"], 304)

    def test_coalesce_cold_asset_and_retry_errors(self):
        started, release = threading.Event(), threading.Event()

        def slow(path):
            started.set()
            release.wait(5)
            return 200, "image/png", b"data"

        with patch.object(self.assets, "read", side_effect=slow) as read, ThreadPoolExecutor(8) as pool:
            jobs = [pool.submit(self.get, "/assets/x.png") for _ in range(8)]
            self.assertTrue(started.wait(5))
            release.set()
            self.assertTrue(all(job.result()[1] == b"data" for job in jobs))
            read.assert_called_once()
        with patch.object(self.assets, "read", side_effect=[(502, "text/plain", b""),
                                                         (200, "image/png", b"ok")]):
            self.assertIn("no-store", self.get("/assets/y.png")[0]["Cache-Control"])
            self.assertEqual(self.get("/assets/y.png")[1], b"ok")

    @patch("adapter.assets.HTTPSConnection")
    def test_archive_range_disk_cache_and_case_index(self, connect):
        cdx = self.root / "cdx"
        cdx.mkdir()
        data = b"archive object" * 100
        encoded = gzip.compress(data)
        record = gzip.compress(b"WARC/1.0\r\n\r\nHTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n"
                               + b"Content-Length: %d\r\n\r\n" % len(encoded) + encoded + b"\r\n\r\n")
        line = ("a b https://example.org/farmville/assets/hashed/assets/Image.jpg img 200 d e f "
                f"{len(record)} 100 collection/file.gz\n")
        (cdx / "part.cdx.gz").write_bytes(gzip.compress(line.encode()))
        cache = self.root / "warc"
        assets = Assets(self.root, "", local_warc_cdx=cdx, warc_cache_dir=cache)
        response = connect.return_value.getresponse.return_value
        response.status, response.length, response.will_close = 206, 0, False
        response.read.return_value = record
        self.assertEqual(assets.read("/assets/image.jpg")[2], data)
        self.assertEqual(assets.read("/assets/image.jpg")[2], data)
        connect.assert_called_once_with("archive.org", timeout=20)
        self.assertEqual(connect.return_value.request.call_count, 1)
        self.assertEqual(connect.return_value.request.call_args.kwargs["headers"]["Range"],
                         f"bytes=100-{99 + len(record)}")
        conn = sqlite3.connect(assets.local_warc.db_path)
        try:
            plan = conn.execute("EXPLAIN QUERY PLAN SELECT * FROM entries WHERE rel=? COLLATE NOCASE",
                                ("other",)).fetchone()
            self.assertIn("entries_nocase", plan[-1])
        finally:
            conn.close()

    @patch("adapter.assets.HTTPSConnection")
    def test_cdn_connection_reuse(self, connect):
        response = connect.return_value.getresponse.return_value
        response.status, response.length, response.will_close = 200, 0, False
        response.read.return_value = b"image"
        for key in ("one", "two"):
            self.assertEqual(self.get("/assets/" + key)[1], b"image")
        connect.assert_called_once()

    def test_catalog_first_match_reopen_and_invalidation(self):
        path = self.root / "items.json"
        first = {"name": "a", "code": "1"}
        second = {"name": "a", "code": "2"}
        path.write_text(json.dumps({"settings": {"items": {"item": [first, second]}}}))
        self.assertEqual(Catalog(path).lookup("name", "a"), first)
        with patch("adapter.catalog.json.load", side_effect=AssertionError):
            self.assertEqual(Catalog(path).lookup("code", "2"), second)
        path.write_text(json.dumps({"settings": {"items": {"item": [second]}}}))
        self.assertEqual(Catalog(path).lookup("name", "a"), second)

    def test_failed_first_batch_leaves_no_save(self):
        body = json.dumps([{}, [{"sequence": 1, "functionName": "fail", "params": []}]]).encode()
        self.assertEqual(request(self.app, GATEWAY, signed(), "POST", body)[0], 400)
        self.assertIsNone(self.farms.store.load_readonly(ALICE))
