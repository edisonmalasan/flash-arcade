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
    if key in MAP_BALANCES:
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
            replay = grant_id in receipts
            if replay:
                receipt = receipts[grant_id]
                if (receipt["actor"], receipt["key"], receipt["amount"]) != (actor, key, amount):
                    return reject(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.")
                before = receipt["before"]
            else:
                balances = balance_container(save, key)
                before = balances[key]
                if type(before) is not int or before < 0:
                    return reject(409, "INVALID_GAME_SAVE", "Invalid existing balance.")
                if before + amount > LIMITS[key]["maxTotalBalance"]:
                    return reject(409, "BALANCE_CAP_EXCEEDED", "Result exceeds the balance cap.")
                balances[key] = before + amount
                receipts[grant_id] = {"actor": actor, "key": key, "amount": amount, "before": before}
                self._atomic_write(self._save_path(player), save)

        return 200, {
            "ok": True, "idempotentReplay": replay, "grantId": grant_id,
            "titleSlug": SLUG, "targetPlayerId": player, "resourceKey": key,
            "amountApplied": amount, "itemId": None, "characterId": None,
            "beforeBalance": before, "afterBalance": before + amount,
            "message": "Grant already applied." if replay else "Grant applied.",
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
