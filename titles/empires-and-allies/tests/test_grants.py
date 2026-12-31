import copy
import io
import json
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from tempfile import TemporaryDirectory
from threading import Event
from uuid import uuid4

from test_adapter import Gateway, JsonCodec, SECRET, SLUG, Saves, TITLE, identity, signed
from flash_arcade_adapter import sign_admin_grant_headers

CONFIG = json.loads((TITLE / "title.manifest.json").read_text())["adminGrants"]
TARGET, ADMIN, OTHER = (str(uuid4()) for _ in range(3))


def island(zid):
    return {
        "save_version": "0.08a.2026_12_20",
        "user_object": {
            "userInfo": {
                "player": {"uid": zid, "cash": 15, "level": 24, "xp": 2600,
                           "tutorialProgress": "tut_step_inviteFriendsViral",
                           "energy": 10.0, "energyMax": 34, "lastEnergyCheck": 1234,
                           "mana": {"value": 1}, "inventory": {"items": {"B01": 20}}},
                "world": {"resources": {"energy": 9, "coins": 5000, "wood": 150, "oil": 25,
                                        "aluminum": 1000, "copper": 0, "iron": 0, "gold": 0,
                                        "uranium": 0}, "campaign": {"active": {"C001": 1}}},
            },
            "experiments": {}, "completedQuests": ["Q0516"],
        },
        "quests": [{"name": "Q0517", "progress": [1]}],
        "backup": {"quests": []}, "battle": {"__type__": "BattleContext", "island": 3},
    }


def grant(**fields):
    return dict(grantId=str(uuid4()), titleSlug=SLUG, targetPlayerId=TARGET, adminPlayerId=ADMIN,
                resourceKey="coins", amount=5, itemId=None, characterId=None,
                reason="Restore missing reward") | fields


def signature(body, timestamp=None):
    return sign_admin_grant_headers(
        grant_id=body["grantId"], title_slug=body["titleSlug"], target_player_id=body["targetPlayerId"],
        admin_player_id=body["adminPlayerId"], resource_key=body["resourceKey"], amount=body["amount"],
        item_id=body.get("itemId"), character_id=body.get("characterId"), timestamp=timestamp,
        secret=SECRET,
    )


