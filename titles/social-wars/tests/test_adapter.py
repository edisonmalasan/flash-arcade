import hashlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from html import unescape
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter.__main__ import load_movies
from adapter.game import Game
from adapter.http import Application, BASE, DYNAMIC, LOADER, STATIC
from flash_arcade_adapter import sign_gateway_headers

SECRET = "test-secret"
PUBLIC = "https://social-wars.play.example.org"
CDN = "https://cdn.example.org/assets"
INFO = DYNAMIC + "get_player_info.php"
COMMAND = DYNAMIC + "command.php"
BATCH = {
    "first_number": 1, "ts": 1, "tries": 0, "publishActions": False,
    "commands": [[0, "set_variables", [], [0, 0, 1, 0, 0, 0, 0, 0]]],
}


def signed(player="alice", friends=(), slug="social-wars", timestamp=None):
    return sign_gateway_headers(
        player_id=player, player_name="Player", player_role="Player",
        title_slug=slug, session_id="session", friend_ids=friends,
        timestamp=timestamp, secret=SECRET,
    )


def village(pid):
    return {
        "playerInfo": {"pid": pid, "pic": "", "name": pid, "cash": 5, "completed_tutorial": 0},
        "maps": [{"xp": 4, "level": 1, "gold": 5, "wood": 0, "oil": 0, "steel": 0,
                  "idCurrentMission": 7, "items": {"1": [1, 2, 3]}, "currentQuestVars": {"id": 4}}],
        "privateState": {"hidden": True, "mana": 0, "energy": 50, "goals": [[1, 2]]},
    }


class AdapterFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        villages = root / "villages"
        (villages / "quest").mkdir(parents=True)
        for name in ("initial", "100000030", "100000031", "Neutral", "quest/100000001"):
            (villages / (name + ".json")).write_text(json.dumps(village(Path(name).name)))

        def command(save, data):
            self.last_batch = data
            for index, _, _, resources in data["commands"]:
                save["maps"][index]["gold"] += resources[2]

        self.game = Game(root, command=command, reset_stuff=lambda save: None,
                         migrate=lambda save: None, config=lambda: {"items": []})
        self.store = self.game.store
        self.app = Application(self.game, SECRET, PUBLIC, CDN, {LOADER: b"loader", BASE: b"base"})

    def request(self, path, headers=None, *, method="GET", query=None, form=None, data=None):
        env = {
            "REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": urlencode(query or {}),
            "HTTP_COOKIE": "USERID=bravo; session_id=bravo; session=bravo; fa_title_session=bravo",
        }
        for key, value in (signed() if headers is None else headers).items():
            env["HTTP_" + key.upper().replace("-", "_")] = value
        if form is not None or data is not None:
            env["REQUEST_METHOD"] = "POST"
            if data is not None:
                env["CONTENT_TYPE"] = "application/json"
                body = json.dumps(data).encode()
            else:
                env["CONTENT_TYPE"] = "application/x-www-form-urlencoded"
                body = urlencode(form).encode()
            env["CONTENT_LENGTH"] = str(len(body))
            env["wsgi.input"] = io.BytesIO(body)
        response = []
        raw = b"".join(self.app(env, lambda status, headers: response.append((status, dict(headers)))))
        status, headers = response[0]
        return int(status[:3]), json.loads(raw) if headers["Content-Type"] == "application/json" else raw


