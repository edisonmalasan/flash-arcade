"""Internal grants and the Player's read-only projection of native balances."""

import json
import sqlite3
from pathlib import Path
from uuid import UUID

from flash_arcade_adapter import GatewayAuthError, verify_admin_grant_headers

MANIFEST = json.loads((Path(__file__).resolve().parents[1] / "title.manifest.json").read_text("utf-8"))
CONFIG = MANIFEST["adminGrants"]
RESOURCES = {r["key"]: r for r in CONFIG["resources"]}
WORLD = {"coins", "wood", "oil", "aluminum", "copper", "gold", "iron", "uranium"}
if RESOURCES.keys() != WORLD | {"cash", "energy", "mana"}:
    raise ValueError("Grant manifest and native balance mappings disagree")


class Rejected(Exception):
    def __init__(self, status, code, message):
        self.status = status
        self.body = {"ok": False, "code": code, "message": message}


def verify(env, headers, secret):
    if not CONFIG["supported"]:
        raise Rejected(404, "GRANTS_DISABLED", "Admin Grants are disabled.")
    try:
        length = int(env.get("CONTENT_LENGTH") or 0)
        if not 0 < length <= 8192 or env.get("CONTENT_TYPE", "").partition(";")[0] != "application/json":
            raise ValueError
        body = json.loads(env["wsgi.input"].read(length))
        if not isinstance(body, dict):
            raise ValueError
        verify_admin_grant_headers(headers, body, expected_title_slug=MANIFEST["slug"], secret=secret)
    except GatewayAuthError as exc:
        raise Rejected(exc.status_code, exc.code, exc.message) from exc
    except (TypeError, ValueError, RecursionError) as exc:
        raise Rejected(400, "INVALID_REQUEST", "Expected a bounded JSON grant request.") from exc

    try:
        for key in ("grantId", "targetPlayerId", "adminPlayerId"):
            if str(UUID(body[key])) != body[key]:
                raise ValueError
        if not isinstance(body["reason"], str) or not 3 <= len(body["reason"].strip()) <= 280:
            raise ValueError
        if body.keys() - {"grantId", "adminPlayerId", "targetPlayerId", "titleSlug", "reason",
                          "resourceKey", "amount", "itemId", "characterId"}:
            raise ValueError
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        raise Rejected(400, "INVALID_REQUEST", "Invalid grant identifiers, reason or fields.") from exc

    key = body.get("resourceKey")
    if not isinstance(key, str) or key not in RESOURCES:
        raise Rejected(400, "UNKNOWN_RESOURCE", "Only declared balances can be credited.")
    if body.get("itemId") is not None:
        raise Rejected(400, "INVALID_ITEM_ID", "Inventory grants are disabled.")
    if body.get("characterId") is not None:
        raise Rejected(400, "CHARACTER_NOT_FOUND", "This Title has no character slots.")
    amount, rule = body.get("amount"), RESOURCES[key]
    if type(amount) is not int or not rule["minAmount"] <= amount <= rule["maxAmount"]:
        raise Rejected(400, "AMOUNT_OUT_OF_BOUNDS", "Amount is outside the declared grant range.")
    return body


def integer(value):
    # replenish_energy uses float floor division. Accept whole-valued floats only.
    if type(value) not in (int, float) or not 0 <= value <= 2147483647 or int(value) != value:
        raise ValueError
    return int(value)


