"""Allowlisted routes in place of the upstream Flask session and save picker."""

import json
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qsl

from flash_arcade_adapter import (
    GatewayAuthError, build_health_payload, strip_untrusted_identity_fields,
    verify_gateway_headers,
)
from flash_arcade_adapter.storage import SAFE_PLAYER_ID_RE

from .grants import handle_grant
from .host import DYNAMIC, STATIC, asset, base_url, local_asset, play_html

MANIFEST = json.loads((Path(__file__).resolve().parents[1] / "title.manifest.json").read_bytes())
SLUG = MANIFEST["slug"]
MAX_BODY = 2 * 1024 * 1024


def authenticate(headers, secret):
    if "X-FA-FRIEND-IDS" not in headers:
        raise GatewayAuthError("MISSING_HEADERS", "Missing Friend list")
    identity = verify_gateway_headers(headers, expected_title_slug=SLUG, secret=secret)
    if not all(SAFE_PLAYER_ID_RE.fullmatch(pid)
               for pid in (identity.player_id, *identity.friend_ids)):
        raise GatewayAuthError("INVALID_ID", "Invalid Player ID", 403)
    return identity


def parameters(env, player_id):
    params = dict(parse_qsl(env.get("QUERY_STRING", ""), max_num_fields=128))
    if env["REQUEST_METHOD"] == "POST":
        size = int(env.get("CONTENT_LENGTH") or 0)
        if not 0 <= size <= MAX_BODY:
            raise ValueError("Invalid body size")
        raw = env["wsgi.input"].read(size)
        media = env.get("CONTENT_TYPE", "").partition(";")[0].lower()
        if media == "application/json":
            body = json.loads(raw)
            if not isinstance(body, dict):
                raise ValueError("Expected object")
            params.update(body)
        elif media == "application/x-www-form-urlencoded":
            params.update(parse_qsl(raw.decode(), max_num_fields=128))
        elif raw:
            raise ValueError("Unsupported content type")
    clean = strip_untrusted_identity_fields(params, player_id)
    clean.update(user_key=player_id, fb_sig_user=player_id)
    return clean


def command_batch(data):
    # Only cmd/args reach upstream. The legacy 64-character prefix is framing,
    # never authentication. Discard client IDs, tokens and extra envelope keys.
    if isinstance(data, str):
        prefix, sep, payload = data.partition(";")
        if not sep or len(prefix) != 64:
            raise ValueError("Invalid command frame")
        data = json.loads(payload)
    commands = data["commands"]
    if not isinstance(commands, list):
        raise ValueError("Expected command list")
    batch = []
    for item in commands:
        cmd, args = item["cmd"], item["args"]
        if not isinstance(cmd, str) or not isinstance(args, list):
            raise ValueError("Invalid command")
        batch.append({"cmd": cmd, "args": args})
    return {"commands": batch}


class Application:
    def __init__(self, villages, command, config, *, secret, origin, cdn, local_asset_dir=None):
        if not secret.strip():
            raise ValueError("Missing gateway secret")
        self.villages = villages
        self.command = command
        self.config = json.dumps(config, separators=(",", ":")).encode()
        self.secret = secret
        self.origin = base_url(origin, origin=True)
        self.cdn = base_url(cdn)
        self.local_asset_dir = Path(local_asset_dir).resolve() if local_asset_dir else None

    def __call__(self, env, start_response):
        def respond(status, payload=None, media="application/json", extra=()):
            body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            start_response(f"{status} {HTTPStatus(status).phrase}", [
                ("Content-Type", media), ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"), *extra,
            ])
            return [body]

        path, method = env["PATH_INFO"], env["REQUEST_METHOD"]
        store = self.villages.store
        if path == "/health" and method == "GET":
            upstream = MANIFEST["upstream"]
            return respond(*build_health_payload(
                title_slug=SLUG, repo=upstream["repo"], pinned_commit=upstream["pinnedCommit"],
                checks={"storage": "ok" if store.check_writable() else "error"},
            ))
        headers = {k[5:].replace("_", "-"): v for k, v in env.items() if k.startswith("HTTP_X_FA_")}
        if path == MANIFEST["adminGrants"]["endpoint"]:
            return respond(*handle_grant(env, headers, store, self.secret, MANIFEST))
        try:
            identity = authenticate(headers, self.secret)
        except GatewayAuthError as exc:
            return respond(exc.status_code, {"error": exc.code})
        except (ValueError, TypeError):
            return respond(401)

        pid = identity.player_id
        if method == "GET" and path == "/play.html":
            store.load_or_create(pid)
            friends = self.villages.fb_friends_str(identity)
            return respond(200, play_html(self.origin, identity, friends), "text/html; charset=utf-8")
        if method == "GET" and path == "/null":
            return respond(302, b"", extra=[("Location", "/play.html")])
        if method == "GET" and (path.startswith(STATIC) or path == "/img/profile/1025.png"):
            rel = path.removeprefix(STATIC).lstrip("/")
            if self.local_asset_dir:
                result = local_asset(self.local_asset_dir, rel, start_response)
                return result if result is not None else respond(404)
            try:
                result = asset(self.cdn, rel, start_response)
            except OSError:
                return respond(502)
            return result if result is not None else respond(404)
        if method == "POST" and path == "/_fa/reset":
            try:
                confirmed = parameters(env, pid).get("confirmed")
            except (ValueError, RecursionError):
                return respond(400)
            if confirmed is not True:
                return respond(400)
            store.reset_save(pid)
            return respond(200, {"result": "success"})

        if not path.startswith(DYNAMIC) or method not in ("GET", "POST"):
            return respond(404)
        endpoint = path[len(DYNAMIC):]
        if endpoint == "get_game_config.php":
            return respond(200, self.config)
        if endpoint in ("track_game_status.php", "sync_error_track.php"):
            return respond(200, b"")
        if endpoint == "get_continent_ranking.php":
            rows = [{"posicion": i, "nivel": 0} for i in range(8)]
            if "1111" in self.villages.npcs:
                rows[0].update(nivel=1, user_id=1111)
            return respond(200, {"world_id": 0, "continent": rows})

        try:
            params = parameters(env, pid)
            if endpoint == "get_player_info.php":
                target = str(params.get("user", pid))
                info = self.villages.player_info(identity, target, int(params.get("map", 0)))
                return respond(200, info) if info is not None else respond(404)
            if endpoint == "command.php" and method == "POST":
                batch = command_batch(params["data"])
                store.mutate(pid, lambda save: self.command(save, batch))
                return respond(200, {"result": "success"})
        except (KeyError, IndexError, ValueError, TypeError, ArithmeticError, RecursionError):
            return respond(400, {"error": "INVALID_REQUEST"})
        return respond(404)
