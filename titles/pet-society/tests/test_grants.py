"""Also inherited by the native suite to exercise the real Playfish codec."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

HERE = Path(__file__).resolve().parent
if HERE.name == "tests":  # The image puts this module alongside adapter/.
    sys.path[:0] = [str(HERE.parent), str(HERE.parents[2] / "infra/python-adapter-kit")]

from flash_arcade_adapter import sign_admin_grant_headers
from adapter.game import Game
from adapter.grants import CONFIG, LIMITS, PAW_POINTS
from adapter.storage import BinaryStore
from adapter.web import Adapter

PLAYER = "01234567-0000-4000-8000-000000000000"
OTHER = "01234567-0000-4000-8000-000000000001"
ADMIN = "01234567-0000-4000-8000-000000000002"
FIELDS = {"cash": "cash", "coins": "credits", "coin_shovels": "coinShovels",
          "cash_shovels": "cashShovels"}


def request(**changes):
    return {"grantId": str(uuid4()), "adminPlayerId": ADMIN, "targetPlayerId": PLAYER,
            "titleSlug": "pet-society", "resourceKey": "coins", "amount": 1,
            "itemId": None, "characterId": None, "reason": "Restore lost balance", **changes}


def signed(body, timestamp=None, secret="secret"):
    return {"Content-Type": "application/json", **sign_admin_grant_headers(
        grant_id=body["grantId"], admin_player_id=body["adminPlayerId"],
        target_player_id=body["targetPlayerId"], title_slug=body["titleSlug"],
        resource_key=body["resourceKey"], amount=body["amount"], item_id=body.get("itemId"),
        character_id=body.get("characterId"), timestamp=timestamp, secret=secret)}


class OfflineProfile:
    """Small stand-in for tests on a host without an Emulator checkout."""
    def load_bytes(self, data):
        if len(data) != 25:
            raise ValueError
        self.cash, uid, credits, coin, cash, points = (
            int.from_bytes(data[i:i+4], "big") for i in range(0, 24, 4))
        self.user = SimpleNamespace(id=uid, profileFields=127, credits=credits,
                                    coinShovels=coin, cashShovels=cash,
                                    petPoints=points, petLevel=data[24])
        self.friends = []

    def serialize(self):
        u = self.user
        return b"".join(n.to_bytes(4, "big") for n in
                        (self.cash, u.id, u.credits, u.coinShovels, u.cashShovels,
                         u.petPoints)) + bytes([u.petLevel])


class GrantTests(unittest.TestCase):
    def make_game(self, store):
        return Game(store, bytes(25), OfflineProfile, lambda network, name, uid: uid, None, None)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / PLAYER / "profile.pet"
        self.restart()
        self.game.reset(PLAYER)

    def restart(self):
        self.game = self.make_game(BinaryStore(self.root))
        self.app = Adapter(self.game, "secret", "https://title.example", "https://cdn.example", b"test")

    def post(self, body, headers=None):
        return self.app.dispatch("POST", "/_fa/internal/admin-grant",
                                 signed(body) if headers is None else headers,
                                 lambda: json.dumps(body).encode())

    def test_each_additive_resource_only_changes_its_balance(self):
        self.assertEqual({*FIELDS, "level"}, set(LIMITS))
        self.assertEqual(CONFIG["activeSessionPolicy"], "revoke_before_grant")
        self.game.reset(OTHER)
        other = self.root / OTHER / "profile.pet"
        untouched = other.read_bytes()
        for key, field in FIELDS.items():
            with self.subTest(resource=key):
                old = self.path.read_bytes()
                profile = self.game._decode(old)
                owner = profile if key == "cash" else profile.user
                before = getattr(owner, field)
                amount = LIMITS[key]["maxAmount"]
                setattr(owner, field, before + amount)
                reply, code = self.post(request(resourceKey=key, amount=amount))
                self.assertEqual(code, 200, reply)
                self.assertFalse(reply["idempotentReplay"])
                self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (before, before + amount))
                self.assertEqual(self.path.read_bytes(), profile.serialize())
                self.assertNotEqual(self.path.read_bytes(), old)
                self.assertEqual(other.read_bytes(), untouched)

    def test_level_sets_points_and_preserves_the_rest_of_the_profile(self):
        profile = self.game._decode(self.path.read_bytes())
        profile.user.petLevel, profile.user.petPoints = 3, 222
        self.path.write_bytes(profile.serialize())
        before = 4
        for target, points in ((4, 100), (41, 298_000), (42, 310_000), (100, 1_586_000),
                               (34, 144_000), (2, 20), (1, 0)):
            with self.subTest(level=target):
                reply, code = self.post(request(resourceKey="level", amount=target))
                self.assertEqual(code, 200, reply)
                self.assertEqual((reply["beforeBalance"], reply["afterBalance"],
                                  reply["amountApplied"]), (before, target, target))
                profile.user.petLevel, profile.user.petPoints = target - 1, points
                self.assertEqual(self.path.read_bytes(), profile.serialize())
                before = target

    def test_level_limits_and_raw_points_exclusions(self):
        level = LIMITS["level"]
        self.assertEqual((level["label"], level["kind"], level["mode"]), ("Pet Level", "stat", "set"))
        self.assertEqual((level["minAmount"], level["maxAmount"], level["maxTotalBalance"],
                          len(PAW_POINTS)), (1, 100, 100, 100))
        self.assertTrue(all(a < b for a, b in zip(PAW_POINTS, PAW_POINTS[1:])))
        self.assertNotIn("level", CONFIG["excludedFields"])
        self.assertTrue({"xp", "paw_points", "petPoints", "petLevel"} <= set(CONFIG["excludedFields"]))
        old = self.path.read_bytes()
        for amount in (0, -1, 101, True, "5", 5.0):
            reply, code = self.post(request(resourceKey="level", amount=amount))
            self.assertEqual((code, reply["code"]), (400, "AMOUNT_OUT_OF_BOUNDS"))
        self.assertEqual(self.path.read_bytes(), old)

    def test_level_replay_returns_original_balances_after_another_grant(self):
        self.assertEqual(self.post(request(resourceKey="level", amount=88))[1], 200)
        body = request(resourceKey="level", amount=9)
        applied, code = self.post(body)
        self.assertEqual(code, 200, applied)
        self.assertFalse(applied["idempotentReplay"])
        self.assertEqual(self.post(request(resourceKey="level", amount=17))[1], 200)
        self.restart()
        old = self.path.read_bytes()
        replay, code = self.post(body)
        self.assertEqual(code, 200, replay)
        self.assertTrue(replay["idempotentReplay"])
        self.assertEqual((replay["beforeBalance"], replay["afterBalance"]), (88, 9))
        self.assertEqual(self.post({**body, "amount": 18})[1], 409)
        self.assertEqual(self.path.read_bytes(), old)

    def test_hmac_binding_expiry_and_slug(self):
        old = self.path.read_bytes()
        body = request()
        for headers in ({}, signed(body, int(time.time()) - 301), signed(body, int(time.time()) + 600),
                        signed(body, secret="wrong"), {**signed(body), "X-FA-Admin-Actor-Id": OTHER}):
            self.assertEqual(self.post(body, headers)[1], 401)
        for changes in ({"grantId": str(uuid4())}, {"amount": 2}, {"targetPlayerId": OTHER},
                        {"resourceKey": "cash"}, {"adminPlayerId": OTHER}, {"itemId": "1"}):
            self.assertEqual(self.post({**body, **changes}, signed(body))[1], 401)
        self.assertEqual(self.post(request(titleSlug="social-wars"))[1], 403)
        self.assertEqual(self.path.read_bytes(), old)

    def test_limits_exclusions_and_selectors(self):
        old = self.path.read_bytes()
        for key in [*CONFIG["excludedFields"], "unknown", "user.credits"]:
            self.assertEqual(self.post(request(resourceKey=key))[0]["code"], "UNKNOWN_RESOURCE")
        for changes in ({"itemId": "1"}, {"characterId": "2"}, {"extra": "bad"},
                        {"reason": ""}, {"grantId": "../invalid"}, {"targetPlayerId": "../invalid"}):
            self.assertEqual(self.post(request(**changes))[1], 400)
        self.assertEqual(self.path.read_bytes(), old)
        for key, field in FIELDS.items():
            old = self.path.read_bytes()
            for amount in (0, -1, True, "1", 1.0, LIMITS[key]["maxAmount"] + 1):
                reply, code = self.post(request(resourceKey=key, amount=amount))
                self.assertEqual((code, reply["code"]), (400, "AMOUNT_OUT_OF_BOUNDS"))
            self.assertEqual(self.path.read_bytes(), old)
            profile = self.game._decode(old)
            setattr(profile if key == "cash" else profile.user, field, LIMITS[key]["maxTotalBalance"])
            capped = profile.serialize()
            self.path.write_bytes(capped)
            reply, code = self.post(request(resourceKey=key))
            self.assertEqual((code, reply["code"]), (409, "BALANCE_CAP_EXCEEDED"))
            self.assertEqual(self.path.read_bytes(), capped)

    def test_replay_after_restart_and_reset_and_conflicting_id(self):
        body = request()
        applied, status = self.post(body)
        self.assertEqual(status, 200)
        for reset in (False, True):
            if reset:
                self.game.reset(PLAYER)
            self.restart()
            old = self.path.read_bytes()
            replay, code = self.post(body)
            self.assertEqual(code, 200)
            self.assertEqual(replay["idempotentReplay"], True)
            self.assertEqual(replay["afterBalance"], applied["afterBalance"])
            for changes in ({"amount": 2}, {"targetPlayerId": OTHER}, {"resourceKey": "cash"}):
                self.assertEqual(self.post({**body, **changes})[1], 409)
            self.assertEqual(self.path.read_bytes(), old)

    def test_missing_corrupt_or_foreign_save(self):
        self.assertEqual(self.post(request(targetPlayerId=OTHER))[1], 404)
        self.assertFalse((self.root / OTHER).exists())
        old = self.path.read_bytes()
        self.game.reset(OTHER)
        for bad in (b"", old[:9], old[:-1], old + b"x", (self.root / OTHER / "profile.pet").read_bytes()):
            self.path.write_bytes(bad)
            reply, code = self.post(request())
            self.assertEqual((code, reply["code"]), (404, "GAME_SAVE_NOT_FOUND"))
            self.assertEqual(self.path.read_bytes(), bad)

    def test_concurrent_grants_replays_and_gameplay(self):
        before = self.game._decode(self.path.read_bytes()).cash
        duplicate = request(resourceKey="cash")

        def gameplay(old):
            profile = self.game._decode(old)
            profile.cash += 1
            return profile.serialize(), b""

        def operation(i):
            if i % 3 == 0:
                self.game.store.transact(PLAYER, gameplay)
                return 0
            body = duplicate if i % 3 == 1 else request(resourceKey="cash")
            reply, code = self.post(body)
            self.assertEqual(code, 200)
            return int(reply["idempotentReplay"])

        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(sum(pool.map(operation, range(18))), 5)
        self.assertEqual(self.game._decode(self.path.read_bytes()).cash, before + 13)
        self.assertFalse(list(self.root.rglob("*.tmp")))

    def test_rollback_and_crash_recovery(self):
        real_replace = os.replace
        for crash, after_save in ((False, False), (False, True), (True, False), (True, True)):
            body = request()
            old = self.path.read_bytes()
            dest = self.root / ".grants" / (body["grantId"] + ".json") if after_save else self.path

            def interrupt(src, dst):
                if Path(dst) == dest:
                    raise SystemExit if crash else OSError
                return real_replace(src, dst)

            with patch("adapter.storage.os.replace", side_effect=interrupt):
                if crash:
                    with self.assertRaises(SystemExit):
                        self.post(body)
                else:
                    self.assertEqual(self.post(body)[1], 503)
                    self.assertEqual(self.path.read_bytes(), old)
            self.restart()
            reply, code = self.post(body)
            self.assertEqual(code, 200)
            self.assertEqual(reply["idempotentReplay"], crash and after_save)
            self.assertEqual(self.game._decode(self.path.read_bytes()).user.credits,
                             self.game._decode(old).user.credits + 1)
