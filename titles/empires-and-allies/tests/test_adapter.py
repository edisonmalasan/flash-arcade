import json
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from types import SimpleNamespace

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter import AMF, FILES, Gateway, SLUG
from adapter.protocol import bind_amf, external_interface
from adapter.storage import Saves
from flash_arcade_adapter import sign_gateway_headers, verify_gateway_headers

SECRET = "local-test-only"


class JsonCodec:
    """Host-only codec. The Flask smoke test uses the native MessagePack codec."""
    decode = staticmethod(json.loads)

    @staticmethod
    def encode(data):
        return json.dumps(data).encode()


def signed(player="alice", friends=(), slug=SLUG, timestamp=None, session="launch"):
    return sign_gateway_headers(
        player_id=player, player_name=player.title(), player_role="Player", title_slug=slug,
        session_id=session, friend_ids=friends, secret=SECRET, timestamp=timestamp,
    )


def identity(player="alice", friends=()):
    return verify_gateway_headers(signed(player, friends), expected_title_slug=SLUG, secret=SECRET)


class Contract(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.saves = Saves(Path(tmp.name) / "save.db")
        self.gateway = Gateway(self.emulator, self.saves, SECRET, codec=JsonCodec)

    def emulator(self, env, start):
        actor = env["fa.identity"]
        data = env["fa.data"]
        if env["REQUEST_METHOD"] == "POST":
            self.saves.write(actor, str(int(data or b"0") + 1).encode())
        start("200 OK", [])
        return [json.dumps([actor.player_id, env["fa.zid"], int(data or b"0"),
                            env.get("HTTP_COOKIE"), env["QUERY_STRING"]]).encode()]

    def request(self, headers, path="/ruffle.html", method="GET", **extra):
        env = {"HTTP_" + k.upper().replace("-", "_"): v for k, v in headers.items()}
        env.update(PATH_INFO=path, REQUEST_METHOD=method, **extra)
        env.setdefault("CONTENT_TYPE", "application/x-amf")
        statuses = []
        result = self.gateway(env, lambda status, _: statuses.append(int(status[:3])))
        data = b"".join(result)
        return statuses[0], json.loads(data) if data else None

    def test_required_headers_and_signature(self):
        for path, method in [("/ruffle.html", "GET"), ("/home.html", "GET"),
                             (FILES + AMF, "POST"), ("/" + AMF, "POST"),
                             ("/assets/icon.png", "GET"), ("/socket.io/", "GET")]:
            for key in signed():
                headers = signed()
                del headers[key]
                with self.subTest(path=path, missing=key):
                    self.assertEqual(self.request(headers, path, method)[0], 401)
            for bad in [signed(timestamp=int(time.time()) - 301),
                        signed(timestamp=int(time.time()) + 600),
                        signed() | {"X-FA-Player-Id": "bob"},
                        signed() | {"X-FA-Friend-Ids": "eve"},
                        signed() | {"X-FA-Signature": "a" * 64}]:
                self.assertEqual(self.request(bad, path, method)[0], 401)
            self.assertEqual(self.request(signed(slug="wrong"), path, method)[0], 403)
        with self.saves.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM saves").fetchone()[0], 0)

    def test_cookie_query_and_amf_identity(self):
        status, (actor, zid, _, cookie, query) = self.request(
            signed(), QUERY_STRING="USERID=bob&user_key=123", HTTP_COOKIE="session=bob; uid=bob")
        self.assertEqual((status, actor, cookie, query), (200, "alice", None, ""))
        command = dict(functionName="UserService.initUser", userId=42, uid=42, session_key="bob")
        message = SimpleNamespace(body=[{"uid": 42, "user_key": "bob"}, [command]])
        envelope = SimpleNamespace(headers={"uid": 42}, bodies=[("/1", message)])
        bind_amf(envelope, zid, set)
        self.assertEqual(envelope.headers, {})
        self.assertEqual(message.body[0], dict(uid=zid, userId=zid, zid=zid))
        self.assertEqual(command, dict(functionName="UserService.initUser", userId=zid))

    def test_ruffle_stats_acknowledgement_requires_auth(self):
        for base in ("/", FILES):
            path = base + "127.0.0.1record_stats.php"
            self.assertEqual(self.request({}, path, "POST")[0], 401)
            self.assertEqual(self.request(signed(), path, "POST")[0], 204)

    def test_only_authenticated_asset_requests_are_cacheable(self):
        def app(env, start):
            start("200 OK", [])
            return [json.dumps([env.get("fa.static", False), "fa.data" in env]).encode()]

        self.gateway.app = app
        for path in ("/assets/image.png", "/nullassets/building.swf", "/js/ruffle/ruffle.js",
                     FILES + "ZGame.109338_ruffle.swf", "/gameSettings.xml"):
            self.assertEqual(self.request({}, path)[0], 401)
            for method in ("GET", "HEAD"):
                self.assertEqual(self.request(signed(), path, method), (200, [True, False]))
        for path in ("/ruffle.html", "/home.html"):
            self.assertEqual(self.request(signed(), path), (200, [False, True]))
        for path in ("/" + AMF, FILES + AMF):
            self.assertEqual(self.request(signed(), path, "POST"), (200, [False, True]))

    def test_no_picker_editor_import_or_socket_actions(self):
        for mime in ("application/json", "application/x-www-form-urlencoded", "multipart/form-data"):
            self.assertEqual(self.request(signed(), FILES + AMF, "POST", CONTENT_TYPE=mime)[0], 415)
        for path in ("/new.html", "/login.html", "/js/session.js", "/list_session",
                     "/wipe_session", "/switch-session/session-id/bob", "/save-editor",
                     "/import", "/upload", "/patch/user_object/none", "/socket.io/"):
            for method in ("GET", "POST"):
                with self.subTest(path=path, method=method):
                    self.assertEqual(self.request(signed(), path, method)[0], 404)

    def test_isolation_relaunch_and_explicit_reset(self):
        for player in ("alice", "bob"):
            self.request(signed(player), FILES + AMF, "POST", HTTP_COOKIE="session=bob")
        self.request(signed(), "/" + AMF, "POST", QUERY_STRING="uid=bob")
        before = self.request(signed(session="second"))[1]
        self.assertEqual(before[2], 2)
        bob = self.request(signed("bob"))[1]
        self.assertEqual(bob[2], 1)
        self.assertNotEqual(bob[1], before[1])
        self.assertEqual(self.request(signed(), "/_fa/reset", "POST")[0], 403)
        self.assertEqual(self.request(signed(), "/_fa/reset", "POST", HTTP_X_CONFIRM_RESET=SLUG,
                                      QUERY_STRING="userid=bob")[0], 204)
        self.assertEqual(self.request(signed())[1][:3], ["alice", before[1], 0])
        self.assertEqual(self.request(signed("bob"))[1], bob)
        with self.saves.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM saves").fetchone()[0], 2)

    def test_concurrent_wal_read_modify_write(self):
        with self.saves.connection() as db:
            self.assertEqual(db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
        barrier = Barrier(8)

        def increment(index):
            headers = signed("alice" if index % 2 else "bob")
            barrier.wait(timeout=10)
            return [self.request(headers, "/" + AMF, "POST")[0] for _ in range(10)]

        with ThreadPoolExecutor(8) as pool:
            for statuses in pool.map(increment, range(8)):
                self.assertEqual(statuses, [200] * 10)
        reopened = Saves(self.saves.path)
        for player in ("alice", "bob"):
            self.assertEqual(reopened.load(identity(player))[1], b"40")

    def test_external_interface_neighbors_and_direct_world_access(self):
        for name in ("alice", "bob", "eve"):
            self.saves.load(identity(name))
            self.saves.write(identity(name), name.encode())
        actor = identity("alice", ("bob", "alice", "absent"))
        zid = self.saves.load(actor)[0]
        bob = self.saves.load(identity("bob"))[0]
        eve = self.saves.load(identity("eve"))[0]
        self.assertEqual(self.saves.friends(actor), [(bob, b"bob")])
        self.assertEqual(self.saves.friends(identity()), [])
        friends = [{"uid": -1}] + [{"uid": uid} for uid, _ in self.saves.friends(actor)]
        ids = [row["uid"] for row in friends]
        bridge = external_interface(actor, zid, "avatar", friends, ids)
        self.assertEqual(bridge["getUserInfo"]["uid"], zid)
        self.assertEqual(bridge["getUserInfo"]["name"], "Alice")
        self.assertEqual(bridge["getFriendData"], [{"uid": -1}, {"uid": bob}])
        self.assertEqual(bridge["getAppFriendIds"], [-1, bob])
        command = dict(functionName="WorldService.loadWorld", params=[eve])
        envelope = SimpleNamespace(headers={}, bodies=[("/1", SimpleNamespace(body=[{}, [command]]))])
        with self.assertRaises(PermissionError):
            bind_amf(envelope, zid, lambda: ids)
        for target in (-1, bob, zid):
            command["params"] = [target]
            bind_amf(envelope, zid, lambda: ids)
            self.assertEqual(command["params"], [target])

    def test_storage_health_and_degradation(self):
        manifest = json.loads((TITLE / "title.manifest.json").read_text())
        for code, status, check in [(200, "ok", "ok"), (503, "degraded", "error")]:
            actual, payload = self.request({}, "/health")
            self.assertEqual(actual, code)
            self.assertEqual(payload["status"], status)
            self.assertEqual(payload["titleSlug"], SLUG)
            self.assertEqual(payload["checks"], {"storage": check})
            self.assertEqual(payload["emulator"], {k: manifest["upstream"][k]
                                                   for k in ("repo", "pinnedCommit")})
            self.assertEqual(datetime.fromisoformat(payload["timestamp"]).tzinfo, timezone.utc)
            if code == 200:
                with self.saves.connection() as db:
                    self.assertEqual(db.execute("SELECT count(*) FROM saves").fetchone()[0], 0)
                self.saves.path = self.saves.path.parent  # A directory cannot be a SQLite file.

    def test_external_assets_only(self):
        manifest = json.loads((TITLE / "assets.manifest.json").read_text())
        self.assertEqual(manifest["titleSlug"], SLUG)
        self.assertEqual(manifest["storageEnvVar"], "FA_ASSET_CDN_BASE_URL")
        self.assertTrue({"ruffle-wasm", "swf", "data-pack"} <= {a["kind"] for a in manifest["assets"]})
        for asset in manifest["assets"]:
            self.assertTrue(asset["sourceUrl"].startswith("${FA_ASSET_CDN_BASE_URL}/"))
        forbidden = (".swf", ".warc", ".warc.gz", ".exe", ".dll", ".msi", ".apk", ".air")
        self.assertEqual([p for p in TITLE.rglob("*") if p.name.lower().endswith(forbidden)], [])
