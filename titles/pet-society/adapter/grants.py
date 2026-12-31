"""Signed Admin Grants against an existing native Playfish profile."""

import json
from pathlib import Path

from flash_arcade_adapter import GatewayAuthError, verify_admin_grant_headers

from .game import playfish_uid
from .storage import validate_player

TITLE = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((TITLE / "title.manifest.json").read_bytes())
CONFIG = MANIFEST["adminGrants"]
LIMITS = {item["key"]: item for item in CONFIG["resources"]}
FIELDS = {"coins": "credits", "cash": "cash", "coin_shovels": "coinShovels",
          "cash_shovels": "cashShovels", "level": "petLevel"}
# Client level_rewards (assets/fUgiaQyt6G), indexed by the zero-based petLevel
# saved by copyToUserInfo. The level icon displays this index plus one.
PAW_POINTS = (
    0, 20, 50, 100, 250, 500, 750, 1_000, 1_500, 2_000,
    2_500, 3_000, 3_500, 4_000, 4_500, 5_000, 6_000, 7_000, 8_000, 9_000,
    10_000, 11_000, 12_000, 14_000, 18_000, 24_000, 32_000, 42_000, 54_000, 68_000,
    84_000, 102_000, 122_000, 144_000, 166_000, 188_000, 210_000, 232_000, 254_000, 276_000,
    298_000, 310_000, 332_000, 354_000, 376_000, 398_000, 420_000, 442_000, 464_000, 486_000,
    508_000, 530_000, 552_000, 574_000, 596_000, 618_000, 640_000, 662_000, 684_000, 706_000,
    728_000, 750_000, 772_000, 794_000, 816_000, 838_000, 860_000, 882_000, 904_000, 926_000,
    948_000, 970_000, 992_000, 1_014_000, 1_036_000, 1_058_000, 1_080_000, 1_102_000, 1_124_000, 1_146_000,
    1_168_000, 1_190_000, 1_212_000, 1_234_000, 1_256_000, 1_278_000, 1_300_000, 1_322_000, 1_344_000, 1_366_000,
    1_388_000, 1_410_000, 1_432_000, 1_454_000, 1_476_000, 1_498_000, 1_520_000, 1_542_000, 1_564_000, 1_586_000,
)
IDENTIFIERS = ("grantId", "adminPlayerId", "targetPlayerId")
OPERATION = (*IDENTIFIERS, "resourceKey", "amount")


class GrantError(Exception):
    def __init__(self, code, message, status=400):
        self.response = {"ok": False, "code": code, "message": message}, status


def validate(body):
    if body.keys() - {*OPERATION, "titleSlug", "reason", "itemId", "characterId"}:
        raise GrantError("INVALID_REQUEST", "Unexpected grant fields.")
    for field in IDENTIFIERS:
        validate_player(body.get(field))
    reason = body.get("reason")
    if not isinstance(reason, str) or not 3 <= len(reason.strip()) <= 280:
        raise GrantError("INVALID_REASON", "A reason of 3 to 280 characters is required.")
    if body.get("itemId") is not None or body.get("characterId") is not None:
        raise GrantError("INVALID_SELECTOR", "No item or character selectors are supported.")
    key = body.get("resourceKey")
    if not CONFIG["supported"] or not isinstance(key, str) or key not in FIELDS or key not in LIMITS:
        raise GrantError("UNKNOWN_RESOURCE", "Resource is not grantable.")
    amount = body.get("amount")
    if type(amount) is not int or not LIMITS[key]["minAmount"] <= amount <= LIMITS[key]["maxAmount"]:
        raise GrantError("AMOUNT_OUT_OF_BOUNDS", "Amount outside the declared limits.")


def apply_grant(game, request, saved):
    key = request["resourceKey"]
    uid = playfish_uid(request["targetPlayerId"])
    try:
        # The upstream reader tolerates truncated data. Require the full seed
        # field mask, matching owner and lossless native serialization.
        profile = game._decode(saved)
        if (profile.user.id != game.network_uid(2, str(uid), uid)
                or profile.user.profileFields != 127
                or {npc.id for npc in profile.friends} != game.npc_ids
                or profile.serialize() != saved):
            raise ValueError
        owner = profile if key == "cash" else profile.user
        field = FIELDS[key]
        value = getattr(owner, field)
        if type(value) is not int or not 0 <= value <= 0x7fffffff:
            raise ValueError
        if key == "level":
            if (value >= len(PAW_POINTS) or type(owner.petPoints) is not int
                    or not 0 <= owner.petPoints <= 0x7fffffff):
                raise ValueError
            before = value + 1
            after = request["amount"]
            changes = {field: after - 1, "petPoints": PAW_POINTS[after - 1]}
        else:
            before = value
            after = before + request["amount"]
            changes = {field: after}
        if after > min(0x7fffffff, LIMITS[key]["maxTotalBalance"]):
            raise GrantError("BALANCE_CAP_EXCEEDED", "Result exceeds the balance cap.", 409)
        original = {name: getattr(owner, name) for name in changes}
        for name, target in changes.items():
            setattr(owner, name, target)
        updated = profile.serialize()
        # Reverse only the grant in a fresh decode. Every original byte must return.
        check = game._decode(updated)
        changed = check if key == "cash" else check.user
        if check.serialize() != updated:
            raise ValueError
        for name, target in changes.items():
            if getattr(changed, name) != target:
                raise ValueError
            setattr(changed, name, original[name])
        if check.serialize() != saved:
            raise ValueError
        return updated, before
    except (EOFError, ValueError, TypeError, AttributeError, LookupError, OverflowError, OSError):
        raise GrantError("GAME_SAVE_NOT_FOUND", "No valid Game Save for this Player.", 404) from None


def admin_grant(game, secret, headers, raw):
    try:
        if not 0 < len(raw) <= 16384:
            raise ValueError
        body = json.loads(raw)
        if not isinstance(body, dict):
            raise ValueError
        try:
            verify_admin_grant_headers(headers, body, expected_title_slug=MANIFEST["slug"], secret=secret)
        except (ValueError, TypeError):
            raise GrantError("INVALID_HEADERS", "Malformed grant headers.", 401) from None
        if headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            raise ValueError
        validate(body)
        request = {field: body[field] for field in OPERATION}
        record, replay = game.store.grant(request, lambda saved: apply_grant(game, request, saved))
        if record is None:
            raise GrantError("GAME_SAVE_NOT_FOUND", "Launch the Title first.", 404)
        if any(record[field] != value for field, value in request.items()):
            raise GrantError("GRANT_ID_CONFLICT", "Grant ID already used for another operation.", 409)
        return {
            "ok": True, "grantId": request["grantId"], "idempotentReplay": replay,
            "titleSlug": MANIFEST["slug"], "targetPlayerId": request["targetPlayerId"],
            "resourceKey": request["resourceKey"], "amountApplied": request["amount"],
            "itemId": None, "characterId": None, "beforeBalance": record["before"],
            "afterBalance": (record["amount"] if record["resourceKey"] == "level"
                             else record["before"] + record["amount"]),
            "message": "Grant already applied." if replay else "Grant applied.",
        }, 200
    except GatewayAuthError as exc:
        return {"ok": False, "code": exc.code, "message": exc.message}, exc.status_code
    except GrantError as exc:
        return exc.response
    except (ValueError, TypeError, RecursionError):
        return {"ok": False, "code": "INVALID_REQUEST", "message": "Malformed grant request."}, 400
    except OSError:
        return {"ok": False, "code": "STORAGE_UNAVAILABLE", "message": "Cannot persist grant."}, 503
