"""Internal Admin Grants for an existing Social Wars village."""

import json
from pathlib import Path
from uuid import UUID

from flash_arcade_adapter import (
    GatewayAuthError, LockedAtomicJsonSaveStore, verify_admin_grant_headers,
)

TITLE = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((TITLE / "title.manifest.json").read_bytes())
SLUG = MANIFEST["slug"]
CONFIG = MANIFEST["adminGrants"]
LIMITS = {r["key"]: r for r in CONFIG["resources"]}
RECEIPTS = "_fa_grants"
MAP_BALANCES = {"gold", "wood", "oil", "steel"}
# Cumulative XP thresholds for levels 1..99 from upstream get_game_config()["levels"][:99].
# Index 99 (2,016,089,205) is an unreachable sentinel cap; max playable level is 99.
LEVEL_XP = (
    0, 40, 60, 100, 200, 350, 550, 800, 1113, 1504,
    1993, 2604, 3368, 4323, 5517, 7010, 8876, 11209, 13659, 16232,
    18934, 21771, 24750, 27878, 31162, 34610, 38230, 42031, 46022, 50213,
    54614, 59235, 64087, 69182, 74532, 80150, 86049, 92243, 98747, 105576,
    112746, 120275, 128180, 136480, 145195, 154346, 163955, 174044, 184637, 195760,
    207439, 219702, 232578, 246098, 260294, 275200, 290851, 307285, 324541, 342660,
    361685, 381661, 402636, 424660, 447785, 472066, 497561, 524331, 552440, 581954,
    612944, 645484, 679651, 715526, 756782, 804226, 858787, 921532, 993689, 1076670,
    1172098, 1281840, 1408043, 1553176, 1720079, 1912017, 2132746, 2386584, 2678498, 3014199,
    3400255, 3844219, 4354778, 4941921, 5617135, 6393631, 7286601, 8313517, 9494470,
)


def reject(status, code, message):
    return status, {"ok": False, "code": code, "message": message}


def canonical_id(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        return False


def validate(body):
    allowed = {"grantId", "titleSlug", "adminPlayerId", "targetPlayerId", "resourceKey",
               "amount", "itemId", "characterId", "reason"}
    if body.keys() - allowed:
        return reject(400, "INVALID_REQUEST", "Unexpected grant fields.")
    for field in ("grantId", "adminPlayerId", "targetPlayerId"):
        if not canonical_id(body.get(field)):
            return reject(400, "INVALID_ID", f"Expected a canonical UUID in {field}.")
    reason = body.get("reason")
    if not isinstance(reason, str) or not 3 <= len(reason.strip()) <= 280:
        return reject(400, "INVALID_REASON", "Expected a reason of 3 to 280 characters.")
    if body.get("itemId") is not None or body.get("characterId") is not None:
        return reject(400, "INVALID_SELECTOR", "This Title accepts no item or character IDs.")
    key = body.get("resourceKey")
    if not CONFIG["supported"] or not isinstance(key, str) or key not in LIMITS:
        return reject(400, "UNKNOWN_RESOURCE", "Resource is not grantable.")
    amount = body.get("amount")
    bounds = LIMITS[key]
    if type(amount) is not int or not bounds["minAmount"] <= amount <= bounds["maxAmount"]:
        return reject(400, "AMOUNT_OUT_OF_BOUNDS", "Amount outside the resource limits.")
    return None


def balance_container(save, key):
    if key == "cash":
        return save["playerInfo"]
    if key == "mana":
        return save["privateState"]
    if key in MAP_BALANCES or key == "level":
        return save["maps"][0]
    raise ValueError("Unsupported balance")


class VillageStore(LockedAtomicJsonSaveStore):
    def reset_save(self, player_id):
        # Reset gameplay progress only. Old delivery retries must remain harmless.
        def reset(save):
            receipts = save.get(RECEIPTS, {})
            save.clear()
            save.update(self._default_factory(player_id))
            save[RECEIPTS] = receipts

        return self.mutate(player_id, reset)[0]

    def grant(self, body):
        player = body["targetPlayerId"]
        grant_id = body["grantId"]
        key = body["resourceKey"]
        amount = body["amount"]
        actor = body["adminPlayerId"]

        # mutate() creates a missing village and rewrites even on replay. Use the
        # same reentrant lock and atomic writer, committing only new grants.
        with self._lock_for(player):
            save = self.load_readonly(player)
            if save is None:
                return reject(404, "GAME_SAVE_NOT_FOUND", "Launch the Title first.")
            if save["playerInfo"]["pid"] != player:
                return reject(409, "INVALID_GAME_SAVE", "Save owner mismatch.")
            receipts = save.setdefault(RECEIPTS, {})
            is_set = LIMITS[key].get("mode") == "set"
            replay = grant_id in receipts
            if replay:
                receipt = receipts[grant_id]
                if (receipt["actor"], receipt["key"], receipt["amount"]) != (actor, key, amount):
                    return reject(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.")
                before = receipt["before"]
                after = receipt.get("after", amount if is_set else before + amount)
            else:
                balances = balance_container(save, key)
                before = balances[key]
                if type(before) is not int or before < 0:
                    return reject(409, "INVALID_GAME_SAVE", "Invalid existing balance.")
                if key == "level":
                    current_xp = balances.get("xp")
                    if type(current_xp) is not int or current_xp < 0:
                        return reject(409, "INVALID_GAME_SAVE", "Invalid existing XP.")
                    after = amount
                    balances["level"] = after
                    balances["xp"] = LEVEL_XP[after - 1]
                else:
                    if before + amount > LIMITS[key]["maxTotalBalance"]:
                        return reject(409, "BALANCE_CAP_EXCEEDED", "Result exceeds the balance cap.")
                    after = before + amount
                    balances[key] = after
                receipts[grant_id] = {
                    "actor": actor, "key": key, "amount": amount, "before": before, "after": after,
                }
                self._atomic_write(self._save_path(player), save)

        if key == "level":
            message = (
                "Level change already applied."
                if replay
                else f"Player level set to {after} (XP synced to {LEVEL_XP[after - 1]:,}). Reload the Title."
            )
        else:
            message = "Grant already applied." if replay else "Grant applied."

        return 200, {
            "ok": True, "idempotentReplay": replay, "grantId": grant_id,
            "titleSlug": SLUG, "targetPlayerId": player, "resourceKey": key,
            "amountApplied": amount, "itemId": None, "characterId": None,
            "beforeBalance": before, "afterBalance": after,
            "message": message,
        }


def admin_grant(env, headers, secret, store):
    try:
        size = int(env.get("CONTENT_LENGTH") or 0)
        if not 0 < size <= 16_384 or env.get("CONTENT_TYPE", "").split(";")[0] != "application/json":
            raise ValueError
        body = json.loads(env["wsgi.input"].read(size))
        if not isinstance(body, dict):
            raise ValueError
    except (ValueError, RecursionError):
        return reject(400, "INVALID_REQUEST", "Expected a JSON grant request.")
    try:
        verify_admin_grant_headers(headers, body, expected_title_slug=SLUG, secret=secret)
    except GatewayAuthError as error:
        return reject(error.status_code, error.code, error.message)
    except (ValueError, TypeError):
        return reject(401, "INVALID_HEADERS", "Invalid grant headers.")
    error = validate(body)
    if error:
        return error
    try:
        return store.grant(body)
    except (ValueError, TypeError, KeyError, IndexError, RecursionError):
        return reject(409, "INVALID_GAME_SAVE", "Cannot safely update this Game Save.")
    except OSError:
        return reject(503, "STORAGE_UNAVAILABLE", "Cannot persist grant.")
