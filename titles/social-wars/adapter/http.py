"""WSGI entry point shared by the container and the dependency-free tests."""

import json
import time
from html import escape
from http import HTTPStatus
from urllib.parse import parse_qsl, urlencode

from flash_arcade_adapter import (
    GatewayAuthError, build_health_payload, strip_untrusted_identity_fields,
    verify_gateway_headers,
)
from flash_arcade_adapter.auth import UNTRUSTED_IDENTITY_KEYS

from .grants import CONFIG, SLUG, admin_grant

DYNAMIC = "/dynamic/menvswomen/srvsexwars/"
STATIC = "/static/socialwars/"
LOADER = "flash/SWLoader.swf"
BASE = "flash/Basesec_1.5.4.swf"
MAX_BODY = 2 * 1024 * 1024


def gateway_headers(env):
    return {
        key[5:].replace("_", "-"): value
        for key, value in env.items() if key.startswith("HTTP_X_FA_")
    }


def authenticate(headers, secret):
    # The shared verifier treats omission like an empty list. Require the header.
    if "X-FA-FRIEND-IDS" not in headers:
        raise GatewayAuthError("MISSING_HEADERS", "Missing Friend list")
    try:
        return verify_gateway_headers(headers, expected_title_slug=SLUG, secret=secret)
    except (TypeError, ValueError) as error:
        raise GatewayAuthError("INVALID_HEADERS", "Invalid gateway headers") from error


def parameters(env, player_id):
    params = dict(parse_qsl(env.get("QUERY_STRING", ""), keep_blank_values=True))
    size = int(env.get("CONTENT_LENGTH") or 0)
    if not 0 <= size <= MAX_BODY:
        raise ValueError("Invalid body size")
    if size:
        body = env["wsgi.input"].read(size).decode("utf-8")
        mime = env.get("CONTENT_TYPE", "").split(";")[0].strip()
        if mime == "application/json":
            fields = json.loads(body)
            if not isinstance(fields, dict):
                raise ValueError("Expected JSON object")
            params.update(fields)
        elif mime == "application/x-www-form-urlencoded":
            params.update(parse_qsl(body, keep_blank_values=True))
        else:
            raise ValueError("Unsupported request type")
    params = strip_untrusted_identity_fields(params, player_id)
    params.update(user_key=player_id, fb_sig_user=player_id)
    return params


def command_data(params):
    data = params["data"]
    if isinstance(data, str):
        # The legacy client prefixes JSON with a 64-character digest and ';'.
        if not data.lstrip().startswith("{") and data[64:65] == ";":
            data = data[65:]
        data = json.loads(data)
    if not isinstance(data, dict) or not isinstance(data.get("commands"), list):
        raise ValueError("Expected a command batch")

    def clean(value):
        if isinstance(value, dict):
            return {k: clean(v) for k, v in value.items()
                    if k.lower() not in UNTRUSTED_IDENTITY_KEYS}
        if isinstance(value, list):
            return [clean(v) for v in value]
        return value

    # A pre-revocation request may already be in flight. Never accept a stale
    # flash_debug snapshot of absolute balances, even inside a normal batch.
    commands = [entry for entry in data["commands"] if entry[1] != "flash_debug"]
    return {
        "USERID": params["USERID"], "user_key": params["user_key"],
        "fb_sig_user": params["fb_sig_user"], "accessToken": "",
        **clean({key: data[key] for key in ("first_number", "publishActions", "ts", "tries")}),
        "commands": clean(commands),
    }


