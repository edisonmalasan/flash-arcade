import json
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from html import unescape
from io import BytesIO
from pathlib import Path
from struct import Struct
from threading import Barrier
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs
from xml.etree import ElementTree as ET

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter.game import Game, current_profile, playfish_uid
from adapter.storage import BinaryStore
from adapter.web import Adapter
from flash_arcade_adapter import sign_gateway_headers
from prepare_manifests import prepare

ALICE = "104513e8-ecf3-4bb9-ae27-a9bd61b108f5"
BOB = "2ac3d199-5d0a-4d51-b266-e22d1289e593"
ORIGIN = "https://pet-society.play.example.org"
CDN = "https://cdn.example.org/arcade"
SECRET = "test-secret"


def signed(player=ALICE, friends=(), slug="pet-society", session="gateway-cookie", timestamp=None):
    return sign_gateway_headers(player_id=player, player_name="Test", player_role="Player",
                                title_slug=slug, session_id=session, friend_ids=friends,
                                timestamp=timestamp, secret=SECRET)


# A minimal binary codec for offline tests. native_smoke.py exercises the pinned codec.
RECORD = Struct(">II2B")
SEED = RECORD.pack(0, 10, 7, 8)


class Profile:
    def load_bytes(self, data):
        uid, self.cash, *friends = RECORD.unpack(data)
        self.user = SimpleNamespace(id=uid)
        self.friends = [SimpleNamespace(id=uid) for uid in friends]

    def serialize(self):
        ids = [npc.id for npc in self.friends]
        return RECORD.pack(self.user.id, self.cash, *ids, *([0] * (2 - len(ids))))


class Stream(BytesIO):
    def readUint8(self):
        return self.read(1)[0]

    def readString(self):
        return self.read(self.readUint8()).decode()


def handle(message, stream, context):
    profile = current_profile.get()
    if message == 1:
        return context["session_id"].encode()
    if message == 19:
        return bytes(npc.id for npc in profile.friends)
    if message == 23:
        profile.cash += stream.readUint8()
    return profile.serialize()


def packet(message, payload=b""):
    return bytes([0, message]) + b"\x06forged" + payload


class AdapterTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "saves"
        self.store = BinaryStore(self.root)
        self.game = Game(self.store, SEED, Profile, lambda network, name, uid: uid, Stream, handle)
        self.app = Adapter(self.game, SECRET, ORIGIN, CDN + "/", b"test loader")

    def path(self, player):
        return self.root / player / "profile.pet"

    def post(self, headers, body, path="/api"):
        return self.app.dispatch("POST", path, headers, lambda: body)

    def rpc(self, player, message, payload=b""):
        headers = signed(player, [ALICE, BOB])
        headers["Cookie"] = "facebook_user_id=123; pf_session_id=stolen"
        reply, status, content = self.post(headers, packet(message, payload))
        self.assertEqual(status, 200)
        self.assertEqual(content["Content-Type"], "application/octet-stream")
        self.assertEqual(reply[:2], bytes([0, message]))
        return reply[2:]

    def index(self, headers):
        html, status = self.app.dispatch("GET", "/index.html", headers, None)
        self.assertEqual(status, 200)
        for forbidden in ("localhost:8881", "100002618463689", "gateway-cookie"):
            self.assertNotIn(forbidden, html)
        self.assertIn('src="/loader.swf"', html)
        return parse_qs(unescape(html.split('flashvars="')[1].split('"')[0]))

    def test_rejects_unverified_requests_before_reading_body(self):
        bad = [
            ({}, 401),
            (signed(timestamp=int(time.time()) - 301), 401),
            (signed(timestamp=int(time.time()) + 600), 401),
            (signed(slug="social-wars"), 403),
            ({**signed(), "X-FA-Player-Id": BOB}, 401),
            ({**signed(), "X-FA-Session-Id": "forged"}, 401),
            ({**signed(), "X-FA-Signature": "0" * 64}, 401),
            ({**signed(ALICE, [BOB]), "X-FA-Friend-Ids": ""}, 401),
        ]
        for headers, status in bad:
            read = Mock()
            self.assertEqual(self.app.dispatch("POST", "/api", headers, read)[1], status)
            self.assertEqual(self.app.dispatch("GET", "/loader.swf", headers, None)[1], status)
            read.assert_not_called()
        self.assertFalse(self.root.exists())

    def test_flashvars_and_init_follow_verified_identity_and_session(self):
        headers = signed()
        first = self.index(headers)
        del headers["X-FA-Friend-Ids"]
        self.assertEqual(first, self.index(headers))
        second = self.index(signed(session="next"))
        self.assertEqual(first["facebook_user_id"], second["facebook_user_id"])
        self.assertNotEqual(first["facebook_user_id"], self.index(signed(BOB))["facebook_user_id"])
        self.assertEqual(first["facebook_user_id"], [str(playfish_uid(ALICE))])
        self.assertNotEqual(first["pf_session_id"], second["pf_session_id"])
        self.assertEqual(first["pf_url"], [ORIGIN + "/api"])
        self.assertEqual(first["pf_manifest_url"], [CDN + "/pet-society/res/iEZxrLoUmL"])
        init = self.rpc(ALICE, 1, b"facebook_user_id=42&pf_session_id=forged")
        self.assertEqual([init.decode()], first["pf_session_id"])
        self.assertNotEqual(init, b"forged")

    def test_binary_target_spoofing_isolation_and_confirmed_reset(self):
        bob = self.rpc(BOB, 23, b"\x0a")
        alice = self.rpc(ALICE, 23, b"\x01" + BOB.encode())
        self.assertEqual(RECORD.unpack(alice), (playfish_uid(ALICE), 11, 7, 8))
        self.assertEqual(self.rpc(ALICE, 20, BOB.encode()), alice)
        self.assertEqual(self.path(BOB).read_bytes(), bob)
        self.assertEqual(self.post(signed(), b"", "/_fa/reset")[1], 403)
        self.assertEqual(self.path(ALICE).read_bytes(), alice)
        headers = {**signed(), "X-Confirm-Reset": "pet-society"}
        self.assertEqual(self.post(headers, bob, "/_fa/reset")[1], 200)
        self.assertEqual(self.path(ALICE).read_bytes(), RECORD.pack(playfish_uid(ALICE), 10, 7, 8))
        self.assertEqual(self.path(BOB).read_bytes(), bob)
        self.assertEqual(len(list(self.root.rglob("*.pet"))), 2)

    def test_neighbors_are_only_local_seed_npcs(self):
        self.rpc(BOB, 23, b"\x04")
        self.assertEqual(self.rpc(ALICE, 19, BOB.encode()), bytes([7, 8]))
        # Even an unexpected extra ID in a server-side save is not projected.
        self.path(ALICE).write_bytes(RECORD.pack(0, 10, 7, 99))
        self.assertEqual(self.rpc(ALICE, 19), bytes([7]))

    def test_parallel_transactions_do_not_lose_updates(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            replies = list(pool.map(lambda _: self.rpc(ALICE, 23, b"\x01"), range(40)))
        self.assertEqual(sorted(RECORD.unpack(r)[1] for r in replies), list(range(11, 51)))
        self.assertEqual(RECORD.unpack(self.path(ALICE).read_bytes())[1], 50)
        self.assertFalse(list(self.root.rglob("*.tmp")))

    def test_players_can_dispatch_simultaneously(self):
        barrier = Barrier(2, timeout=5)

        def overlap(*args):
            barrier.wait()
            return handle(*args)

        self.game.handle_message = overlap
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(self.rpc, ALICE, 23, b"\x01")
            b = pool.submit(self.rpc, BOB, 23, b"\x03")
            self.assertEqual(RECORD.unpack(a.result())[:2], (playfish_uid(ALICE), 11))
            self.assertEqual(RECORD.unpack(b.result())[:2], (playfish_uid(BOB), 13))

    def test_failed_rpc_or_replace_preserves_previous_bytes(self):
        original = self.rpc(ALICE, 20)
        with patch("adapter.storage.os.replace", side_effect=OSError):
            with self.assertRaises(OSError):
                self.rpc(ALICE, 23, b"\x04")
        self.assertEqual(self.post(signed(), packet(23))[1], 400)
        self.assertIsNone(current_profile.get(None))
        self.assertEqual(self.path(ALICE).read_bytes(), original)
        self.assertFalse(list(self.root.rglob("*.tmp")))

    def test_unsafe_paths_are_rejected(self):
        for bad in ("../" + BOB, "..\\" + BOB, "C:/saves", ALICE.upper(), ALICE + "\n"):
            with self.assertRaises(ValueError):
                self.game.reset(bad)
            self.assertEqual(self.post(signed(bad), packet(20))[1], 401)
        self.assertFalse(self.root.exists())

    def test_no_save_upload_import_export_or_picker(self):
        for path in ("/new.html", "/profile.pet", "/upload", "/import", "/static/index.html",
                     "/saves/" + BOB + "/profile.pet"):
            self.assertEqual(self.post(signed(), SEED, path)[1], 404)
            self.assertEqual(self.app.dispatch("GET", path, signed(), None)[1], 404)
        for mime in ("multipart/form-data", "application/json", "application/x-www-form-urlencoded"):
            self.assertEqual(self.post({**signed(), "Content-Type": mime}, SEED)[1], 415)
        self.assertFalse(self.root.exists())

    def test_health_ok_and_unwritable_store(self):
        for status, code, storage in (("ok", 200, "ok"), ("degraded", 503, "error")):
            data, actual = self.app.dispatch("GET", "/health", {}, None)
            self.assertEqual((actual, data["status"]), (code, status))
            self.assertEqual(data["checks"]["storage"], storage)
            self.assertEqual(data["titleSlug"], "pet-society")
            self.assertEqual(data["emulator"], {
                "repo": "https://github.com/DexterX12/mascotsociety", "pinnedCommit": "1c6de79",
            })
            self.assertIsNotNone(datetime.fromisoformat(data["timestamp"]).tzinfo)
            if code == 200:
                self.root.rmdir()
                self.root.write_bytes(b"not a directory")

    def test_manifest_rewrite_and_nested_length(self):
        source = self.root.parent
        for filename, folder in (("iEZxrLoUmL", "res"), ("sdUOjb0FwR", "assets")):
            (source / filename).write_text(
                f'<config><paths><path src="http://localhost:8881/{folder}/"/></paths>'
                '<resource src="sdUOjb0FwR" length="1"/></config>'
            )
        with patch("builtins.print"):
            prepare(source, self.root, CDN)
        config = self.root / "sdUOjb0FwR"
        manifest = ET.parse(self.root / "iEZxrLoUmL")
        self.assertEqual(manifest.find("resource").get("length"), str(config.stat().st_size))
        for xml, folder in ((manifest, "res"), (ET.parse(config), "assets")):
            self.assertEqual(xml.find("paths/path").get("src"), f"{CDN}/pet-society/{folder}/")

    def test_production_route_seeds_empty_friends_before_auth(self):
        snippet = (TITLE / "Caddyfile.snippet").read_text()
        directives = [line.strip() for line in snippet.splitlines()
                      if line.strip() and not line.strip().startswith("#")]
        start = directives.index("handle {")
        self.assertEqual(directives[start:start + 5], [
            "handle {", "route {", "request_header -X-FA-*",
            'request_header X-FA-Friend-Ids ""', "forward_auth api:4000 {",
        ])
        self.assertIn("handle_path /_fa/ruffle/* {", directives)
        self.assertIn("header_up -Cookie", directives)
        self.assertIn("header_up -Authorization", directives)

    def test_external_assets_only(self):
        manifest = json.loads((TITLE / "assets.manifest.json").read_text())
        paths = {item["targetPath"] for item in manifest["assets"]}
        self.assertTrue({"static/loader.swf", "static/res/", "static/res/iEZxrLoUmL",
                         "static/assets/", "static/assets/YMtWIOks1W", "static/assets/A5Ktfpl8gu",
                         "static/assets/nioCoUxmRd"} <= paths)
        for asset in manifest["assets"]:
            self.assertTrue(asset["sourceUrl"].startswith("${FA_ASSET_CDN_BASE_URL}/pet-society/"))
        forbidden = (".swf", ".warc", ".warc.gz", ".exe", ".dll", ".msi", ".apk", ".air", ".pet")
        self.assertFalse([p for p in TITLE.rglob("*") if p.name.lower().endswith(forbidden)])

    @unittest.skipUnless(shutil.which("node"), "Node is needed to execute the play page script")
    def test_ruffle_settings_and_bounded_ready_observer(self):
        html, status = self.app.dispatch("GET", "/index.html", signed(), None)
        self.assertEqual(status, 200)
        subprocess.run(["node", TITLE / "tests/play.cjs"], input=html.encode(), check=True)

    def test_waitress_pool_for_container_and_local_entry_point(self):
        waitress = Mock()
        mascotsociety = ModuleType("mascotsociety")
        mascotsociety.__file__ = str(self.root / "mascotsociety/__init__.py")
        mascotsociety.Profile = Profile
        mascotsociety.database_handler = Mock()
        handling = ModuleType("mascotsociety.handling")
        handler = ModuleType("mascotsociety.handling.handler")
        handler.handle_message = handle
        utils = ModuleType("mascotsociety.utils")
        datastream = ModuleType("mascotsociety.utils.datastream")
        ids = ModuleType("mascotsociety.utils.datastream.input_data_stream")
        ids.InputDataStream = Stream
        share = ModuleType("mascotsociety.utils.share")
        share.NetworkUid = lambda network, name, uid: uid
        stubs = {
            "waitress": waitress,
            "mascotsociety": mascotsociety,
            "mascotsociety.handling": handling,
            "mascotsociety.handling.handler": handler,
            "mascotsociety.utils": utils,
            "mascotsociety.utils.datastream": datastream,
            "mascotsociety.utils.datastream.input_data_stream": ids,
            "mascotsociety.utils.share": share,
        }
        with patch.dict(sys.modules, stubs):
            import adapter.__main__ as entry
            import run_local
            self.assertEqual(entry.THREADS, 16)
            with patch.object(entry, "serve") as serve_mock, \
                    patch.object(entry, "create_app", return_value=object()):
                entry.main()
                self.assertEqual(serve_mock.call_args.kwargs["threads"], 16)
            with patch.dict("os.environ", {"PORT": "5055"}, clear=True), \
                    patch.object(entry, "create_app", return_value=object()), \
                    patch("builtins.print"):
                run_local.serve_local(self.root)
            self.assertEqual(waitress.serve.call_args.kwargs["threads"], 16)
