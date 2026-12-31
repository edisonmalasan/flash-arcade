import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

from support import ALICE, BOB, SECRET, TITLE, grant, grant_body, grant_headers, request, signed
from adapter.farms import Farms, NPC, RECEIPTS, session
from adapter.grants import CONFIG, LIMITS
from adapter.http import Application, GATEWAY


def starter(uid):
    return {
        "userInfo": {
            "player": {
                "userId": uid, "gold": 200, "cash": 5, "energy": 45, "energyMax": 50,
                "energyManager": {"turboChargers": 0}, "xp": 17, "storageData": {"-2": {"SB": [2, [], []]}},
                "actionCounts": {"tutorialProgress": 2}, "seenFlags": {"ftue_complete": False},
            },
            "is_new": True, "firstDay": True,
        },
        "world": {"objectsArray": [{"id": 12, "className": "Plot", "state": "grown", "tempId": 7}]},
        "flashHotParams": {"ZYNGA_USER_ID": uid},
        "questState": {"active": {"test": {"progress": [1]}}, "completed": ["intro"]},
        "craftingState": {"craftingItems": []},
    }


class Gameplay:
    def decode(self, raw):
        return "/1", json.loads(raw)

    def dispatch(self, key, header, commands):
        farm = session(header["uid"])
        farm["userInfo"]["player"]["gold"] += 3
        return json.dumps(farm).encode()


class GrantTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.restart()
        self.store.load_or_create(ALICE)
        self.path = self.root / f"{ALICE}.save.json"

    def restart(self):
        farms = Farms(self.root, starter, starter(NPC))
        self.store = farms.store
        self.app = Application(SECRET, farms, None, Gameplay())

    def gameplay(self):
        commands = [{"sequence": 1, "functionName": "harvest", "params": []}]
        body = json.dumps([{"uid": BOB}, commands]).encode()
        status, data = request(self.app, GATEWAY, signed(), "POST", body)
        self.assertEqual(status, 200)
        self.assertNotIn(RECEIPTS, json.loads(data))

    def test_additive_grants_change_only_their_native_counter_and_private_receipt(self):
        self.assertEqual(set(LIMITS), {"gold", "cash", "fuel", "turbo_chargers", "level"})
        neighbor = self.store.load_or_create(BOB)
        for key, field in (("gold", "gold"), ("cash", "cash"), ("fuel", "energy"),
                           ("turbo_chargers", "turboChargers")):
            with self.subTest(key=key):
                expected = self.store.load_readonly(ALICE)
                owner = expected["userInfo"]["player"]
                counter = owner["energyManager"] if key == "turbo_chargers" else owner
                before = counter[field]
                counter[field] += 2
                body = grant_body(key, 2)
                status, reply = grant(self.app, body)
                self.assertEqual(status, 200)
                self.assertTrue(reply["ok"])
                self.assertFalse(reply["idempotentReplay"])
                self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (before, before + 2))
                self.assertEqual(reply["amountApplied"], 2)
                for name in ("grantId", "titleSlug", "targetPlayerId", "resourceKey", "itemId", "characterId"):
                    self.assertEqual(reply[name], body[name])
                saved = self.store.load_readonly(ALICE)
                del saved[RECEIPTS][body["grantId"]]
                expected.setdefault(RECEIPTS, {})
                self.assertEqual(saved, expected)
        self.assertEqual(self.store.load_readonly(BOB), neighbor)

    def test_level_sets_exact_xp_without_rewards_and_replays_after_downgrade(self):
        spec = LIMITS["level"]
        self.assertEqual((spec["mode"], spec["minAmount"], spec["maxAmount"], spec["maxTotalBalance"]),
                         ("set", 1, 100, 100))
        self.assertIn("xp", CONFIG["excludedFields"])
        self.assertNotIn("level", CONFIG["excludedFields"])
        # The fixture's 17 XP is partway through level 2.
        upgrade = grant_body("level", 100)
        for body, old, xp in ((upgrade, 2, 1387500), (grant_body("level", 50), 100, 233000),
                              (grant_body("level", 1), 50, 0)):
            expected = self.store.load_readonly(ALICE)
            expected["userInfo"]["player"]["xp"] = xp
            status, reply = grant(self.app, body)
            self.assertEqual(status, 200)
            self.assertFalse(reply["idempotentReplay"])
            self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (old, body["amount"]))
            saved = self.store.load_readonly(ALICE)
            receipt = saved[RECEIPTS].pop(body["grantId"])
            self.assertEqual((receipt["before"], receipt["after"]), (old, body["amount"]))
            expected.setdefault(RECEIPTS, {})
            self.assertEqual(saved, expected)

        self.restart()
        with patch.object(self.store, "_atomic_write", side_effect=AssertionError("Replay wrote save")):
            status, reply = grant(self.app, upgrade)
            self.assertEqual(status, 200)
            self.assertTrue(reply["idempotentReplay"])
            self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (2, 100))
            self.assertEqual(grant(self.app, upgrade | {"amount": 99})[1]["code"], "GRANT_ID_CONFLICT")
            self.assertEqual(grant(self.app, upgrade | {"resourceKey": "gold"})[1]["code"], "GRANT_ID_CONFLICT")

    def test_level_keeps_an_existing_level_field_in_sync_and_rolls_back_on_failure(self):
        self.store.mutate(ALICE, lambda save: save["userInfo"]["player"].update(level=2))
        before = self.path.read_bytes()
        body = grant_body("level", 3)
        with patch("flash_arcade_adapter.storage.os.replace", side_effect=OSError):
            self.assertEqual(grant(self.app, body)[0], 503)
        self.assertEqual(self.path.read_bytes(), before)
        status, reply = grant(self.app, body)
        self.assertEqual(status, 200)
        self.assertFalse(reply["idempotentReplay"])
        player = self.store.load_readonly(ALICE)["userInfo"]["player"]
        self.assertEqual((player["level"], player["xp"]), (3, 30))

    def test_level_rejects_corrupt_progress_without_writing(self):
        for field, invalid in (("xp", (None, -1, True, "17", 17.5, 2**31)),
                               ("level", (None, 0, True, "2", 2.5, 3, 101))):
            for value in invalid:
                with self.subTest(field=field, value=value):
                    farm = starter(ALICE)
                    farm["userInfo"]["player"][field] = value
                    self.path.write_text(json.dumps(farm))
                    before = self.path.read_bytes()
                    status, reply = grant(self.app, grant_body("level", 10))
                    self.assertEqual((status, reply["code"]), (409, "INVALID_GAME_SAVE"))
                    self.assertEqual(self.path.read_bytes(), before)

    def test_replay_after_gameplay_restart_and_reset(self):
        body = grant_body(amount=25)
        self.assertEqual(grant(self.app, body)[0], 200)
        self.gameplay()
        for reset in (False, True):
            if reset:
                headers = signed() | {"X-Confirm-Reset": "farmville"}
                self.assertEqual(request(self.app, "/_fa/reset", headers, "POST")[0], 204)
            self.restart()
            original = self.path.read_bytes()
            with patch.object(self.store, "_atomic_write", side_effect=AssertionError("Replay wrote save")):
                status, reply = grant(self.app, body)
            self.assertEqual(status, 200)
            self.assertTrue(reply["idempotentReplay"])
            self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (200, 225))
            self.assertEqual(self.path.read_bytes(), original)
            self.assertEqual(self.store.load_readonly(ALICE)["userInfo"]["player"]["gold"], 200 if reset else 228)

    def test_reused_id_cannot_change_operation(self):
        body = grant_body()
        grant(self.app, body)
        before = self.path.read_bytes()
        for changes in ({"resourceKey": "cash"}, {"amount": 2}, {"adminPlayerId": BOB}):
            status, reply = grant(self.app, body | changes)
            self.assertEqual((status, reply["code"]), (409, "GRANT_ID_CONFLICT"))
        self.assertEqual(self.path.read_bytes(), before)

    @patch("time.time", return_value=1_800_000_000)
    def test_signed_admin_boundary(self, _clock):
        before = self.path.read_bytes()
        body = grant_body()
        headers = grant_headers(body)
        for invalid in ({}, signed(), headers | {"X-FA-Signature": "forged"},
                        grant_headers(body, int(time.time()) - 301), grant_headers(body, int(time.time()) + 301)):
            self.assertEqual(grant(self.app, body, invalid)[0], 401)
        for field, value in (("grantId", BOB), ("adminPlayerId", BOB), ("targetPlayerId", BOB),
                             ("resourceKey", "cash"), ("amount", 2), ("itemId", "foo"), ("characterId", "foo")):
            self.assertEqual(grant(self.app, body | {field: value}, headers)[0], 401)
        self.assertEqual(grant(self.app, body | {"titleSlug": "social-wars"})[0], 403)
        self.assertEqual(grant(self.app, body | {"titleSlug": "social-wars"}, headers)[0], 403)
        self.assertEqual(self.path.read_bytes(), before)

    def test_undeclared_resources_selectors_and_invalid_requests(self):
        before = self.path.read_bytes()
        for key in [*CONFIG["excludedFields"], "unlisted", "player.gold", "energy"]:
            status, reply = grant(self.app, grant_body(key))
            self.assertEqual((status, reply["code"]), (400, "UNKNOWN_RESOURCE"))
        for changes in ({"itemId": "42"}, {"characterId": "1"}, {"reason": "  "}, {"reason": "x" * 281},
                        {"targetPlayerId": "../escape"}, {"grantId": "abc"}, {"adminPlayerId": "abc"},
                        {"world": {}}, {"amount": True}, {"amount": "1"}, {"amount": 1.5}):
            self.assertEqual(grant(self.app, grant_body(**changes))[0], 400)
        for raw in (b"{}", b"[]", b"{", b"x" * 16385):
            status, reply = request(self.app, CONFIG["endpoint"], {}, "POST", raw, content_type="application/json")
            self.assertIn(status, (400, 401))
            self.assertFalse(json.loads(reply)["ok"])
        self.assertEqual(self.path.read_bytes(), before)

    def test_amount_bounds_and_balance_caps(self):
        for key, spec in LIMITS.items():
            for amount in (-1, 0, spec["maxAmount"] + 1, 2**31):
                before = self.path.read_bytes()
                status, reply = grant(self.app, grant_body(key, amount))
                self.assertEqual((status, reply["code"]), (400, "AMOUNT_OUT_OF_BOUNDS"))
                self.assertEqual(self.path.read_bytes(), before)
            if spec.get("mode") == "set":
                continue
            farm = starter(ALICE)
            owner = farm["userInfo"]["player"]
            counter = owner["energyManager"] if key == "turbo_chargers" else owner
            field = {"fuel": "energy", "turbo_chargers": "turboChargers"}.get(key, key)
            counter[field] = spec["maxTotalBalance"] - spec["maxAmount"]
            self.path.write_text(json.dumps(farm))
            self.assertEqual(grant(self.app, grant_body(key, spec["maxAmount"]))[0], 200)
            before = self.path.read_bytes()
            status, reply = grant(self.app, grant_body(key))
            self.assertEqual((status, reply["code"]), (409, "BALANCE_CAP_EXCEEDED"))
            self.assertEqual(self.path.read_bytes(), before)
        farm = starter(ALICE)
        farm["userInfo"]["player"]["energyMax"] = 46
        self.path.write_text(json.dumps(farm))
        self.assertEqual(grant(self.app, grant_body("fuel", 2))[0], 409)

    def test_missing_and_invalid_saves_stay_untouched(self):
        status, reply = grant(self.app, grant_body(targetPlayerId=BOB))
        self.assertEqual((status, reply["code"]), (404, "GAME_SAVE_NOT_FOUND"))
        self.assertIsNone(self.store.load_readonly(BOB))
        invalid = [b"{", b"null", b"{}", json.dumps(starter(BOB)).encode()]
        for value in (-1, True, 1.5, "100", 2**31):
            farm = starter(ALICE)
            farm["userInfo"]["player"]["gold"] = value
            invalid.append(json.dumps(farm).encode())
        for data in invalid:
            self.path.write_bytes(data)
            status, reply = grant(self.app, grant_body())
            self.assertEqual((status, reply["code"]), (404, "GAME_SAVE_NOT_FOUND"))
            self.assertEqual(self.path.read_bytes(), data)

    def test_failed_commit_cannot_record_a_receipt_without_credit(self):
        before = self.path.read_bytes()
        body = grant_body()
        with patch("flash_arcade_adapter.storage.os.replace", side_effect=OSError):
            self.assertEqual(grant(self.app, body)[0], 503)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(grant(self.app, body)[1]["idempotentReplay"])

    def test_simultaneous_gameplay_grants_and_repeated_delivery(self):
        retry = grant_body(amount=10)

        def submit(i):
            if i % 3 == 0:
                self.gameplay()
                return False
            status, reply = grant(self.app, retry if i % 3 == 1 else grant_body(amount=2))
            self.assertEqual(status, 200)
            return reply["idempotentReplay"]

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(submit, range(36))), 11)
        farm = self.store.load_readonly(ALICE)
        self.assertEqual(farm["userInfo"]["player"]["gold"], 200 + 12 * 3 + 10 + 12 * 2)
        self.assertEqual(len(farm[RECEIPTS]), 13)
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_revocation_policy_and_public_block(self):
        self.assertEqual(CONFIG["activeSessionPolicy"], "revoke_before_grant")
        self.assertEqual(CONFIG["endpoint"], "/_fa/internal/admin-grant")
        caddy = (TITLE / "Caddyfile.snippet").read_text()
        self.assertRegex(caddy, r'handle /_fa/internal\*\s*\{\s*respond "Not Found" 404')
        self.assertRegex(caddy, r'handle\s*\{\s*route\s*\{\s*request_header -X-FA-\*\s*'
                                r'(?:#[^\n]*\s*)?request_header X-FA-Friend-Ids ""\s*forward_auth ')
