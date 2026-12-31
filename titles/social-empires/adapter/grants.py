"""Internal Admin Grants. Only fixed native balances can be incremented."""

import json
from uuid import UUID

from flash_arcade_adapter import GatewayAuthError, LockedAtomicJsonSaveStore, verify_admin_grant_headers

JOURNAL = "_faAdminGrants"
MAP_KEYS = {"coins", "wood", "food", "stone"}
# Cumulative XP thresholds for levels 1..99 from upstream get_game_config()["levels"][:99].
# Index 99 (2,016,089,205) is an unreachable sentinel cap; max playable level is 99.
LEVEL_XP = (
    0, 29, 60, 100, 200, 350, 550, 800, 1113, 1504,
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
FIELDS = {
    "grantId", "adminPlayerId", "targetPlayerId", "titleSlug", "resourceKey",
    "amount", "reason", "itemId", "characterId",
}


class GrantError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


class VillageStore(LockedAtomicJsonSaveStore):
    """Use the kit's same RLock and atomic writer, without creating a missing save."""

    def grant(self, body, limit):
        pid = self._validate_player_id(body["targetPlayerId"])
        with self._lock_for(pid):
            save = self.load_readonly(pid)
            if save is None:
                raise GrantError(404, "GAME_SAVE_NOT_FOUND", "Launch the Title before granting resources.")
            result = credit(save, body, limit)
            if not result["idempotentReplay"]:
                self._atomic_write(self._save_path(pid), save)
            return result

    def reset_save(self, player_id):
        # Reset game progress, keeping old grant IDs consumed even after a reset.
        pid = self._validate_player_id(player_id)
        with self._lock_for(pid):
            old = self.load_readonly(pid)
            fresh = self._default_factory(pid)
            if old and JOURNAL in old:
                fresh[JOURNAL] = old[JOURNAL]
            self._atomic_write(self._save_path(pid), fresh)
            return fresh


def credit(save, body, limit):
    key, amount = body["resourceKey"], body["amount"]
    gid = body["grantId"]
    info, maps, private = save["playerInfo"], save["maps"], save["privateState"]
    if (info["pid"] != body["targetPlayerId"] or not isinstance(private, dict)
            or not isinstance(maps, list) or not maps or not isinstance(maps[0], dict)
            or maps[0]["id"] != 0):
        raise GrantError(409, "INVALID_GAME_SAVE", "Unexpected village owner or format.")
    journal = save.setdefault(JOURNAL, {})
    if not isinstance(journal, dict):
        raise GrantError(409, "INVALID_GAME_SAVE", "Invalid grant journal.")

    is_set = limit.get("mode") == "set"
    replay = gid in journal
    if replay:
        previous = journal[gid]
        if (previous["actor"], previous["key"], previous["amount"]) != (body["adminPlayerId"], key, amount):
            raise GrantError(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.")
        before = previous["before"]
        after = previous.get("after", amount if is_set else before + amount)
    else:
        if key in MAP_KEYS or key == "level":
            pool = maps[0]
        elif key == "cash":
            pool = info
        elif key == "potion":
            pool = private
        else:
            raise GrantError(400, "UNKNOWN_RESOURCE", "No native balance for this resource.")
        before = pool[key]
        if type(before) is not int or before < 0:
            raise GrantError(409, "INVALID_GAME_SAVE", "Expected a nonnegative integer balance.")
        if key == "level":
            current_xp = pool.get("xp")
            if type(current_xp) is not int or current_xp < 0:
                raise GrantError(409, "INVALID_GAME_SAVE", "Expected a nonnegative integer XP.")
            after = amount
            pool["level"] = after
            pool["xp"] = LEVEL_XP[after - 1]
        else:
            if before + amount > min(limit["maxTotalBalance"], 2**31 - 1):
                raise GrantError(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the balance cap.")
            after = before + amount
            pool[key] = after
        journal[gid] = {
            "actor": body["adminPlayerId"], "key": key, "amount": amount,
            "before": before, "after": after,
        }

    if key == "level":
        message = (
            "Level change already applied."
            if replay
            else f"Player level set to {after} (XP synced to {LEVEL_XP[after - 1]:,}). Reload the Title."
        )
    else:
        message = "Grant already applied." if replay else "Grant applied. Reload the Title."

    return {
        "ok": True, "grantId": gid, "idempotentReplay": replay, "titleSlug": body["titleSlug"],
        "targetPlayerId": body["targetPlayerId"], "resourceKey": key, "amountApplied": amount,
        "itemId": None, "characterId": None, "beforeBalance": before, "afterBalance": after,
        "message": message,
    }


def validate(body, config):
    for field in ("grantId", "adminPlayerId", "targetPlayerId"):
        value = body.get(field)
        if not isinstance(value, str) or str(UUID(value)) != value:
            raise ValueError("Expected canonical UUID")
    reason = body.get("reason")
    if (body.keys() - FIELDS or not isinstance(reason, str) or not 3 <= len(reason.strip()) <= 280
            or not isinstance(body.get("resourceKey"), str)):
        raise ValueError("Invalid grant fields")
    if body.get("itemId") is not None or body.get("characterId") is not None:
        raise GrantError(400, "INVALID_SELECTOR", "No item or character IDs are supported.")
    limit = next((r for r in config["resources"] if r["key"] == body["resourceKey"]), None)
    if not config["supported"] or not limit:
        raise GrantError(400, "UNKNOWN_RESOURCE", "Resource is not eligible for Admin Grants.")
    amount = body.get("amount")
    if type(amount) is not int or not limit["minAmount"] <= amount <= limit["maxAmount"]:
        raise GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Expected an integer in the declared range.")
    return limit


def handle_grant(env, headers, store, secret, manifest):
    def error(status, code, message):
        return status, {"ok": False, "code": code, "message": message}

    if env["REQUEST_METHOD"] != "POST":
        return error(405, "METHOD_NOT_ALLOWED", "POST required.")
    if not headers.get("X-FA-ADMIN-GRANT-ID"):
        return error(401, "MISSING_HEADERS", "Signed Admin Grant headers required.")
    try:
        size = int(env.get("CONTENT_LENGTH") or 0)
        if not 0 < size <= 8192 or env.get("CONTENT_TYPE", "").partition(";")[0].lower() != "application/json":
            raise ValueError("Expected JSON")
        body = json.loads(env["wsgi.input"].read(size))
        if not isinstance(body, dict):
            raise ValueError("Expected an object")
    except (ValueError, TypeError, RecursionError):
        return error(400, "INVALID_REQUEST", "Malformed Admin Grant.")

    try:
        verify_admin_grant_headers(headers, body, expected_title_slug=manifest["slug"], secret=secret)
    except GatewayAuthError as exc:
        return error(exc.status_code, exc.code, exc.message)
    except (ValueError, TypeError, RecursionError):
        return error(401, "INVALID_SIGNATURE", "Malformed Admin Grant signature.")

    try:
        limit = validate(body, manifest["adminGrants"])
    except ValueError:
        return error(400, "INVALID_REQUEST", "Malformed Admin Grant fields.")
    except GrantError as exc:
        return error(exc.status, exc.code, str(exc))

    try:
        return 200, store.grant(body, limit)
    except GrantError as exc:
        return error(exc.status, exc.code, str(exc))
    except (KeyError, TypeError, ValueError, RecursionError):
        return error(409, "INVALID_GAME_SAVE", "Cannot safely update this Game Save.")
    except OSError:
        return error(503, "STORAGE_ERROR", "Could not persist the Admin Grant.")
