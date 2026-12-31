"""WSGI boundary outside Flask session handling and Socket.IO."""

import json
from http import HTTPStatus

from flash_arcade_adapter import GatewayAuthError, build_health_payload, verify_gateway_headers
from . import grants

SLUG = "empires-and-allies"
REPO = "https://github.com/AcidCaos/raisetheempires"
PIN = "2065a43"
FILES = "/files/empire-s.assets.zgncdn.com/assets/109338/"
AMF = "127.0.0.1flashservices/gateway.php"
GATEWAYS = {"/" + AMF, FILES + AMF}
STATS = {"/127.0.0.1record_stats.php", FILES + "127.0.0.1record_stats.php"}
PAGES = {"/home.html", "/ruffle.html"}
STATIC = {
    FILES + "ZGame.109338.swf", FILES + "ZGame.109338_ruffle.swf",
    "/gameSettings.xml", "/127.0.0.1gameSettings.xml", "/127.0.0.1questSettings.xml",
    "/127.0.0.1en_US.xml", "/js/empires.js",
}


def reply(start_response, status, body=None):
    payload = json.dumps(body).encode() if body is not None else b""
    start_response(f"{status} {HTTPStatus(status).phrase}", [
        ("Content-Type", "application/json"), ("Cache-Control", "no-store"),
    ])
    return [payload]


class Gateway:
    def __init__(self, app, saves, secret, *, codec):
        if not secret:
            raise ValueError("FA_GATEWAY_HMAC_SECRET is required")
        self.app, self.saves, self.secret = app, saves, secret
        self.codec = codec

    def __call__(self, env, start_response):
        method, path = env["REQUEST_METHOD"], env["PATH_INFO"]
        if method == "GET" and path == "/health":
            status, payload = build_health_payload(
                title_slug=SLUG, repo=REPO, pinned_commit=PIN,
                checks={"storage": "ok" if self.saves.writable() else "error"},
            )
            return reply(start_response, status, payload)

        headers = {k[5:].replace("_", "-"): v for k, v in env.items() if k.startswith("HTTP_X_FA_")}
        if path == grants.CONFIG["endpoint"] and method == "POST":
            return reply(start_response, *grants.handle(env, headers, self.secret, self.saves, self.codec))
        if "X-FA-FRIEND-IDS" not in headers:
            return reply(start_response, 401)
        try:
            identity = verify_gateway_headers(headers, expected_title_slug=SLUG, secret=self.secret)
        except GatewayAuthError as error:
            return reply(start_response, error.status_code)
        except (TypeError, ValueError):
            return reply(start_response, 401)

        env.pop("HTTP_COOKIE", None)
        env["QUERY_STRING"] = ""
        env["fa.identity"] = identity
        if method == "GET" and path == "/_fa/balances":
            return reply(start_response, *grants.handle(env, headers, self.secret, self.saves, self.codec))

        if method == "POST" and path == "/_fa/reset":
            if env.get("HTTP_X_CONFIRM_RESET") != SLUG:
                return reply(start_response, 403)
            self.saves.reset(identity)
            return reply(start_response, 204)

        if (method == "GET" and path in PAGES) or (method == "POST" and path in GATEWAYS):
            if method == "POST" and env.get("CONTENT_TYPE", "").partition(";")[0].lower() not in {
                "application/x-amf", "application/octet-stream",
            }:
                return reply(start_response, 415)
            # Flask opens and commits the session inside wsgi_app, before returning its iterable.
            with self.saves.player_lock(identity.player_id):
                env["fa.zid"], env["fa.data"] = self.saves.load(identity)
                return self.app(env, start_response)

        if method in {"GET", "HEAD"} and (
            path in STATIC or path.startswith(("/img/", "/css/", "/js/ruffle/", "/assets/", "/nullassets/"))
        ):
            env["fa.static"] = True
            return self.app(env, start_response)
        if method in {"GET", "POST"} and path in STATS:
            return reply(start_response, 204)
        return reply(start_response, 404)
