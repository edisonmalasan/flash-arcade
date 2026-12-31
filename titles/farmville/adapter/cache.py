"""Bounded cache of public game files, only consulted after gateway verification."""

import gzip
import hashlib
import threading
from collections import OrderedDict
from concurrent.futures import Future
from time import monotonic

MAX_BYTES = 64 * 1024 * 1024
MAX_ENTRIES = 2048
MAX_AGE = 86400
TEXT = (".xml", ".json", ".js", ".css", ".txt", ".svg")


def accepts_gzip(header):
    wildcard = False
    for coding in header.lower().split(","):
        name, _, params = coding.strip().partition(";")
        try:
            allowed = 0 < float(params.strip().removeprefix("q=") or "1") <= 1
        except ValueError:
            allowed = False
        if name.strip() == "gzip":
            return allowed
        if name.strip() == "*":
            wildcard = allowed
    return wildcard


class AssetCache:
    def __init__(self):
        self.lock = threading.Lock()
        self.entries = OrderedDict()
        self.pending = {}
        self.size = 0

    def _get(self, key, load):
        with self.lock:
            hit = self.entries.get(key)
            if hit:
                expires, result = hit
                if monotonic() < expires:
                    self.entries.move_to_end(key)
                    return result
                del self.entries[key]
                self.size -= len(result[2])
            pending = self.pending.get(key)
            if pending is None:
                self.pending[key] = future = Future()
        if pending is not None:
            return pending.result()

        # Share one cold fetch with concurrent requests, never hold the lock over I/O.
        try:
            result = load()
            status, _, data, _ = result
            with self.lock:
                if status == 200 and len(data) <= MAX_BYTES:
                    self.entries[key] = monotonic() + MAX_AGE, result
                    self.size += len(data)
                    while self.size > MAX_BYTES or len(self.entries) > MAX_ENTRIES:
                        _, (_, evicted) = self.entries.popitem(last=False)
                        self.size -= len(evicted[2])
            future.set_result(result)
            return result
        except BaseException as exc:
            future.set_exception(exc)
            raise
        finally:
            with self.lock:
                del self.pending[key]

    def serve(self, path, env, extra, read):
        vary = path.lower().endswith(TEXT)
        compress = vary and accepts_gzip(env.get("HTTP_ACCEPT_ENCODING", ""))

        def load():
            status, mime, data = read(path)
            headers = []
            if status == 200:
                if path == "/masterysigns/v1/masterysign_items.amf.gz":
                    headers.append(("Content-Encoding", "gzip"))
                if vary:
                    headers.append(("Vary", "Accept-Encoding"))
                if compress and len(data) >= 1024:
                    data = gzip.compress(data, compresslevel=3, mtime=0)
                    headers.append(("Content-Encoding", "gzip"))
                headers.append(("ETag", '"' + hashlib.sha256(data).hexdigest() + '"'))
            return status, mime, data, headers

        status, mime, data, headers = self._get((path, compress), load)
        if status == 200:
            extra.extend(headers)
            extra.append(("Cache-Control", f"private, max-age={MAX_AGE}"))
            tag = dict(headers)["ETag"]
            if any(t.strip().removeprefix("W/") in ("*", tag)
                   for t in env.get("HTTP_IF_NONE_MATCH", "").split(",")):
                return 304, mime, b""
        return status, mime, data
