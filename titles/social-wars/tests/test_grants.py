import json
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

from test_adapter import AdapterFixture, BATCH, COMMAND, INFO, SECRET, TITLE, signed
from adapter.grants import LEVEL_XP, VillageStore
from flash_arcade_adapter import sign_admin_grant_headers

CONFIG = json.loads((TITLE / "title.manifest.json").read_bytes())["adminGrants"]
ENDPOINT = "/_fa/internal/admin-grant"
PLAYER = str(uuid4())
ADMIN = str(uuid4())


def grant(**overrides):
    return {
        "titleSlug": "social-wars", "grantId": str(uuid4()), "adminPlayerId": ADMIN,
        "targetPlayerId": PLAYER, "resourceKey": "gold", "amount": 5,
        "itemId": None, "characterId": None, "reason": "Restore resources",
    } | overrides


def sign(body, timestamp=None):
    return sign_admin_grant_headers(
        secret=SECRET, title_slug=body["titleSlug"], grant_id=body["grantId"],
        admin_player_id=body["adminPlayerId"], target_player_id=body["targetPlayerId"],
        resource_key=body["resourceKey"], amount=body["amount"],
        item_id=body.get("itemId"), character_id=body.get("characterId"), timestamp=timestamp,
    )


def container(save, key):
    if key == "cash":
        return save["playerInfo"]
    if key == "mana":
        return save["privateState"]
    return save["maps"][0]


