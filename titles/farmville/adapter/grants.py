"""Signed, additive Admin Grants for existing FarmVille saves."""

import json
from pathlib import Path

from flash_arcade_adapter import GatewayAuthError, verify_admin_grant_headers

from .farms import RECEIPTS, validate_id

MANIFEST = json.loads((Path(__file__).resolve().parents[1] / "title.manifest.json").read_bytes())
CONFIG = MANIFEST["adminGrants"]
LIMITS = {resource["key"]: resource for resource in CONFIG["resources"]}
FIELDS = {"gold": "gold", "cash": "cash", "fuel": "energy", "turbo_chargers": "turboChargers"}
REQUEST_FIELDS = {"grantId", "adminPlayerId", "targetPlayerId", "titleSlug", "resourceKey",
                  "amount", "reason", "itemId", "characterId"}


def reject(status, code, message):
    return status, {"ok": False, "code": code, "message": message}


def validate(body):
    if body.keys() - REQUEST_FIELDS:
        return reject(400, "INVALID_REQUEST", "Unexpected fields in grant request.")
    try:
        for key in ("grantId", "adminPlayerId", "targetPlayerId"):
            validate_id(body.get(key))
    except ValueError:
        return reject(400, "INVALID_ID", "Expected canonical UUIDs.")
    reason = body.get("reason")
    if not isinstance(reason, str) or len(reason.strip()) < 3 or len(reason) > 280:
        return reject(400, "INVALID_REASON", "Provide a reason of 3 to 280 characters.")
    if body.get("itemId") is not None or body.get("characterId") is not None:
        return reject(400, "INVALID_SELECTOR", "FarmVille accepts no item or character IDs.")
    key = body.get("resourceKey")
    if not CONFIG["supported"] or not isinstance(key, str) or key not in FIELDS or key not in LIMITS:
        return reject(400, "UNKNOWN_RESOURCE", "Resource is not grantable.")
    amount = body.get("amount")
    if type(amount) is not int or not LIMITS[key]["minAmount"] <= amount <= LIMITS[key]["maxAmount"]:
        return reject(400, "AMOUNT_OUT_OF_BOUNDS", "Amount outside the declared limits.")


def check_farm(save, uid):
    player = save["userInfo"]["player"]
    if (player["userId"] != uid or save["flashHotParams"]["ZYNGA_USER_ID"] != uid
            or not isinstance(save["world"]["objectsArray"], list)
            or not isinstance(save["questState"]["active"], dict)
            or not isinstance(save["questState"]["completed"], list)
            or not isinstance(player["storageData"], dict)
            or not isinstance(save.get(RECEIPTS, {}), dict)):
        raise ValueError("Invalid farm")
    for value in (player["gold"], player["cash"], player["energy"], player["energyMax"],
                  player["energyManager"]["turboChargers"]):
        if type(value) is not int or not 0 <= value <= 2**31 - 1:
            raise ValueError("Invalid balance")
    return player


def apply(save, body):
    uid = body["targetPlayerId"]
    player = check_farm(save, uid)
    grant_id, key, amount = body["grantId"], body["resourceKey"], body["amount"]
    receipts = save.setdefault(RECEIPTS, {})
    operation = {"actor": body["adminPlayerId"], "resource": key, "amount": amount}
    replay = grant_id in receipts
    if replay:
        receipt = receipts[grant_id]
        before = receipt["before"]
        if type(before) is not int or before < 0:
            raise ValueError("Invalid receipt")
        if receipt != {**operation, "before": before}:
            return False, reject(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.")
    else:
        container = player["energyManager"] if key == "turbo_chargers" else player
        before = container[FIELDS[key]]
        limit = LIMITS[key]["maxTotalBalance"]
        if key == "fuel":
            limit = min(limit, player["energyMax"])
        if before + amount > limit:
            return False, reject(409, "BALANCE_CAP_EXCEEDED", "Grant exceeds the balance cap.")
        container[FIELDS[key]] = before + amount
        receipts[grant_id] = {**operation, "before": before}

    return not replay, (200, {
        "ok": True, "grantId": grant_id, "titleSlug": MANIFEST["slug"], "targetPlayerId": uid,
        "idempotentReplay": replay, "resourceKey": key, "amountApplied": amount,
        "itemId": None, "characterId": None, "beforeBalance": before, "afterBalance": before + amount,
        "message": "Grant already applied." if replay else "Grant applied.",
    })


def admin_grant(env, headers, secret, farms):
    try:
        size = int(env.get("CONTENT_LENGTH") or 0)
        mime = env.get("CONTENT_TYPE", "").split(";")[0].strip().lower()
        if not 0 < size <= 16384 or mime != "application/json":
            raise ValueError
        body = json.loads(env["wsgi.input"].read(size))
        if not isinstance(body, dict):
            raise ValueError
    except (ValueError, RecursionError):
        return reject(400, "INVALID_REQUEST", "Expected a JSON grant request.")
    try:
        verify_admin_grant_headers(headers, body, expected_title_slug=MANIFEST["slug"], secret=secret)
    except GatewayAuthError as exc:
        return reject(exc.status_code, exc.code, exc.message)
    except (ValueError, TypeError, RecursionError):
        return reject(401, "INVALID_HEADERS", "Invalid signed grant headers.")
    error = validate(body)
    if error:
        return error
    if farms is None:
        return reject(503, "STORAGE_UNAVAILABLE", "Cannot access the save volume.")
    try:
        return farms.store.update_existing(body["targetPlayerId"], lambda save: apply(save, body))
    except (ValueError, TypeError, KeyError, IndexError, RecursionError):
        return reject(404, "GAME_SAVE_NOT_FOUND", "No valid Game Save for this Player.")
    except OSError:
        return reject(503, "STORAGE_UNAVAILABLE", "Cannot persist grant.")