def mana_cap(user, level):
    # empires-server.py mana_cap() and gamesettings-converted.json at 2065a43.
    if level < 20:
        return 0
    variant = integer(user["experiments"].get("empires_support_units_mana_maxcap", 0))
    start = (5, 5, 5, 7, 10, 10)[variant] if variant < 6 else 5
    maximum = (15, 15, 20, 15, 15, 20)[variant] if variant < 6 else 15
    return min(maximum, start + (level - 20) // 4)


def inspect_save(db, player_id, codec):
    row = db.execute("SELECT id + 10000, data FROM saves WHERE player_id=?", (player_id,)).fetchone()
    if not row or row[1] is None:
        raise Rejected(404, "GAME_SAVE_NOT_FOUND", "Initialize the island in game first.")
    try:
        # Decode plain MessagePack maps. Never rehydrate or migrate battle/backup objects here.
        save = codec.decode(row[1])
        user = save["user_object"]
        info = user["userInfo"]
        player, world = info["player"], info["world"]["resources"]
        if (player["uid"] != row[0] or not isinstance(save["quests"], list)
                or not save["save_version"] or type(player["level"]) is not int or player["level"] < 1):
            raise ValueError
        balances = {key: integer(world[key]) for key in WORLD}
        balances.update(cash=integer(player["cash"]), energy=integer(player["energy"]),
                        mana=integer(player["mana"]["value"]))
        return save, balances
    except (KeyError, TypeError, ValueError, RecursionError, AttributeError) as exc:
        raise Rejected(409, "INVALID_GAME_SAVE", "The saved island or its balances are invalid.") from exc


def credit(save, balances, key, amount):
    user = save["user_object"]
    info = user["userInfo"]
    player, world = info["player"], info["world"]["resources"]
    cap = min(RESOURCES[key]["maxTotalBalance"], 2147483647)
    after = balances[key] + amount
    try:
        if key == "energy":
            cap = min(cap, integer(player["energyMax"]))
            mirror = integer(world["energy"]) + amount
            if mirror > cap:
                raise Rejected(409, "BALANCE_CAP_EXCEEDED", "World energy would exceed the cap.")
        elif key == "mana":
            cap = min(cap, mana_cap(user, player["level"]))
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        raise Rejected(409, "INVALID_GAME_SAVE", "Cannot determine the native cap.") from exc
    if after > cap:
        raise Rejected(409, "BALANCE_CAP_EXCEEDED", f"Grant would exceed the {key} cap of {cap}.")
    if key in WORLD:
        world[key] = after
    elif key == "mana":
        player["mana"]["value"] = after
    else:
        player[key] = after
        if key == "energy":
            world["energy"] = mirror
    return after


def apply_grant(saves, body, codec):
    target, key, amount = body["targetPlayerId"], body["resourceKey"], body["amount"]
    grant_id, actor = body["grantId"], body["adminPlayerId"]
    with saves.player_lock(target), saves.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT actor, receipt FROM admin_grants WHERE grant_id=?",
                              (grant_id,)).fetchone()
        if previous:
            receipt = json.loads(previous[1])
            if (previous[0], receipt["targetPlayerId"], receipt["resourceKey"],
                    receipt["amountApplied"]) != (actor, target, key, amount):
                raise Rejected(409, "GRANT_ID_CONFLICT", "Grant ID was used for another operation.")
            return receipt | {"idempotentReplay": True}

        save, balances = inspect_save(db, target, codec)
        after = credit(save, balances, key, amount)
        receipt = {
            "ok": True, "grantId": grant_id, "idempotentReplay": False,
            "titleSlug": MANIFEST["slug"], "targetPlayerId": target,
            "resourceKey": key, "amountApplied": amount, "itemId": None, "characterId": None,
            "beforeBalance": balances[key], "afterBalance": after, "message": "Game Save updated.",
        }
        db.execute("UPDATE saves SET data=? WHERE player_id=?", (codec.encode(save), target))
        db.execute("INSERT INTO admin_grants(grant_id, actor, receipt) VALUES (?, ?, ?)",
                   (grant_id, actor, json.dumps(receipt)))
        return receipt


def handle(env, headers, secret, saves, codec):
    try:
        if env["PATH_INFO"] == CONFIG["endpoint"]:
            body = verify(env, headers, secret)
            return 200, apply_grant(saves, body, codec)
        target = env["fa.identity"].player_id
        with saves.player_lock(target), saves.connection() as db:
            _, balances = inspect_save(db, target, codec)
        return 200, {"balances": balances}
    except Rejected as exc:
        return exc.status, exc.body
    except sqlite3.Error:
        return 503, {"ok": False, "code": "STORAGE_ERROR", "message": "Game Save storage unavailable."}
