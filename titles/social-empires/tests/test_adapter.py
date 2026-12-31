import gzip
import io
import json
import os
import re
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from email.message import Message
from html import unescape
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter import Application, Villages
from adapter.host import DYNAMIC, STATIC, base_url
from flash_arcade_adapter import sign_gateway_headers
from run_local import local_settings

SECRET = "test-secret"
ORIGIN = "https://social-empires.play.example.org"
CDN = "https://cdn.example.org/prefix"
COMMAND = DYNAMIC + "command.php"
INFO = DYNAMIC + "get_player_info.php"


def signed(pid="alice", friends=(), slug="social-empires", timestamp=None):
    return sign_gateway_headers(
        player_id=pid, player_name="Player", player_role="Player", title_slug=slug,
        session_id="session-123", friend_ids=friends, secret=SECRET, timestamp=timestamp,
    )


def apply_commands(save, batch):
    # Test double for the patched command(save, data) boundary.
    for command in batch["commands"]:
        if command["cmd"] != "collect":
            raise ValueError("Invalid command")
        save["maps"][0]["coins"] += command["args"][0]


def collect(amount):
    return {"commands": [{"cmd": "collect", "args": [amount]}]}


class LocalRunnerTests(unittest.TestCase):
    def test_listener_and_public_origin_precedence(self):
        self.assertEqual(local_settings({}), (5051, "http://127.0.0.1:5051"))
        env = {"PORT": "6001"}
        self.assertEqual(local_settings(env), (6001, "http://127.0.0.1:6001"))
        env.update(FA_PORT="5051", FA_EDGE_PORT="8080")
        edge = "http://social-empires.play.localhost:8080"
        self.assertEqual(local_settings(env), (5051, edge))
        self.assertEqual(base_url(edge, origin=True), edge)
        env["FA_TITLE_ORIGIN"] = ORIGIN
        self.assertEqual(local_settings(env), (5051, ORIGIN))

    def test_http_exception_is_limited_to_local_title_origins(self):
        with self.assertRaises(ValueError):
            base_url("http://social-empires.play.localhost:8080")
        for host in ("other.play.localhost", "social-empires.play.localhost.example.org"):
            with self.assertRaises(ValueError):
                base_url("http://" + host, origin=True)