class Grants(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Saves(tmp.name + "/save.db")
        self.server = Gateway(self.fail, self.db, SECRET, codec=JsonCodec)
        self.actor = identity(TARGET)
        self.original = island(self.db.load(self.actor)[0])
        self.write(self.original)

    def write(self, data):
        self.db.write(self.actor, JsonCodec.encode(data))

    def snapshot(self):
        return self.db.load(self.actor)[1]

    def request(self, body=None, headers=None, path=CONFIG["endpoint"]):
        if headers is None:
            headers = signature(body)
        raw = json.dumps(body).encode()
        env = {"HTTP_" + k.upper().replace("-", "_"): v for k, v in headers.items()}
        env.update(PATH_INFO=path, REQUEST_METHOD="GET" if body is None else "POST",
                   CONTENT_TYPE="application/json", CONTENT_LENGTH=str(len(raw)))
        env["wsgi.input"] = io.BytesIO(raw)
        status = []
        response = self.server(env, lambda code, _: status.append(int(code[:3])))
        payload = b"".join(response)
        return status[0], json.loads(payload) if payload else None

    def test_additive_grants_preserve_progress_and_other_saves(self):
        other = identity(OTHER)
        self.db.load(other)
        self.db.write(other, b"untouched")
        for rule in CONFIG["resources"]:
            if rule.get("mode") == "set":
                continue
            key = rule["key"]
            with self.subTest(key=key):
                self.write(self.original)
                expected = copy.deepcopy(self.original)
                info = expected["user_object"]["userInfo"]
                player, world = info["player"], info["world"]["resources"]
                owner = player if key in ("energy", "cash") else world
                field = key
                if key == "mana":
                    owner, field = player["mana"], "value"
                before = owner[field]
                owner[field] += 1
                if key == "energy":
                    world["energy"] += 1
                status, result = self.request(grant(resourceKey=key, amount=1))
                self.assertEqual(status, 200, result)
                self.assertEqual((result["beforeBalance"], result["afterBalance"]), (before, before + 1))
                self.assertEqual(JsonCodec.decode(self.snapshot()), expected)
                self.assertEqual(self.db.load(other)[1], b"untouched")

    def test_level_sets_only_level_and_xp_at_both_limits_and_between(self):
        rule = next(r for r in CONFIG["resources"] if r["key"] == "level")
        self.assertEqual((rule["mode"], rule["minAmount"], rule["maxAmount"],
                          rule["maxTotalBalance"]), ("set", 1, 85, 85))
        expected = copy.deepcopy(self.original)
        player = expected["user_object"]["userInfo"]["player"]
        for level, xp in [(85, 234419), (21, 1881), (1, 0), (67, 46223)]:
            with self.subTest(level=level):
                before = player["level"]
                status, result = self.request(grant(resourceKey="level", amount=level))
                self.assertEqual(status, 200, result)
                self.assertEqual((result["beforeBalance"], result["afterBalance"],
                                  result["amountApplied"]), (before, level, level))
                player.update(level=level, xp=xp)
                self.assertEqual(JsonCodec.decode(self.snapshot()), expected)
                balances = self.request(headers=signed(TARGET), path="/_fa/balances")[1]["balances"]
                self.assertEqual(balances["level"], level)
                self.assertNotIn("xp", balances)

    def test_level_replay_preserves_gameplay_and_reset(self):
        body = grant(resourceKey="level", amount=2)
        status, receipt = self.request(body)
        self.assertEqual(status, 200, receipt)
        self.assertEqual((receipt["beforeBalance"], receipt["afterBalance"]), (24, 2))
        self.assertFalse(receipt["idempotentReplay"])
        played = JsonCodec.decode(self.snapshot())
        played["user_object"]["userInfo"]["player"].update(level=3, xp=21)
        self.write(played)
        start = self.snapshot()
        replay = receipt | {"idempotentReplay": True}
        self.assertEqual(self.request(body), (200, replay))
        self.assertEqual(self.request(body | {"amount": 3})[1]["code"], "GRANT_ID_CONFLICT")
        self.assertEqual(self.snapshot(), start)
        self.db.reset(self.actor)
        self.assertEqual(self.request(body), (200, replay))
        self.assertIsNone(self.snapshot())

    def test_level_bounds_and_raw_xp_rejected(self):
        start = self.snapshot()
        self.assertIn("xp", CONFIG["excludedFields"])
        self.assertNotIn("level", CONFIG["excludedFields"])
        self.assertEqual(self.request(grant(resourceKey="xp"))[1]["code"], "UNKNOWN_RESOURCE")
        for amount in (0, 86, True, 2.5):
            status, result = self.request(grant(resourceKey="level", amount=amount))
            self.assertEqual((status, result["code"]), (400, "AMOUNT_OUT_OF_BOUNDS"))
        self.assertEqual(self.snapshot(), start)

    def test_level_rejects_invalid_progress_without_recording_receipt(self):
        body = grant(resourceKey="level", amount=24)
        for key, cases in [("level", [0, 86, 2.0]), ("xp", [-1, 1.25, 2147483648])]:
            for value in cases + [True, "3", None]:
                with self.subTest(key=key, value=value):
                    data = copy.deepcopy(self.original)
                    player = data["user_object"]["userInfo"]["player"]
                    if value is None:
                        del player[key]
                    else:
                        player[key] = value
                    self.write(data)
                    start = self.snapshot()
                    status, result = self.request(body)
                    self.assertEqual((status, result["code"]), (409, "INVALID_GAME_SAVE"))
                    self.assertEqual(self.snapshot(), start)
        # Replayed battles can award half XP. A same-level set resets that progress.
        self.original["user_object"]["userInfo"]["player"]["xp"] = 2601.5
        self.write(self.original)
        self.assertEqual(self.request(body)[0], 200)
        self.assertEqual(JsonCodec.decode(self.snapshot())["user_object"]["userInfo"]["player"]["xp"], 2580)

    def test_hmac_required_and_bound_to_actor_target_and_operation(self):
        start, body = self.snapshot(), grant()
        valid = signature(body)
        for key in valid:
            bad = valid.copy()
            del bad[key]
            self.assertEqual(self.request(body, bad)[0], 401)
        for key in ("grantId", "adminPlayerId", "targetPlayerId", "resourceKey", "amount",
                    "itemId", "characterId"):
            bad = body | {key: 9 if key == "amount" else str(uuid4())}
            self.assertEqual(self.request(bad, valid)[0], 401)
        for offset in (-400, 400):
            self.assertEqual(self.request(body, signature(body, int(time.time()) + offset))[0], 401)
        self.assertEqual(self.request(grant(titleSlug="social-wars"))[0], 403)
        self.assertEqual(self.request(body, signed(TARGET))[0], 401)
        self.assertEqual(self.snapshot(), start)

    def test_exclusions_bounds_types_and_caps_are_atomic(self):
        start = self.snapshot()
        for field in CONFIG["excludedFields"] + ["unknown", "world.resources.coins"]:
            self.assertEqual(self.request(grant(resourceKey=field))[1]["code"], "UNKNOWN_RESOURCE")
        for extra in (dict(itemId="VTK"), dict(characterId="1"), dict(xp=5),
                      dict(reason=""), dict(grantId="bad"), dict(amount=True), dict(amount="5"),
                      dict(amount=1.5), dict(amount=0), dict(amount=-1)):
            self.assertEqual(self.request(grant(**extra))[0], 400)
        self.assertEqual(self.snapshot(), start)
        for rule in CONFIG["resources"]:
            if rule.get("mode") == "set":
                continue
            key = rule["key"]
            with self.subTest(key=key):
                data = copy.deepcopy(self.original)
                info = data["user_object"]["userInfo"]
                player, world = info["player"], info["world"]["resources"]
                if key == "mana":
                    player["mana"]["value"] = 6  # level 24, variant 0
                elif key in ("cash", "energy"):
                    player[key] = rule["maxTotalBalance"]
                else:
                    world[key] = rule["maxTotalBalance"]
                self.write(data)
                start = self.snapshot()
                for amount, code in [(rule["maxAmount"] + 1, "AMOUNT_OUT_OF_BOUNDS"),
                                     (1, "BALANCE_CAP_EXCEEDED")]:
                    result = self.request(grant(resourceKey=key, amount=amount))[1]
                    self.assertEqual(result["code"], code)
                    self.assertEqual(self.snapshot(), start)

    def test_dynamic_caps_and_malformed_saves(self):
        data = self.original
        info = data["user_object"]["userInfo"]
        info["player"]["level"] = 19
        info["world"]["resources"]["energy"] = 34
        self.write(data)
        for key in ("mana", "energy"):
            self.assertEqual(self.request(grant(resourceKey=key))[1]["code"], "BALANCE_CAP_EXCEEDED")
        for bad in (True, -1, 1.2, "20", None, 2147483648):
            info["world"]["resources"]["coins"] = bad
            self.write(data)
            start = self.snapshot()
            self.assertEqual(self.request(grant())[1]["code"], "INVALID_GAME_SAVE")
            self.assertEqual(self.snapshot(), start)
        self.db.write(self.actor, b"broken")
        self.assertEqual(self.request(grant())[1]["code"], "INVALID_GAME_SAVE")
        self.assertEqual(self.snapshot(), b"broken")

    def test_mana_experiment_and_inclusive_limits(self):
        user = self.original["user_object"]
        user["experiments"]["empires_support_units_mana_maxcap"] = 4
        user["userInfo"]["player"]["mana"]["value"] = 6
        self.write(self.original)
        result = self.request(grant(resourceKey="mana", amount=5))[1]
        self.assertEqual(result["afterBalance"], 11)
        self.assertEqual(self.request(grant(resourceKey="mana", amount=1))[0], 409)
        rule = next(r for r in CONFIG["resources"] if r["key"] == "coins")
        user["userInfo"]["world"]["resources"]["coins"] = rule["maxTotalBalance"] - rule["maxAmount"]
        self.write(self.original)
        result = self.request(grant(amount=rule["maxAmount"]))[1]
        self.assertEqual(result["afterBalance"], rule["maxTotalBalance"])

    def test_missing_reset_and_private_balances(self):
        path = "/_fa/balances"
        self.assertEqual(self.request(headers={}, path=path)[0], 401)
        self.assertEqual(self.request(headers=signed(OTHER), path=path)[0], 404)
        self.assertEqual(self.request(grant(targetPlayerId=OTHER))[1]["code"], "GAME_SAVE_NOT_FOUND")
        with self.db.connection() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM saves WHERE player_id=?", (OTHER,)).fetchone())
        result = self.request(headers=signed(TARGET), path=path)[1]
        self.assertEqual(set(result), {"balances"})
        self.assertEqual(set(result["balances"]), {r["key"] for r in CONFIG["resources"]})
        self.assertEqual(result["balances"]["coins"], 5000)
        self.db.reset(self.actor)
        self.assertEqual(self.request(grant())[0], 404)
        self.assertIsNone(self.snapshot())

    def test_concurrent_replay_restart_conflict_and_reset(self):
        body = grant()
        with ThreadPoolExecutor(8) as pool:
            results = list(pool.map(self.request, [body] * 12))
        self.assertEqual(sum(not r["idempotentReplay"] for _, r in results), 1)
        self.assertTrue(all(code == 200 and r["afterBalance"] == 5005 for code, r in results))
        self.server = Gateway(self.fail, Saves(self.db.path), SECRET, codec=JsonCodec)
        self.assertTrue(self.request(body)[1]["idempotentReplay"])
        self.assertEqual(self.request(body | {"amount": 6})[1]["code"], "GRANT_ID_CONFLICT")
        self.assertEqual(JsonCodec.decode(self.snapshot())["user_object"]["userInfo"]["world"]["resources"]["coins"], 5005)
        self.db.reset(self.actor)
        self.assertTrue(self.request(body)[1]["idempotentReplay"])
        self.assertIsNone(self.snapshot())

    def test_rollback_on_journal_failure(self):
        with self.db.connection() as db:
            db.execute("""CREATE TRIGGER fail_receipt BEFORE INSERT ON admin_grants
                          BEGIN SELECT RAISE(ABORT, 'failed'); END""")
        start = self.snapshot()
        self.assertEqual(self.request(grant())[0], 503)
        self.assertEqual(self.request(grant(resourceKey="level", amount=85))[0], 503)
        self.assertEqual(self.snapshot(), start)

    def test_inflight_gameplay_finishes_before_grant(self):
        self.assertEqual(CONFIG["activeSessionPolicy"], "revoke_before_grant")
        started = Event()

        def dispatch():
            started.set()
            return self.request(grant())

        with ThreadPoolExecutor(1) as pool:
            with self.db.player_lock(TARGET):
                pending = pool.submit(dispatch)
                self.assertTrue(started.wait(3))
                self.assertFalse(pending.done())
                self.original["user_object"]["userInfo"]["world"]["resources"]["coins"] += 7
                self.write(self.original)
            self.assertEqual(pending.result(timeout=5)[1]["afterBalance"], 5012)
