"""Private caching for authenticated, player-independent responses only."""

import gzip
import hashlib
import json


def cache_headers(etag, *, config=False):
    policy = "private, no-cache" if config else "private, max-age=86400"
    headers = [("Cache-Control", policy)]
    if etag:
        headers.append(("ETag", etag))
    if config:
        headers.append(("Vary", "Accept-Encoding"))
    return headers


def not_modified(env, headers):
    if env["REQUEST_METHOD"] != "GET":
        return False
    etag = dict(headers).get("ETag", "").removeprefix("W/")
    for tag in env.get("HTTP_IF_NONE_MATCH", "").split(","):
        tag = tag.strip()
        if tag == "*" or (etag and tag.removeprefix("W/") == etag):
            return True
    return False


def accepts_gzip(value):
    wildcard = False
    for entry in value.lower().split(","):
        coding, *params = entry.split(";")
        enabled = True
        for param in params:
            name, _, weight = param.partition("=")
            if name.strip() == "q":
                try:
                    enabled = 0 < float(weight) <= 1
                except ValueError:
                    enabled = False
        if coding.strip() == "gzip":
            return enabled
        if coding.strip() == "*":
            wildcard = enabled
    return wildcard


class GameConfig:
    def __init__(self, config):
        raw = json.dumps(config, separators=(",", ":")).encode()
        self.variants = {}
        for compressed, body in [(False, raw), (True, gzip.compress(raw, compresslevel=5, mtime=0))]:
            etag = f'"{hashlib.sha256(body).hexdigest()}"'
            self.variants[compressed] = body, cache_headers(etag, config=True)

    def respond(self, env, start_response):
        compressed = accepts_gzip(env.get("HTTP_ACCEPT_ENCODING", ""))
        body, headers = self.variants[compressed]
        if not_modified(env, headers):
            start_response("304 Not Modified", headers.copy())
            return []
        fields = headers + [("Content-Type", "application/json"), ("Content-Length", str(len(body)))]
        if compressed:
            fields.append(("Content-Encoding", "gzip"))
        start_response("200 OK", fields)
        return [body]