class AdapterTests(AdapterFixture):
    def test_gateway_required_before_routing(self):
        for path in ("/", "/play.html", STATIC + LOADER, INFO, COMMAND, "/_fa/reset",
                     DYNAMIC + "get_game_config.php", DYNAMIC + "track_game_status.php"):
            with self.subTest(path=path):
                self.assertEqual(self.request(path, {})[0], 401)
        for key in signed():
            headers = signed()
            del headers[key]
            self.assertEqual(self.request(INFO, headers, form={})[0], 401, key)
        for headers, expected in [
            (signed(timestamp=int(time.time()) - 301), 401),
            (signed(slug="social-empires"), 403),
            (signed() | {"X-FA-Player-Id": "bravo"}, 401),
            (signed() | {"X-FA-Friend-Ids": "bravo"}, 401),
            (signed() | {"X-FA-Signature": "a" * 64}, 401),
        ]:
            self.assertEqual(self.request(COMMAND, headers, form={})[0], expected)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_spoofed_identity_ignored_in_form_query_json_and_cookies(self):
        self.store.load_or_create("bravo")
        spoof = {"USERID": "bravo", "user_key": "123456789", "fb_sig_user": "bravo",
                 "uId": "bravo", "session_id": "bravo"}
        batch = BATCH | spoof | {"commands": [[0, "set_variables", [spoof], [0, 0, 1]]]}
        form = spoof | {"data": "a" * 64 + ";" + json.dumps(batch)}
        self.assertEqual(self.request(COMMAND, query=spoof, form=form)[0], 200)
        self.assertEqual(self.request(COMMAND, data=spoof | {"data": batch})[0], 200)
        for key in ("USERID", "user_key", "fb_sig_user"):
            self.assertEqual(self.last_batch[key], "alice")
        self.assertEqual(self.last_batch["commands"][0][2], [{}])
        status, info = self.request(INFO, query=spoof, form=spoof)
        self.assertEqual(status, 200)
        self.assertEqual(info["playerInfo"]["pid"], "alice")
        self.assertEqual(info["map"]["gold"], 7)
        self.assertEqual(self.store.load_readonly("bravo")["maps"][0]["gold"], 5)

    def test_concurrent_batches_are_atomic_and_rollback_on_failure(self):
        self.store.load_or_create("alice")
        with patch("flash_arcade_adapter.storage.os.replace", wraps=os.replace) as replace:
            with ThreadPoolExecutor(max_workers=8) as pool:
                statuses = list(pool.map(lambda _: self.request(COMMAND, data={"data": BATCH})[0],
                                         range(40)))
            self.assertEqual(statuses, [200] * 40)
            self.assertEqual(replace.call_count, 40)
            for call in replace.call_args_list:
                source, target = call.args
                self.assertEqual(source, target.with_suffix(".json.tmp"))
                self.assertEqual(target.name, "alice.save.json")
        broken = BATCH | {"commands": BATCH["commands"] + [[99, "bad", [], []]]}
        self.assertEqual(self.request(COMMAND, data={"data": broken})[0], 400)
        path = self.store.saves_dir / "alice.save.json"
        self.assertEqual(json.loads(path.read_bytes())["maps"][0]["gold"], 45)
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))

    def test_reset_is_explicit_and_picker_and_imports_are_disabled(self):
        self.request(COMMAND, data={"data": BATCH})
        self.request(COMMAND, signed("bravo"), data={"data": BATCH})
        for path in ("/", "/new.html", "/login.html", "/import", "/saves/bravo.save.json",
                     DYNAMIC + "import.php", DYNAMIC + "upload.php"):
            self.assertEqual(self.request(path)[0], 404)
            self.assertEqual(self.request(path, data=village("bravo"))[0], 404)
        self.assertEqual(self.request("/_fa/reset")[0], 404)
        self.assertEqual(self.request("/_fa/reset", form={})[0], 403)
        self.assertEqual(self.store.load_readonly("alice")["maps"][0]["gold"], 6)
        confirmed = signed() | {"X-Confirm-Reset": "social-wars"}
        self.assertEqual(self.request("/_fa/reset", confirmed, form={"USERID": "bravo"})[0], 200)
        self.assertEqual(self.store.load_readonly("alice")["maps"][0]["gold"], 5)
        self.assertEqual(self.store.load_readonly("bravo")["maps"][0]["gold"], 6)
        self.assertEqual(self.store.list_existing_player_ids(), ["alice", "bravo"])

    def test_friend_projection_and_direct_visit_permissions(self):
        for pid in ("bravo", "stranger", "100000099"):
            self.store.load_or_create(pid)
        headers = signed(friends=["alice", "bravo", "absent"])
        with patch.object(self.store, "load_readonly", wraps=self.store.load_readonly) as read:
            status, info = self.request(INFO, headers, form={})
            self.assertEqual(status, 200)
            self.assertEqual({call.args[0] for call in read.call_args_list}, {"bravo", "absent"})
        self.assertEqual([n["pid"] for n in info["neighbors"]], ["Neutral", "bravo"])
        status, visit = self.request(INFO, headers, form={"user": "bravo"})
        self.assertEqual(status, 200)
        self.assertEqual(visit["privateState"], {})
        self.assertEqual(self.request(INFO, form={"user": "bravo"})[0], 404)
        for pid in ("stranger", "absent", "100000099", "../stranger"):
            self.assertEqual(self.request(INFO, headers, form={"user": pid})[0], 404)
        self.assertIsNone(self.store.load_readonly("absent"))

    def test_general_mike_quest_and_static_villages(self):
        for pid in ("100000030", "100000031", "100000001", "Neutral"):
            status, info = self.request(INFO, form={"user": pid, "map": 0})
            self.assertEqual(status, 200)
            expected = "100000030" if pid == "100000031" else pid
            self.assertEqual(info["playerInfo"]["pid"], expected)
            self.assertTrue(info["privateState"]["hidden"])
        self.assertEqual(self.request(INFO, form={"user": "100000001", "map": -1})[0], 404)
        self.assertEqual(self.store.list_existing_player_ids(), [])

    def test_desktop_flashvars_and_filtered_friends(self):
        self.store.load_or_create("bravo")
        self.store.load_or_create("stranger")
        status, raw = self.request("/play.html", signed(friends=["bravo"]),
                                   query={"USERID": "stranger", "user_key": "123456789"})
        self.assertEqual(status, 200)
        page = unescape(raw.decode())
        self.assertNotIn("stranger", page)
        self.assertNotIn("123456789", page)
        self.assertIn(PUBLIC + STATIC + LOADER + "?swftoload=" + PUBLIC + STATIC + BASE, page)
        values = parse_qs(page.split('flashvars="')[1].split('"')[0])
        self.assertEqual(values["fb_sig_user"], ["alice"])
        self.assertEqual(values["user_key"], ["alice"])
        self.assertEqual(values["staticUrl"], [CDN + "/social-wars/"])
        self.assertEqual(values["dynamicUrl"], [PUBLIC + DYNAMIC])
        friends = json.loads(values["friendsInfo"][0])
        self.assertEqual([f["uid"] for f in friends], ["Neutral", "bravo"])
        self.assertEqual(self.request(STATIC + LOADER), (200, b"loader"))

    def test_internal_health_storage_ok_and_degraded(self):
        for writable, code in ((True, 200), (False, 503)):
            if not writable:
                self.store.saves_dir.rmdir()
            status, body = self.request("/health", {})
            self.assertEqual(status, code)
            self.assertEqual(body["status"], "ok" if writable else "degraded")
            self.assertEqual(body["titleSlug"], "social-wars")
            self.assertEqual(body["emulator"], {"pinnedCommit": "c3fceeb",
                             "repo": "https://github.com/AcidCaos/socialwarriors"})
            self.assertEqual(body["checks"], {"storage": "ok" if writable else "error",
                                              "assets": "ok"})
            self.assertIsNotNone(datetime.fromisoformat(body["timestamp"]).tzinfo)

    def test_missing_entry_movie_degrades_health(self):
        del self.app.movies[BASE]
        status, body = self.request("/health", {})
        self.assertEqual(status, 503)
        self.assertEqual(body["status"], "degraded")
        self.assertEqual(body["checks"], {"storage": "ok", "assets": "error"})

    def test_external_assets_and_checksum_enforcement(self):
        forbidden = (".swf", ".warc", ".warc.gz", ".exe", ".dll", ".msi", ".apk", ".air")
        self.assertFalse([p for p in TITLE.rglob("*") if p.name.lower().endswith(forbidden)])
        manifest = json.loads((TITLE / "assets.manifest.json").read_bytes())
        self.assertEqual(manifest["titleSlug"], "social-wars")
        items = manifest["assets"]
        self.assertEqual({i["targetPath"] for i in items if i["kind"] == "swf"}, {LOADER, BASE})
        self.assertTrue(any(i["kind"] == "data-pack" for i in items))
        for item in items:
            self.assertEqual(item["sourceUrl"], "${FA_ASSET_CDN_BASE_URL}/social-wars/" + item["targetPath"])
            item["sha256"] = hashlib.sha256(b"fixture").hexdigest()
        with patch("adapter.__main__.urlopen", side_effect=lambda *a, **kw: io.BytesIO(b"fixture")):
            self.assertEqual(load_movies(CDN, manifest), {LOADER: b"fixture", BASE: b"fixture"})
            items[0]["sha256"] = "0" * 64
            with self.assertRaises(ValueError):
                load_movies(CDN, manifest)
