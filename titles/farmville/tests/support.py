import io
import json
import sys
from pathlib import Path
from uuid import uuid4

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from flash_arcade_adapter import sign_admin_grant_headers, sign_gateway_headers

ALICE = "11111111-1111-4111-8111-111111111111"
BOB = "22222222-2222-4222-8222-222222222222"
CAROL = "33333333-3333-4333-8333-333333333333"
SECRET = "test-only-gateway-key"


def signed(uid=ALICE, friends=(), slug="farmville", timestamp=None):
    return sign_gateway_headers(
        player_id=uid, player_name="Alice" if uid == ALICE else "Farmer",
        player_role="Player", title_slug=slug, session_id="title-session",
        friend_ids=friends, secret=SECRET, timestamp=timestamp,
    )


def request(app, path, headers=None, method="GET", body=b"", query="", content_type=""):
    env = {
        "REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(body)), "CONTENT_TYPE": content_type, "wsgi.input": io.BytesIO(body),
        "HTTP_COOKIE": f"UID={BOB}; session_id={BOB}",
    }
    env.update({"HTTP_" + k.upper().replace("-", "_"): v for k, v in (headers or {}).items()})
    statuses = []
    data = b"".join(app(env, lambda status, headers: statuses.append(int(status.split()[0]))))
    return statuses[0], data


def grant_body(key="gold", amount=1, **changes):
    return {
        "grantId": str(uuid4()), "titleSlug": "farmville", "targetPlayerId": ALICE,
        "adminPlayerId": CAROL, "resourceKey": key, "amount": amount,
        "itemId": None, "characterId": None, "reason": "Test restoration", **changes,
    }


def grant_headers(body, timestamp=None):
    return sign_admin_grant_headers(
        grant_id=body["grantId"], title_slug=body["titleSlug"], admin_player_id=body["adminPlayerId"],
        target_player_id=body["targetPlayerId"], resource_key=body["resourceKey"], amount=body["amount"],
        item_id=body.get("itemId"), character_id=body.get("characterId"), secret=SECRET, timestamp=timestamp,
    )


def grant(app, body, headers=None):
    status, raw = request(app, "/_fa/internal/admin-grant",
                          grant_headers(body) if headers is None else headers, "POST",
                          json.dumps(body).encode(), content_type="application/json")
    return status, json.loads(raw)
