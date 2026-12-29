import json
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from support import ALICE, BOB, CAROL, SECRET, TITLE, request, signed
from adapter.assets import Assets, REQUIRED
from adapter.farms import Farms, NPC, neighbor_uids, require_neighbor, session, village
from adapter.http import Application, GATEWAY, MAX_BODY


def starter(uid):
    return {
        "userInfo": {"player": {"userId": uid, "xp": 0, "gold": 99}},
        "flashHotParams": {"ZYNGA_USER_ID": uid},
        "world": {"plots": []}, "private": "never share",
    }


class TestRuntime:
    """Use JSON instead of a wire codec to exercise the production WSGI and save boundary."""

    def render(self, uid):
        return json.dumps([uid, neighbor_uids(uid)]).encode()

    def decode(self, data):
        return "/1", json.loads(data)

    def dispatch(self, key, header, commands):
        uid = header["uid"]
        result = header
        for cmd in commands:
            name = cmd["functionName"]
            if name == "increment":
                session(uid)["userInfo"]["player"]["xp"] += 1
            if name == "write":
                session(cmd["params"][0])["world"]["plots"].append(1)
            if name == "WorldService.loadNeighborWorld":
                target = cmd["params"][0]
                require_neighbor(target)
                result = village(target)
                result["world"]["plots"].append(1)
            if name == "fail":
                raise ValueError("abort batch")
        return json.dumps(result).encode()


def command(name, *params):
    return {"sequence": 1, "functionName": name, "params": params}


class AdapterTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.farms = Farms(root / "saves", starter, starter(NPC))
        self.store = self.farms.store
        self.assets = Assets(root / "pack", "https://cdn.example.org/releases")
        self.app = Application(SECRET, self.farms, self.assets, TestRuntime())

    def post(self, headers, *commands):
        body = json.dumps([{"uid": BOB, "session_key": "fake", "USERID": BOB}, commands]).encode()
        return request(self.app, GATEWAY, headers, "POST", body, query="uid=" + BOB)

    def test_auth_before_routing_and_decoding(self):
        cases = [
            ({}, 401), (signed(slug="social-wars"), 403),
            (signed(timestamp=int(time.time()) - 301), 401),
            (signed(timestamp=int(time.time()) + 600), 401),
            (signed() | {"X-FA-Player-Id": BOB}, 401),
            (signed(friends=[BOB]) | {"X-FA-Friend-Ids": ""}, 401),
            (signed() | {"X-FA-Signature": "fake"}, 401),
            (signed() | {"X-FA-Session-Id": ""}, 401),
        ]
        with patch.object(self.app.runtime, "decode") as decode:
            for headers, expected in cases:
                self.assertEqual(self.post(headers, command("increment"))[0], expected)
            decode.assert_not_called()
        self.assertEqual(request(self.app, "/proxy")[0], 401)
        self.assertEqual(request(self.app, "/health", method="POST")[0], 401)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_missing_or_empty_signed_friend_csv_and_cookie_spoof(self):
        headers = signed()
        for _ in range(2):
            status, html = request(self.app, "/play.html", headers, query=f"USERID={BOB}&user_key={BOB}")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(html), [ALICE, [NPC]])
            headers.pop("X-FA-Friend-Ids", None)
        headers = signed(friends=[BOB])
        del headers["X-FA-Friend-Ids"]
        self.assertEqual(request(self.app, "/play.html", headers)[0], 401)
        self.assertIsNone(self.store.load_readonly(BOB))

    def test_amf_identity_and_associative_batch(self):
        status, data = self.post(signed(), command("increment"))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data), {"uid": ALICE})
        body = json.dumps([{"uid": BOB}, {"0": command("increment")}]).encode()
        self.assertEqual(request(self.app, GATEWAY, signed(), "POST", body)[0], 200)
        save = self.store.load_readonly(ALICE)
        self.assertEqual(save["userInfo"]["player"]["xp"], 2)
        self.assertEqual(save["flashHotParams"]["ZYNGA_USER_ID"], ALICE)
        self.assertIsNone(self.store.load_readonly(BOB))

    def test_malformed_and_oversize_batches(self):
        for body in (b"garbage", b"[]", b"[{},[]]", b"[{},[{}]]"):
            self.assertEqual(request(self.app, GATEWAY, signed(), "POST", body)[0], 400)
        self.assertEqual(request(self.app, GATEWAY, signed(), "POST", b"x" * (MAX_BODY + 1))[0], 413)
        self.assertIsNone(self.store.load_readonly(ALICE))

    def test_isolation_and_failed_batch_rollback(self):
        before = self.store.load_or_create(BOB)
        self.post(signed(), command("increment"))
        for name, expected in (("write", 403), ("fail", 400)):
            status, _ = self.post(signed(friends=[BOB]), command("increment"), command(name, BOB))
            self.assertEqual(status, expected)
        self.assertEqual(self.store.load_readonly(BOB), before)
        self.assertEqual(self.store.load_readonly(ALICE)["userInfo"]["player"]["xp"], 1)

    def test_explicit_reset_has_no_target_or_import(self):
        self.post(signed(), command("increment"))
        self.post(signed(BOB), command("increment"))
        before = self.store.load_readonly(BOB)
        confirm = signed() | {"X-Confirm-Reset": "farmville"}
        self.assertEqual(request(self.app, "/_fa/reset", signed(), "POST")[0], 403)
        self.assertEqual(request(self.app, "/_fa/reset", confirm, "POST", b"{}")[0], 403)
        self.assertEqual(request(self.app, "/_fa/reset", confirm, "POST", query="uid=" + BOB)[0], 204)
        self.assertEqual(self.store.load_readonly(ALICE), starter(ALICE))
        self.assertEqual(self.store.load_readonly(BOB), before)
        self.assertEqual(self.store.list_existing_player_ids(), [ALICE, BOB])

    def test_picker_import_and_traversal_disabled(self):
        for path in ("/", "/new.html", "/login.html", "/import", "/save/import", "/saves/" + BOB + ".save.json"):
            for method in ("GET", "POST"):
                self.assertEqual(request(self.app, path, signed(), method, b'{"UID":"fake"}')[0], 404)
        for uid in ("../alice", "..\\bob", "AcidCaos"):
            self.assertEqual(request(self.app, "/play.html", signed(uid))[0], 401)
            self.assertEqual(request(self.app, "/play.html", signed(friends=[uid]))[0], 401)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_projection_read_only_visits_and_revocation(self):
        before = self.store.load_or_create(BOB)
        self.store.load_or_create(CAROL)
        headers = signed(friends=[ALICE, BOB])
        status, page = request(self.app, "/play.html", headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(page), [ALICE, [NPC, BOB]])
        for uid in (BOB, NPC):
            status, data = self.post(headers, command("WorldService.loadNeighborWorld", uid))
            self.assertEqual(status, 200)
            self.assertNotIn("private", json.loads(data))
            self.assertNotIn("gold", json.loads(data)["userInfo"]["player"])
        self.assertEqual(self.store.load_readonly(BOB), before)
        self.assertEqual(self.farms.npc["world"]["plots"], [])
        for uid in (ALICE, CAROL, "../bob"):
            self.assertEqual(self.post(headers, command("WorldService.loadNeighborWorld", uid))[0], 403)
        self.assertEqual(self.post(signed(), command("WorldService.loadNeighborWorld", BOB))[0], 403)

    def test_unplayed_friend_is_not_created(self):
        _, page = request(self.app, "/play.html", signed(friends=[BOB]))
        self.assertEqual(json.loads(page), [ALICE, [NPC]])
        self.assertIsNone(self.store.load_readonly(BOB))

    def test_atomic_concurrent_batches_and_reciprocal_visits(self):
        for uid in (ALICE, BOB):
            self.store.load_or_create(uid)

        def update(i):
            owner, friend = (ALICE, BOB) if i % 2 else (BOB, ALICE)
            return self.post(signed(owner, [friend]), command("increment"),
                             command("WorldService.loadNeighborWorld", friend))[0]

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(list(pool.map(update, range(40))), [200] * 40)
        for uid in (ALICE, BOB):
            save = self.store.load_readonly(uid)
            self.assertEqual(save["userInfo"]["player"]["xp"], 20)
            self.assertEqual(save["world"]["plots"], [])
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))

    def test_failed_replace_preserves_last_save(self):
        before = self.store.load_or_create(ALICE)
        with patch("flash_arcade_adapter.storage.os.replace", side_effect=OSError):
            self.assertEqual(self.post(signed(), command("increment"))[0], 503)
        self.assertEqual(self.store.load_readonly(ALICE), before)

    @patch("adapter.assets.HTTPSConnection")
    def test_proxy_and_cdn_redirects(self, connect):
        for url in ("http://127.0.0.1", "http://169.254.169.254/", "https://api:4000",
                    "https://cdn.example.org.evil.test", "https://cdn.example.org"):
            self.assertEqual(request(self.app, "/proxy", signed(), query="url=" + url)[0], 403)
        for path in ("/assets/../saves/x", "/assets//evil.test", "/xml/../saves/x", "/assets/%2e%2e/x"):
            self.assertEqual(request(self.app, path, signed())[0], 403)
        connect.assert_not_called()
        response = connect.return_value.getresponse.return_value
        response.status = 302
        self.assertEqual(request(self.app, "/assets/a.png", signed(), query="url=http://internal")[0], 502)
        connect.assert_called_once_with("cdn.example.org", timeout=12)
        connect.return_value.request.assert_called_once_with("GET", "/releases/farmville/assets/a.png")
        response.status = 200
        response.read.return_value = b"object"
        self.assertEqual(request(self.app, "/assets/a.png", signed()), (200, b"object"))

    def test_health_and_mounted_preloader(self):
        self.assertEqual(request(self.app, "/health")[0], 503)
        for name in REQUIRED:
            path = self.assets.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"fixture")
        status, raw = request(self.app, "/health")
        self.assertEqual(status, 200)
        payload = json.loads(raw)
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["titleSlug"], "farmville")
        self.assertEqual(payload["emulator"]["pinnedCommit"], "2dc25ca")
        self.assertEqual(payload["checks"], {"storage": "ok", "assets": "ok"})
        self.assertIsNotNone(datetime.fromisoformat(payload["timestamp"]).tzinfo)
        url = "/embeds/Flash/v855097-855094/FV_Preloader.swf"
        self.assertEqual(request(self.app, url, signed()), (200, b"fixture"))
        with patch.object(self.store, "check_writable", return_value=False):
            status, data = request(self.app, "/health")
            self.assertEqual(status, 503)
            self.assertEqual(json.loads(data)["status"], "degraded")
        self.app.assets = Assets(self.assets.root, "http://bad")
        self.assertEqual(request(self.app, "/health")[0], 503)

    def test_asset_manifest_and_binary_exclusion(self):
        assets = json.loads((TITLE / "assets.manifest.json").read_bytes())["assets"]
        self.assertEqual(len({a["targetPath"] for a in assets if a["kind"] == "warc"}), 4)
        self.assertTrue(all(a["sourceUrl"].startswith("${FA_ASSET_CDN_BASE_URL}/farmville/") for a in assets))
        forbidden = (".swf", ".warc", ".warc.gz", ".exe", ".dll", ".apk", ".air", ".msi")
        self.assertFalse([p for p in TITLE.rglob("*") if p.name.lower().endswith(forbidden)])