class AdapterCase(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        villages = root / "villages"
        (villages / "quests").mkdir(parents=True)
        (villages / "quests/100000002.json").write_text('{"quest": 2}')
        for name, pid in [("initial", 1000), ("NPC", "1111"), ("Arthur", "100000030")]:
            (villages / f"{name}.json").write_text(json.dumps({
                "playerInfo": {"pid": pid, "cash": 123},
                "maps": [dict(id=0, coins=0, xp=0, level=1, wood=0, stone=0, food=0)],
                "privateState": {"secret": "private", "potion": 0},
            }))
        self.villages = Villages(villages, root / "saves", "test")
        self.store = self.villages.store
        self.app = Application(self.villages, apply_commands, {"items": []},
                               secret=SECRET, origin=ORIGIN, cdn=CDN)

    def request(self, path, headers=None, *, body=None, form=False, status=200):
        path, _, query = path.partition("?")
        env = {"HTTP_" + k.upper().replace("-", "_"): v
               for k, v in (signed() if headers is None else headers).items()}
        raw = b"" if body is None else (urlencode(body) if form else json.dumps(body)).encode()
        env.update({
            "PATH_INFO": path, "QUERY_STRING": query, "HTTP_HOST": "attacker.invalid",
            "HTTP_COOKIE": "USERID=bob; session=bob; session_id=bob; user_key=bob",
            "REQUEST_METHOD": "GET" if body is None else "POST",
            "CONTENT_LENGTH": str(len(raw)), "wsgi.input": io.BytesIO(raw),
            "CONTENT_TYPE": "application/x-www-form-urlencoded" if form else "application/json",
        })
        response = {}

        def start_response(line, fields):
            self.assertEqual(int(line.split()[0]), status, path)
            response.update(fields)

        result = b"".join(self.app(env, start_response))
        self.response = response
        self.assertNotIn("Set-Cookie", response)
        if status >= 400 or not (path.startswith(STATIC) or path == DYNAMIC + "get_game_config.php"):
            self.assertEqual(response["Cache-Control"], "no-store")
            self.assertNotIn("ETag", response)
        if response.get("Content-Encoding") == "gzip":
            return result
        return json.loads(result) if result and response["Content-Type"] == "application/json" else result


class AdapterTests(AdapterCase):
    def test_config_variants_are_reused_and_revalidated_after_auth(self):
        path = DYNAMIC + "get_game_config.php"
        self.assertEqual(self.request(path), {"items": []})
        plain = self.response["ETag"]
        headers = {**signed(), "Accept-Encoding": "br, GZip", "If-None-Match": plain}
        with patch("gzip.compress", side_effect=AssertionError("recompressed")):
            compressed = self.request(path, headers)
            self.assertEqual(gzip.decompress(compressed), b'{"items":[]}')
            self.assertEqual(int(self.response["Content-Length"]), len(compressed))
            self.assertEqual(self.response["Vary"], "Accept-Encoding")
            packed = self.response["ETag"]
            self.assertNotEqual(plain, packed)
            headers["If-None-Match"] = f'"other", W/{packed}'
            self.assertEqual(self.request(path, headers, status=304), b"")
            self.assertEqual(self.response["Cache-Control"], "private, no-cache")
            self.assertEqual(self.response["Vary"], "Accept-Encoding")
            self.assertEqual(self.request(path, headers, body={}), compressed)
        for encoding in ("*;q=1, gzip;q=0", "gzip;q=bogus", "br", "xgzip"):
            self.request(path, {**headers, "Accept-Encoding": encoding})
            self.assertEqual(self.response["ETag"], plain)
        self.request(path, {"If-None-Match": "*"}, status=401)

    def test_local_static_validation_avoids_file_read(self):
        root = self.store.saves_dir.parent
        movie = root / "assets/swf/120608_dynamic.swf"
        movie.parent.mkdir(parents=True)
        movie.write_bytes(b"fixture")
        self.app.local_asset_dir = root.resolve()
        path = STATIC + "swf/05122012_dynamic.swf"
        self.assertEqual(self.request(path), b"fixture")
        self.assertEqual(self.response["Cache-Control"], "private, max-age=86400")
        tag = self.response["ETag"]
        headers = {**signed(), "If-None-Match": tag}
        with patch.object(Path, "read_bytes", side_effect=AssertionError("read on 304")):
            self.assertEqual(self.request(path, headers, status=304), b"")
        self.assertEqual(self.response["ETag"], tag)
        self.assertNotIn("Content-Length", self.response)
        movie.write_bytes(b"changed fixture")
        self.assertEqual(self.request(path, headers), b"changed fixture")
        self.assertNotEqual(self.response["ETag"], tag)
        self.request(STATIC + "missing", headers, status=404)
        self.request(path, {"If-None-Match": tag}, status=401)

    def test_cdn_revalidation_closes_stream_without_reading(self):
        with patch("adapter.host.build_opener") as opener:
            stream = io.BytesIO(b"fixture")
            stream.headers = Message()
            stream.headers["ETag"] = '"test"'
            opener.return_value.open.return_value = stream
            self.request(STATIC + "test.swf", {**signed(), "If-None-Match": 'W/"test"'}, status=304)
            self.assertTrue(stream.closed)
            self.assertEqual(self.response["ETag"], '"test"')
            self.assertEqual(self.response["Cache-Control"], "private, max-age=86400")

    def test_ruffle_quality_and_ready_observer(self):
        page = self.request("/play.html").decode()
        self.assertIn('logLevel: "error"', page)
        self.assertIn('> 760 ? "medium" : "high"', page)
        self.assertNotIn('quality="high"', page)
        self.assertIn("sent = true;\n    stopWatching();", page)
        self.assertIn("setTimeout(stopWatching, 30000)", page)

    def test_auth_required_before_routing(self):
        for path in ["/play.html", COMMAND, INFO, STATIC + "movie.swf", "/new.html",
                     "/_fa/reset", "/null", DYNAMIC + "get_game_config.php"]:
            self.request(path, {}, status=401)
        for key in signed():
            headers = signed()
            del headers[key]
            self.request(INFO, headers, status=401)
        for seconds in [-400, 400]:
            self.request(INFO, signed(timestamp=int(time.time()) + seconds), status=401)
        self.request(INFO, signed(slug="social-wars"), status=403)
        for key, value in [("Player-Id", "bob"), ("Signature", "00"), ("Friend-Ids", "bob")]:
            self.request(COMMAND, {**signed(), "X-FA-" + key: value},
                         body={"data": collect(1)}, status=401)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_spoofed_query_form_json_and_cookie_cannot_select_save(self):
        original = self.store.load_or_create("bob")
        spoof = {"USERID": "bob", "user_key": "123456789", "fb_sig_user": "bob", "uid": "bob"}
        data = {**collect(7), **spoof}
        data["commands"][0].update(spoof)
        with patch.object(self.app, "command", wraps=apply_commands) as handler:
            for form in (True, False):
                frame = "0" * 64 + ";" + json.dumps(data) if form else data
                self.request(COMMAND + "?USERID=bob", body={**spoof, "data": frame}, form=form)
                save, batch = handler.call_args.args
                self.assertEqual(save["playerInfo"]["pid"], "alice")
                self.assertEqual(batch, collect(7))
                info = self.request(INFO + "?USERID=bob", body=spoof, form=form)
                self.assertEqual(info["playerInfo"]["pid"], "alice")
        self.assertEqual(info["map"]["coins"], 14)
        self.assertEqual(self.store.load_readonly("bob"), original)

    def test_atomic_batches_and_concurrent_writers(self):
        self.store.load_or_create("alice")
        with patch("flash_arcade_adapter.storage.os.replace", wraps=os.replace) as replace:
            def send(_):
                self.request(COMMAND, body={"data": collect(1)})

            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(send, range(48)))
            self.assertEqual(replace.call_count, 48)
            for args, _ in replace.call_args_list:
                self.assertEqual(args[0].name, "alice.save.json.tmp")
                self.assertEqual(args[1].name, "alice.save.json")
        bad = collect(100)
        bad["commands"].append({"cmd": "bad", "args": []})
        self.request(COMMAND, body={"data": bad}, status=400)
        self.request(COMMAND, body={"data": "unframed"}, status=400)
        self.assertEqual(self.store.load_readonly("alice")["maps"][0]["coins"], 48)
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))

    def test_no_traversal_picker_or_import(self):
        for pid in ["../bob", "alice/bob", r"..\bob", "a.b"]:
            self.request(INFO, signed(pid), status=403)
            self.request(INFO, signed(friends=[pid]), status=403)
            with self.assertRaises(ValueError):
                self.store.load_or_create(pid)
        for path in ["/", "/new.html", "/import", "/upload", "/saves/bob.save.json",
                     "/login.html", DYNAMIC + "import.php"]:
            self.request(path, status=404)
            self.request(path, body={"USERID": "bob", "save": {}}, status=404)
        self.request(INFO + "?user=100000../../saves/bob", status=404)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_reset_is_explicit_and_scoped(self):
        original = self.store.load_or_create("bob")
        self.request(COMMAND, body={"data": collect(5)})
        self.request("/_fa/reset", status=404)
        self.request("/_fa/reset", body={"confirmed": "true"}, status=400)
        self.assertEqual(self.store.load_readonly("alice")["maps"][0]["coins"], 5)
        self.request("/_fa/reset", body={"confirmed": True, "USERID": "bob"})
        self.assertEqual(self.store.load_readonly("alice")["maps"][0]["coins"], 0)
        self.assertEqual(self.store.load_readonly("bob"), original)
        self.assertEqual(self.store.list_existing_player_ids(), ["alice", "bob"])

    def test_neighbors_flashvars_and_visits(self):
        self.store.load_or_create("bob")
        self.store.load_or_create("unlisted-eve")
        headers = signed(friends=["bob", "alice", "missing"])
        with patch.object(self.store, "list_existing_player_ids", side_effect=AssertionError):
            info = self.request(INFO, headers)
            self.assertEqual([n["pid"] for n in info["neighbors"]], ["1111", "bob"])
            page = self.request("/play.html?USERID=unlisted-eve&user_key=123456789", headers).decode()
        variables = parse_qs(unescape(re.search('flashvars="([^"]+)"', page)[1]))
        self.assertEqual([f["uid"] for f in json.loads(variables["friendsInfo"][0])], ["1111", "bob"])
        self.assertEqual(variables["dynamicUrl"], [ORIGIN + DYNAMIC])
        self.assertEqual(variables["staticUrl"], [ORIGIN + STATIC])
        for key in ["USERID", "user_key", "fb_sig_user"]:
            self.assertEqual(variables[key], ["alice"])
        for forbidden in ["unlisted-eve", "123456789", "session-123", "attacker.invalid", SECRET]:
            self.assertNotIn(forbidden, page)
        src = urlsplit(unescape(re.search('src="([^"]+)"', page)[1]))
        self.assertEqual(src.path, STATIC + "flash/SELoader.swf")
        self.assertEqual(parse_qs(src.query)["swftoload"],
                         [ORIGIN + STATIC + "flash/SocialEmpires0926bsec.swf"])
        self.assertIsNone(self.store.load_readonly("missing"))
        visit = self.request(INFO + "?user=bob&map=0", headers)
        self.assertEqual(visit["playerInfo"]["pid"], "bob")
        self.assertNotIn("cash", visit["playerInfo"])
        self.assertEqual(visit["privateState"], {})
        self.assertEqual(visit["neighbors"], [])
        self.request(INFO + "?user=unlisted-eve", headers, status=404)
        self.request(INFO + "?user=bob", status=404)
        self.request(INFO + "?user=bob&map=-1", headers, status=404)
        self.assertEqual([n["pid"] for n in self.request(INFO)["neighbors"]], ["1111"])
        self.request(INFO + "?user=100000030")
        self.assertEqual(self.request(INFO + "?user=100000002"), {"quest": 2})

    def test_asset_proxy_uses_only_configured_cdn(self):
        with patch("adapter.host.build_opener") as opener:
            stream = io.BytesIO(b"fixture")
            stream.headers = Message()
            fetch = opener.return_value.open
            fetch.side_effect = [HTTPError("url", 404, "missing", {}, None), stream]
            self.request(STATIC + "../secrets", status=404)
            result = self.request(STATIC + "swf/05122012_dynamic.swf?user_key=123456789")
            self.assertEqual(result, b"fixture")
            self.assertEqual([c.args[0] for c in fetch.call_args_list], [
                CDN + "/social-empires/assets/swf/120608_dynamic.swf",
                CDN + "/social-empires/fallback/swf/120608_dynamic.swf",
            ])

    def test_internal_health_checks_real_storage(self):
        for writable in (True, False):
            if not writable:
                self.store.saves_dir.rmdir()
                self.store.saves_dir.touch()
            health = self.request("/health", {}, status=200 if writable else 503)
            self.assertEqual(health["status"], "ok" if writable else "degraded")
            self.assertEqual(health["titleSlug"], "social-empires")
            self.assertEqual(health["emulator"], {
                "repo": "https://github.com/AcidCaos/socialemperors", "pinnedCommit": "f642e0b",
            })
            self.assertEqual(health["checks"]["storage"], "ok" if writable else "error")
            self.assertIsNotNone(datetime.fromisoformat(health["timestamp"]).tzinfo)
        self.request("/health", {}, body={}, status=401)

    def test_external_assets_only(self):
        manifest = json.loads((TITLE / "assets.manifest.json").read_bytes())
        self.assertEqual(manifest["titleSlug"], "social-empires")
        self.assertEqual({item["id"] for item in manifest["assets"]},
                         {"loader", "client", "socialpoint", "cdn-fallback"})
        for item in manifest["assets"]:
            self.assertTrue(item["sourceUrl"].startswith("${FA_ASSET_CDN_BASE_URL}/social-empires/"))
            self.assertRegex(item["sha256"], r"^(PENDING_PROVISION|[0-9a-f]{64})$")
        banned = (".swf", ".warc", ".warc.gz", ".exe", ".dll", ".msi", ".apk", ".air")
        self.assertFalse([p for p in TITLE.rglob("*") if p.name.lower().endswith(banned)])
