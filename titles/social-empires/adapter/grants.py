"""Internal Admin Grants. Only fixed native balances can be incremented."""

import json
from uuid import UUID

from flash_arcade_adapter import GatewayAuthError, LockedAtomicJsonSaveStore, verify_admin_grant_headers

JOURNAL = "_faAdminGrants"
MAP_KEYS = {"coins", "wood", "food", "stone"}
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

    replay = gid in journal
    if replay:
        previous = journal[gid]
        if (previous["actor"], previous["key"], previous["amount"]) != (body["adminPlayerId"], key, amount):
            raise GrantError(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.")
        before = previous["before"]
    else:
        if key in MAP_KEYS:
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
        if before + amount > min(limit["maxTotalBalance"], 2**31 - 1):
            raise GrantError(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the balance cap.")
        pool[key] = before + amount
        journal[gid] = {"actor": body["adminPlayerId"], "key": key, "amount": amount, "before": before}

    return {
        "ok": True, "grantId": gid, "idempotentReplay": replay, "titleSlug": body["titleSlug"],
        "targetPlayerId": body["targetPlayerId"], "resourceKey": key, "amountApplied": amount,
        "itemId": None, "characterId": None, "beforeBalance": before, "afterBalance": before + amount,
        "message": "Grant already applied." if replay else "Grant applied. Reload the Title.",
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
