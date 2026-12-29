from html import escape
from urllib.parse import urlencode, urlsplit

from flash_arcade_adapter import GatewayAuthError, build_health_payload, verify_gateway_headers

from .game import playfish_uid, session_token
from .storage import validate_player

SLUG = "pet-society"
MAX_BODY = 2 * 1024 * 1024


def https_base(url: str) -> str:
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.query or parsed.fragment):
        raise ValueError("Expected an HTTPS base URL")
    return url.rstrip("/")


class Adapter:
    def __init__(self, game, secret, public_url, cdn_base, loader):
        if not secret.strip() or not loader:
            raise ValueError("Missing gateway secret or Flash loader")
        self.game = game
        self.secret = secret
        self.origin = https_base(public_url)
        self.cdn = https_base(cdn_base) + "/pet-society"
        self.loader = loader

    def index(self, identity):
        variables = urlencode({
            "pf_network": "facebook",
            "facebook_user_id": playfish_uid(identity.player_id),
            "pf_pets_debug": "false",
            "pf_deploy_version": "2259.13",
            "pf_manifest_url": self.cdn + "/res/iEZxrLoUmL",
            "pf_url": self.origin + "/api",
            "pf_session_id": session_token(identity),
        }, safe=":/")
        return f"""<!doctype html>
<html><head><meta charset="utf-8"><title>Pet Society</title></head>
<body style="background:black;text-align:center;margin:0">
<embed id="myFlashMovie" src="/loader.swf" type="application/x-shockwave-flash"
 width="860" height="700" allowFullScreen="true" flashvars="{escape(variables)}">
</body></html>"""

    def dispatch(self, method, path, headers, read_body):
        if (method, path) == ("GET", "/health"):
            code, data = build_health_payload(
                title_slug=SLUG, repo="https://github.com/DexterX12/mascotsociety",
                pinned_commit="1c6de79",
                checks={"storage": "ok" if self.game.store.check_writable() else "error"},
            )
            return data, code

        try:
            identity = verify_gateway_headers(headers, expected_title_slug=SLUG, secret=self.secret)
            validate_player(identity.player_id)
        except GatewayAuthError as exc:
            return {"error": exc.code}, exc.status_code
        except (ValueError, TypeError):
            return {"error": "Invalid gateway headers"}, 401

        if method == "GET" and path in ("/", "/index.html"):
            return self.index(identity), 200
        if method == "GET" and path == "/loader.swf":
            return self.loader, 200, {"Content-Type": "application/x-shockwave-flash"}
        if method == "POST" and path == "/_fa/reset":
            if headers.get("X-Confirm-Reset") != SLUG:
                return {}, 403
            self.game.reset(identity.player_id)
            return {}, 200
        if method == "POST" and path == "/api":
            content_type = headers.get("Content-Type", "").partition(";")[0].strip().lower()
            if content_type not in ("", "application/octet-stream", "application/x-amf"):
                return {}, 415
            body = read_body()
            if len(body) > MAX_BODY:
                return {}, 413
            try:
                reply = self.game.rpc(identity, body)
            except (EOFError, ValueError, IndexError, KeyError, OverflowError):
                return {}, 400
            return reply, 200, {"Content-Type": "application/octet-stream"}
        return {}, 404


def make_app(adapter):
    from flask import Flask, request

    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = MAX_BODY

    @app.before_request
    def route():
        return adapter.dispatch(request.method, request.path, request.headers, request.get_data)

    @app.after_request
    def no_cache(response):
        response.headers["Cache-Control"] = "private, no-store"
        return response

    return app