class GrantTests(AdapterFixture):
    def setUp(self):
        super().setUp()
        self.store.load_or_create(PLAYER)
        self.path = self.store.saves_dir / f"{PLAYER}.save.json"

    def post(self, body, headers=None):
        return self.request(ENDPOINT, sign(body) if headers is None else headers, data=body)

    def test_every_declared_resource_changes_only_its_balance_and_receipt(self):
        self.assertTrue(CONFIG["supported"])
        self.assertEqual(CONFIG["endpoint"], ENDPOINT)
        self.assertEqual(CONFIG["activeSessionPolicy"], "revoke_before_grant")
        self.assertEqual({r["key"] for r in CONFIG["resources"]},
                         {"cash", "gold", "oil", "wood", "steel", "mana", "level"})
        other = self.store.load_or_create(ADMIN)
        for resource in CONFIG["resources"]:
            key, amount = resource["key"], resource["maxAmount"]
            is_set = resource.get("mode") == "set"
            with self.subTest(resource=key):
                expected = self.store.load_readonly(PLAYER)
                balance = container(expected, key)
                before = balance[key]
                after = amount if is_set else before + amount
                request = grant(resourceKey=key, amount=amount)
                status, result = self.post(request)
                self.assertEqual(status, 200)
                self.assertEqual(result["ok"], True)
                self.assertEqual(result["titleSlug"], "social-wars")
                self.assertEqual(result["targetPlayerId"], PLAYER)
                self.assertEqual(result["grantId"], request["grantId"])
                self.assertEqual(result["resourceKey"], key)
                self.assertFalse(result["idempotentReplay"])
                self.assertEqual(result["amountApplied"], amount)
                self.assertEqual(result["beforeBalance"], before)
                self.assertEqual(result["afterBalance"], after)
                self.assertIsNone(result["itemId"])
                self.assertIsNone(result["characterId"])
                self.assertTrue(result["message"])
                if is_set:
                    balance["level"] = after
                    balance["xp"] = LEVEL_XP[after - 1]
                else:
                    balance[key] = after
                saved = json.loads(self.path.read_bytes())
                receipts = saved.pop("_fa_grants")
                self.assertIn(request["grantId"], receipts)
                expected.pop("_fa_grants", None)
                self.assertEqual(saved, expected)
        self.assertEqual(self.store.load_readonly(ADMIN), other)
        self.assertNotIn("_fa_grants", self.request(INFO, signed(PLAYER), form={})[1])

    def test_internal_auth_is_separate_and_binds_headers_and_body(self):
        original = self.path.read_bytes()
        body = grant()
        headers = sign(body)
        for bad in [{}, signed(PLAYER), sign(body, int(time.time()) - 301),
                    sign(body, int(time.time()) + 600), headers | {"X-FA-Signature": "0" * 64},
                    headers | {"X-FA-Admin-Actor-Id": str(uuid4())}]:
            self.assertEqual(self.post(body, bad)[0], 401)
        for field in headers:
            bad = headers.copy()
            del bad[field]
            self.assertEqual(self.post(body, bad)[0], 401)
        for field, value in dict(grantId=str(uuid4()), adminPlayerId=PLAYER, targetPlayerId=ADMIN,
                                 amount=2, resourceKey="cash", itemId="1", characterId="1").items():
            status, result = self.post(body | {field: value}, headers)
            self.assertEqual(status, 401, field)
            self.assertFalse(result["ok"])
        self.assertEqual(self.post(grant(titleSlug="social-empires"))[0], 403)
        self.assertEqual(self.post(body | {"titleSlug": "social-empires"}, headers)[0], 403)
        self.assertEqual(self.request(INFO, headers, form={})[0], 401)
        self.assertEqual(self.path.read_bytes(), original)

    def test_exclusions_selectors_and_invalid_types_leave_save_untouched(self):
        original = self.path.read_bytes()
        for key in CONFIG["excludedFields"] + ["unknown", "maps.0.gold", "_fa_grants"]:
            status, result = self.post(grant(resourceKey=key))
            self.assertEqual((status, result["code"]), (400, "UNKNOWN_RESOURCE"), key)
        for changes in ({"itemId": "1"}, {"characterId": "2"}, {"amount": True},
                        {"amount": 1.5}, {"amount": "1"}, {"xp": 1}, {"reason": " "},
                        {"targetPlayerId": "../other"}, {"grantId": "invalid"}):
            status, result = self.post(grant(**changes))
            self.assertEqual(status, 400, changes)
            self.assertFalse(result["ok"])
        self.assertEqual(self.path.read_bytes(), original)

    def test_min_max_and_balance_caps(self):
        for resource in CONFIG["resources"]:
            key, cap = resource["key"], resource["maxTotalBalance"]
            with self.subTest(resource=key):
                original = self.path.read_bytes()
                for amount in (-1, 0, resource["maxAmount"] + 1, 2**31):
                    status, result = self.post(grant(resourceKey=key, amount=amount))
                    self.assertEqual((status, result["code"]), (400, "AMOUNT_OUT_OF_BOUNDS"))
                self.assertEqual(self.path.read_bytes(), original)
                if resource.get("mode") == "set":
                    continue
                self.store.mutate(PLAYER, lambda s: container(s, key).update({key: cap - 1}))
                self.assertEqual(self.post(grant(resourceKey=key, amount=1))[1]["afterBalance"], cap)
                at_cap = self.path.read_bytes()
                status, result = self.post(grant(resourceKey=key, amount=1))
                self.assertEqual((status, result["code"]), (409, "BALANCE_CAP_EXCEEDED"))
                self.assertEqual(self.path.read_bytes(), at_cap)

    def test_set_level_upgrades_downgrades_syncs_xp_and_replays_cleanly(self):
        self.assertEqual(len(LEVEL_XP), 99)
        up = grant(resourceKey="level", amount=50, reason="Configure player level")
        status, res = self.post(up)
        self.assertEqual(status, 200)
        self.assertEqual((res["beforeBalance"], res["afterBalance"], res["idempotentReplay"]), (1, 50, False))
        save = self.store.load_readonly(PLAYER)
        self.assertEqual(save["maps"][0]["level"], 50)
        self.assertEqual(save["maps"][0]["xp"], LEVEL_XP[49])

        # Downgrade to level 2 syncs XP down cleanly
        down = grant(resourceKey="level", amount=2, reason="Reset level for testing")
        status, res_down = self.post(down)
        self.assertEqual(status, 200)
        self.assertEqual((res_down["beforeBalance"], res_down["afterBalance"]), (50, 2))
        save = self.store.load_readonly(PLAYER)
        self.assertEqual(save["maps"][0]["level"], 2)
        self.assertEqual(save["maps"][0]["xp"], 40)

        # Replay of earlier upgrade returns original before/after without reverting save
        status, replay = self.post(up)
        self.assertEqual(status, 200)
        self.assertTrue(replay["idempotentReplay"])
        self.assertEqual((replay["beforeBalance"], replay["afterBalance"]), (1, 50))
        self.assertEqual(self.store.load_readonly(PLAYER)["maps"][0]["level"], 2)

        # Corrupted XP blocks level update
        self.store.mutate(PLAYER, lambda s: s["maps"][0].update(xp="bad"))
        self.assertEqual(self.post(grant(resourceKey="level", amount=10))[1]["code"], "INVALID_GAME_SAVE")

    def test_missing_and_invalid_save_are_never_initialized_or_repaired(self):
        status, result = self.post(grant(targetPlayerId=ADMIN))
        self.assertEqual((status, result["code"]), (404, "GAME_SAVE_NOT_FOUND"))
        self.assertIsNone(self.store.load_readonly(ADMIN))
        for value in (None, -1, True, "10", 2.5):
            self.store.mutate(PLAYER, lambda s: s["maps"][0].update(gold=value))
            original = self.path.read_bytes()
            self.assertEqual(self.post(grant())[1]["code"], "INVALID_GAME_SAVE")
            self.assertEqual(self.path.read_bytes(), original)
        self.path.write_bytes(b"{")
        self.assertEqual(self.post(grant())[1]["code"], "INVALID_GAME_SAVE")
        self.assertEqual(self.path.read_bytes(), b"{")

    def test_replay_survives_reload_gameplay_and_explicit_reset(self):
        body = grant()
        first = self.post(body)[1]
        self.game.store = VillageStore(self.store.saves_dir, self.game.new_save)
        for path, headers, payload in [
            (COMMAND, signed(PLAYER), {"data": BATCH}),
            ("/_fa/reset", signed(PLAYER) | {"X-Confirm-Reset": "social-wars"}, {}),
        ]:
            self.assertEqual(self.request(path, headers, data=payload)[0], 200)
            original = self.path.read_bytes()
            status, replay = self.post(body)
            self.assertEqual(status, 200)
            self.assertEqual(replay["afterBalance"], first["afterBalance"])
            self.assertTrue(replay["idempotentReplay"])
            self.assertEqual(self.post(body | {"amount": 1})[0], 409)
            self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(json.loads(original)["maps"][0]["gold"], 5)

    def test_failed_replace_leaves_no_credit_or_receipt(self):
        body = grant()
        original = self.path.read_bytes()
        with patch("flash_arcade_adapter.storage.os.replace", side_effect=OSError):
            status, response = self.post(body)
        self.assertEqual((status, response["code"]), (503, "STORAGE_UNAVAILABLE"))
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(self.post(body)[1]["idempotentReplay"])

    def test_concurrent_grants_retries_and_gameplay(self):
        repeated = grant(amount=3)
        stale = [0, "flash_debug", [0] * 7, [0] * 8]
        batch = BATCH | {"commands": [stale, *BATCH["commands"]]}

        def submit(i):
            if i % 3 == 0:
                return self.post(repeated)
            if i % 3 == 1:
                return self.post(grant(amount=2))
            return self.request(COMMAND, signed(PLAYER), data={"data": batch})

        with ThreadPoolExecutor(max_workers=8) as pool:
            responses = list(pool.map(submit, range(60)))
        self.assertTrue(all(code == 200 for code, _ in responses))
        self.assertEqual(sum(r.get("idempotentReplay", False) for _, r in responses), 19)
        self.assertEqual([cmd[1] for cmd in self.last_batch["commands"]], ["set_variables"])
        saved = json.loads(self.path.read_bytes())
        self.assertEqual(saved["maps"][0]["gold"], 5 + 3 + 20 * 2 + 20)
        self.assertEqual(len(saved["_fa_grants"]), 21)
        self.assertFalse(list(self.store.saves_dir.glob("*.tmp")))
