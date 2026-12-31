import json
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

from test_adapter import AdapterCase, COMMAND, INFO, SECRET, TITLE, collect, signed

from adapter.grants import JOURNAL, LEVEL_XP
from adapter.web import MANIFEST
from flash_arcade_adapter import sign_admin_grant_headers

CONFIG = MANIFEST["adminGrants"]
PATH = "/_fa/internal/admin-grant"
PLAYER = str(uuid4())
ADMIN = str(uuid4())


def grant(**overrides):
    return {
        "grantId": str(uuid4()), "targetPlayerId": PLAYER, "adminPlayerId": ADMIN,
        "titleSlug": "social-empires", "resourceKey": "coins", "amount": 1,
        "reason": "Test compensation", "itemId": None, "characterId": None,
        **overrides,
    }


def sign(body, timestamp=None):
    return sign_admin_grant_headers(
        grant_id=body["grantId"], admin_player_id=body["adminPlayerId"],
        target_player_id=body["targetPlayerId"], title_slug=body["titleSlug"],
        resource_key=body["resourceKey"], amount=body["amount"],
        item_id=body.get("itemId"), character_id=body.get("characterId"),
        timestamp=timestamp, secret=SECRET,
    )


class GrantTests(AdapterCase):
    def setUp(self):
        super().setUp()
        self.path = self.store.saves_dir / f"{PLAYER}.save.json"

        def progress(save):
            save["playerInfo"]["completed_tutorial"] = 0
            save["privateState"].update(completedMissions=[1, 2], gifts=[0, 4])
            save["maps"][0].update(items=[[19, 45, 50]], xp=41)
            save["maps"].append({"coins": 999})

        self.store.mutate(PLAYER, progress)

    def send(self, body, status=200, headers=None):
        result = self.request(PATH, sign(body) if headers is None else headers, body=body, status=status)
        self.assertIs(result["ok"], status == 200)
        self.assertTrue(result["message"])
        if status != 200:
            self.assertTrue(result["code"])
        return result

    def test_every_resource_changes_only_native_balance_and_receipt(self):
        self.assertEqual({r["key"] for r in CONFIG["resources"]},
                         {"coins", "cash", "wood", "food", "stone", "potion", "level"})
        other = self.store.load_or_create(ADMIN)
        for resource in CONFIG["resources"]:
            key, amount = resource["key"], resource["maxAmount"]
            is_set = resource.get("mode") == "set"
            with self.subTest(key=key):
                expected = self.store.load_readonly(PLAYER)
                expected.pop(JOURNAL, None)
                pool = {"cash": expected["playerInfo"], "potion": expected["privateState"]}.get(
                    key, expected["maps"][0])
                before = pool[key]
                after = amount if is_set else before + amount
                body = grant(resourceKey=key, amount=amount)
                result = self.send(body)
                self.assertFalse(result["idempotentReplay"])
                self.assertEqual(result["grantId"], body["grantId"])
                self.assertEqual(result["amountApplied"], amount)
                self.assertEqual(result["beforeBalance"], before)
                self.assertEqual(result["afterBalance"], after)
                if is_set:
                    pool["level"] = after
                    pool["xp"] = LEVEL_XP[after - 1]
                else:
                    pool[key] = after
                actual = json.loads(self.path.read_bytes())
                self.assertIn(body["grantId"], actual.pop(JOURNAL))
                self.assertEqual(actual, expected)
        self.assertEqual(self.store.load_readonly(ADMIN), other)
        self.assertNotIn(JOURNAL, self.request(INFO, signed(PLAYER)))

    def test_internal_only_and_independent_of_gameplay_headers(self):
        self.assertEqual(CONFIG["endpoint"], PATH)
        self.assertEqual(CONFIG["activeSessionPolicy"], "revoke_before_grant")
        self.assertIn("/_fa/internal*", (TITLE / "Caddyfile.snippet").read_text())
        body = grant()
        self.request(PATH, sign(body), status=405)
        self.request(INFO, sign(body), status=401)
        self.send(body, 401, signed(PLAYER))
        self.assertNotIn(JOURNAL, self.store.load_readonly(PLAYER))

    def test_invalid_hmac_timestamp_slug_and_body(self):
        before = self.path.read_bytes()
        body = grant()
        headers = sign(body)
        for name in headers:
            self.send(body, 401, {k: v for k, v in headers.items() if k != name})
        for offset in (-400, 400):
            self.send(body, 401, sign(body, int(time.time()) + offset))
        self.send(grant(titleSlug="social-wars"), 403)
        self.send(dict(body, titleSlug="social-wars"), 403, headers)
        self.send(body, 401, {**headers, "X-FA-Signature": "bad"})
        self.send(body, 401, {**headers, "X-FA-Signature": "é"})
        for change in ({"amount": 2}, {"targetPlayerId": ADMIN}, {"resourceKey": "cash"},
                       {"grantId": str(uuid4())}, {"adminPlayerId": PLAYER},
                       {"itemId": "7"}, {"characterId": "8"}):
            self.send({**body, **change}, 401, headers)
        self.assertEqual(self.path.read_bytes(), before)

    def test_reject_invalid_bounds_selectors_and_exclusions_without_writes(self):
        before = self.path.read_bytes()
        for resource in CONFIG["resources"]:
            for amount in (0, -1, resource["maxAmount"] + 1, 2**31, True, 1.5, "1"):
                self.send(grant(resourceKey=resource["key"], amount=amount), 400)
        for key in [*CONFIG["excludedFields"], "unknown", "maps.0.coins", "gold"]:
            self.assertEqual(self.send(grant(resourceKey=key), 400)["code"], "UNKNOWN_RESOURCE")
        for extra in ({"itemId": "1"}, {"characterId": "2"}, {"xp": 4}, {"reason": ""},
                      {"grantId": "bad"}, {"targetPlayerId": "../other"}):
            self.send(grant(**extra), 400)
        self.assertEqual(self.path.read_bytes(), before)

    def test_balance_caps_are_inclusive_and_rechecked_under_lock(self):
        for resource in CONFIG["resources"]:
            if resource.get("mode") == "set":
                continue
            key, cap = resource["key"], resource["maxTotalBalance"]
            self.assertLess(cap, 2**31 - 1)

            def near_cap(save):
                pool = {"cash": save["playerInfo"], "potion": save["privateState"]}.get(
                    key, save["maps"][0])
                pool[key] = cap - 1

            self.store.mutate(PLAYER, near_cap)
            body = grant(resourceKey=key)
            self.assertEqual(self.send(body)["afterBalance"], cap)
            before = self.path.read_bytes()
            self.assertEqual(self.send(grant(resourceKey=key), 409)["code"], "BALANCE_CAP_EXCEEDED")
            self.assertTrue(self.send(body)["idempotentReplay"])
            self.assertEqual(self.path.read_bytes(), before)

    def test_set_level_upgrades_downgrades_syncs_xp_and_replays_cleanly(self):
        self.assertEqual(len(LEVEL_XP), 99)
        up = grant(resourceKey="level", amount=42, reason="Configure player level")
        res = self.send(up)
        self.assertEqual((res["beforeBalance"], res["afterBalance"], res["idempotentReplay"]), (1, 42, False))
        save = self.store.load_readonly(PLAYER)
        self.assertEqual(save["maps"][0]["level"], 42)
        self.assertEqual(save["maps"][0]["xp"], LEVEL_XP[41])
        self.assertEqual(save["privateState"]["completedMissions"], [1, 2])

        # Downgrade to level 2 syncs XP down to Social Empires' level-2 threshold (29)
        down = grant(resourceKey="level", amount=2, reason="Reset level")
        res_down = self.send(down)
        self.assertEqual((res_down["beforeBalance"], res_down["afterBalance"]), (42, 2))
        save = self.store.load_readonly(PLAYER)
        self.assertEqual(save["maps"][0]["level"], 2)
        self.assertEqual(save["maps"][0]["xp"], 29)

        # Replay of earlier upgrade returns original before/after without modifying save
        replay = self.send(up)
        self.assertTrue(replay["idempotentReplay"])
        self.assertEqual((replay["beforeBalance"], replay["afterBalance"]), (1, 42))
        self.assertEqual(self.store.load_readonly(PLAYER)["maps"][0]["level"], 2)

        # Corrupted XP blocks level update
        self.store.mutate(PLAYER, lambda s: s["maps"][0].update(xp="bad"))
        self.assertEqual(self.send(grant(resourceKey="level", amount=5), 409)["code"], "INVALID_GAME_SAVE")

    def test_missing_damaged_and_mismatched_saves(self):
        missing = str(uuid4())
        self.assertEqual(self.send(grant(targetPlayerId=missing), 404)["code"], "GAME_SAVE_NOT_FOUND")
        self.assertIsNone(self.store.load_readonly(missing))
        for invalid in [None, True, -1, "500", 1.5]:
            self.store.mutate(PLAYER, lambda s: s["maps"][0].update(coins=invalid))
            before = self.path.read_bytes()
            self.assertEqual(self.send(grant(), 409)["code"], "INVALID_GAME_SAVE")
            self.assertEqual(self.path.read_bytes(), before)
        self.store.mutate(PLAYER, lambda s: s["playerInfo"].update(pid=ADMIN))
        self.send(grant(resourceKey="cash"), 409)
        self.store.reset_save(PLAYER)
        self.store.mutate(PLAYER, lambda s: s["maps"][0].update(id=2))
        self.send(grant(), 409)
        self.path.write_bytes(b'{"truncated":')
        self.send(grant(), 409)
        self.assertEqual(self.path.read_bytes(), b'{"truncated":')

    def test_replay_survives_reload_gameplay_and_reset(self):
        body = grant(amount=10)
        original = self.send(body)
        self.request(COMMAND, signed(PLAYER), body={"data": collect(3)})
        self.villages.store = type(self.store)(self.store.saves_dir, self.villages.new_village)
        before = self.path.read_bytes()
        replay = self.send(body)
        self.assertTrue(replay["idempotentReplay"])
        for field in ("beforeBalance", "afterBalance", "amountApplied", "grantId"):
            self.assertEqual(replay[field], original[field])
        self.assertEqual(self.send(dict(body, amount=9), 409)["code"], "GRANT_ID_CONFLICT")
        self.assertEqual(self.path.read_bytes(), before)
        self.request("/_fa/reset", signed(PLAYER), body={"confirmed": True})
        self.assertTrue(self.send(body)["idempotentReplay"])
        self.assertEqual(self.store.load_readonly(PLAYER)["maps"][0]["coins"], 0)

    def test_interrupted_replace_keeps_original_and_allows_retry(self):
        body = grant()
        before = self.path.read_bytes()
        with patch("flash_arcade_adapter.storage.os.replace", side_effect=OSError):
            self.assertEqual(self.send(body, 503)["code"], "STORAGE_ERROR")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(self.send(body)["idempotentReplay"])
        self.assertEqual(self.store.load_readonly(PLAYER)["maps"][0]["coins"], 1)
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))

    def test_concurrent_gameplay_new_grants_and_retries(self):
        duplicate = grant(amount=10)

        def write(i):
            if i % 3 == 0:
                self.request(COMMAND, signed(PLAYER), body={"data": collect(3)})
                return False
            return self.send(duplicate if i % 3 == 1 else grant())["idempotentReplay"]

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(write, range(60))), 19)
        save = json.loads(self.path.read_bytes())
        self.assertEqual(save["maps"][0]["coins"], 20 * 3 + 10 + 20)
        self.assertEqual(len(save[JOURNAL]), 21)
        self.assertEqual(save["maps"][0]["xp"], 41)
        self.assertEqual(save["privateState"]["completedMissions"], [1, 2])
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))
