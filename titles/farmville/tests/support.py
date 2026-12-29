import io
import sys
from pathlib import Path

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from flash_arcade_adapter import sign_gateway_headers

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


def request(app, path, headers=None, method="GET", body=b"", query=""):
    env = {
        "REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(body)), "wsgi.input": io.BytesIO(body),
        "HTTP_COOKIE": f"UID={BOB}; session_id={BOB}",
    }
    env.update({"HTTP_" + k.upper().replace("-", "_"): v for k, v in (headers or {}).items()})
    statuses = []
    data = b"".join(app(env, lambda status, headers: statuses.append(int(status.split()[0]))))
    return statuses[0], data