class Application:
    def __init__(self, game, secret, public_url, cdn, movies):
        if not secret or not public_url or not cdn:
            raise ValueError("Missing gateway secret, public URL or CDN")
        self.game = game
        self.secret = secret
        self.origin = public_url.rstrip("/")
        self.static_url = cdn.rstrip("/") + "/social-wars/"
        self.movies = movies

    def play(self, identity):
        player_id = identity.player_id
        self.game.store.load_or_create(player_id)
        friends = [{"uid": n["pid"], "pic_square": n["pic"]}
                   for n in self.game.neighbors(identity)]
        source = self.origin + STATIC + LOADER + "?swftoload=" + self.origin + STATIC + BASE
        variables = urlencode({
            "spdebug": "notnull", "staticUrl": self.static_url,
            "dynamicUrl": self.origin + DYNAMIC, "skiphash12341": "notnull",
            "fb_sig_user": player_id, "user_key": player_id, "language": "en",
            "accessToken": "", "sex": "m", "lastLoggedIn": 0, "dailyBonus": 0,
            "friendsInfo": json.dumps(friends), "serverTime": int(time.time()),
            "forceSyncError": 1, "forceAttackReload": 0, "forceQuestReload": 0,
        })
        return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Social Wars</title>
<style>body {{margin:0;background:#161c1b;display:grid;place-items:center;height:100vh}}</style>
<embed id="swf" name="se" type="application/x-shockwave-flash"
 width="1090" height="600" allowFullScreen="true" quality="high"
 src="{escape(source)}" flashvars="{escape(variables)}">
</html>"""

    def dispatch(self, env):
        path, method = env["PATH_INFO"], env["REQUEST_METHOD"]
        if (method, path) == ("GET", "/health"):
            return build_health_payload(
                title_slug=SLUG, repo="https://github.com/AcidCaos/socialwarriors",
                pinned_commit="c3fceeb", checks={
                    "storage": "ok" if self.game.store.check_writable() else "error",
                    "assets": "ok" if LOADER in self.movies and BASE in self.movies else "error",
                },
            )
        headers = gateway_headers(env)
        if (method, path) == ("POST", CONFIG["endpoint"]):
            return admin_grant(env, headers, self.secret, self.game.store)
        identity = authenticate(headers, self.secret)
        if method == "GET":
            if path == "/play.html":
                return 200, self.play(identity)
            if path == "/null":
                return 302, ""
            if path.startswith(STATIC) and path[len(STATIC):] in self.movies:
                return 200, self.movies[path[len(STATIC):]]
            if path == DYNAMIC + "get_game_config.php":
                return 200, self.game.config()
        if method == "POST" and path == "/_fa/reset":
            if env.get("HTTP_X_CONFIRM_RESET") != SLUG:
                return 403, {}
            self.game.store.reset_save(identity.player_id)
            return 200, {"result": "success"}
        if method != "POST" or not path.startswith(DYNAMIC):
            return 404, {}
        endpoint = path[len(DYNAMIC):]
        if endpoint in ("track_game_status.php", "sync_error_track.php", "alliance/"):
            return 200, {} if endpoint == "alliance/" else ""
        if endpoint == "get_player_info.php":
            params = parameters(env, identity.player_id)
            if "user" not in params:
                return 200, self.game.player_info(identity)
            visit = self.game.visit(identity, str(params["user"]), int(params.get("map", 0)))
            return (200, visit) if visit else (404, {})
        if endpoint == "command.php":
            params = parameters(env, identity.player_id)
            self.game.execute(identity, command_data(params))
            return 200, {"result": "success"}
        return 404, {}

    def __call__(self, env, start_response):
        try:
            status, body = self.dispatch(env)
        except GatewayAuthError as error:
            status, body = error.status_code, {"error": error.code}
        except (ValueError, TypeError, KeyError, IndexError, RecursionError):
            status, body = 400, {"error": "Invalid request"}
        except OSError:
            status, body = 503, {"error": "Storage unavailable"}

        if isinstance(body, bytes):
            mime = "application/x-shockwave-flash"
        elif isinstance(body, str):
            mime = "text/html; charset=utf-8"
            body = body.encode()
        else:
            mime = "application/json"
            body = json.dumps(body).encode()
        headers = [("Content-Type", mime), ("Content-Length", str(len(body))),
                   ("Cache-Control", "no-store")]
        if status == 302:
            headers.append(("Location", "/play.html"))
        start_response(f"{status} {HTTPStatus(status).phrase}", headers)
        return [body]
