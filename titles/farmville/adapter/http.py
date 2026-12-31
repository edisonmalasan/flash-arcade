"""WSGI boundary. No upstream routes or client cookies reach the Emulator."""

import json
from http import HTTPStatus

from flash_arcade_adapter import GatewayAuthError, build_health_payload, verify_gateway_headers

from .cache import AssetCache
from .farms import bind_batch, validate_id
from .grants import CONFIG, admin_grant

MAX_BODY = 2 * 1024 * 1024
GATEWAY = "/flashservices/gateway.php"


def needs_neighbors(command):
    name = command["functionName"]
    if name == "WorldService.performAction":
        return command["params"][0] == "neighborAct"
    return name in ("UserService.initUser", "UserService.postInit", "WorldService.loadNeighborWorld")


class Application:
    def __init__(self, secret, farms, assets, runtime):
        if not secret.strip():
            raise ValueError("Missing FA_GATEWAY_HMAC_SECRET")
        self.secret = secret
        self.farms = farms
        self.assets = assets
        self.cache = AssetCache()
        self.runtime = runtime

    def __call__(self, env, start_response):
        method, path = env["REQUEST_METHOD"], env["PATH_INFO"]
        extra = []
        headers = {k[5:].replace("_", "-"): v for k, v in env.items() if k.startswith("HTTP_X_FA_")}
        if method == "POST" and path == CONFIG["endpoint"]:
            status, payload = admin_grant(env, headers, self.secret, self.farms)
            mime, data = "application/json", json.dumps(payload).encode()
        elif method == "GET" and path == "/health":
            status, payload = build_health_payload(
                title_slug="farmville", repo="https://github.com/AcidCaos/farmvillage",
                pinned_commit="2dc25ca",
                checks={
                    "storage": "ok" if self.farms and self.farms.store.check_writable() else "error",
                    "assets": "ok" if self.runtime and self.assets.ready() else "error",
                },
            )
            mime, data = "application/json", json.dumps(payload).encode()
        else:
            try:
                identity = verify_gateway_headers(headers, expected_title_slug="farmville", secret=self.secret)
                validate_id(identity.player_id)
                for uid in identity.friend_ids:
                    validate_id(uid)
            except GatewayAuthError as exc:
                status, mime, data = exc.status_code, "text/plain", b""
            except (ValueError, TypeError):
                status, mime, data = 401, "text/plain", b""
            else:
                try:
                    status, mime, data = self.route(method, path, identity, env, extra)
                except PermissionError:
                    status, mime, data = 403, "text/plain", b""
                except (KeyError, IndexError, TypeError, ValueError, RecursionError):
                    status, mime, data = 400, "text/plain", b""
                except OSError:
                    status, mime, data = 503, "text/plain", b""

        if not any(name == "Cache-Control" for name, _ in extra):
            extra.append(("Cache-Control", "private, no-store"))
        if status != 304:
            extra.extend([("Content-Type", mime), ("Content-Length", str(len(data)))])
        start_response(f"{status} {HTTPStatus(status).phrase}", [
            ("X-Content-Type-Options", "nosniff"), *extra,
        ])
        return [data]

    def route(self, method, path, identity, env, extra):
        if path == "/proxy":
            return 403, "text/plain", b""
        if not self.runtime or not self.farms:
            return 503, "text/plain", b""
        if method == "GET":
            if path == "/play.html":
                return 200, "text/html; charset=utf-8", self.farms.run(identity, self.runtime.render)
            if (path in ("/crossdomain.xml", "/masterysigns/v1/masterysign_items.amf.gz")
                    or path.startswith(("/assets/", "/embeds/", "/xml/", "/assethash/", "/img/"))):
                return self.cache.serve(path, env, extra, self.assets.read)
        if method == "POST":
            if path == "/_fa/reset":
                if env.get("HTTP_X_CONFIRM_RESET") != "farmville" or int(env.get("CONTENT_LENGTH") or 0):
                    raise PermissionError
                self.farms.reset(identity)
                return 204, "text/plain", b""
            if path == GATEWAY:
                size = int(env.get("CONTENT_LENGTH") or 0)
                if not 0 < size <= MAX_BODY:
                    return 413, "text/plain", b""
                key, body = self.runtime.decode(env["wsgi.input"].read(size))
                header, commands = bind_batch(body, identity.player_id)
                social = any(needs_neighbors(c) for c in commands)
                result = self.farms.run(
                    identity, lambda uid: self.runtime.dispatch(key, header, commands), social=social
                )
                return 200, "application/x-amf", result
            if path in ("/report_exception.php", "/record_stats.php", "/report_log.php", "/cb.php"):
                return 200, "application/json", b"{}"
        return 404, "text/plain", b""
