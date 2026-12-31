"""Response policy for the authenticated, read-only game asset tree."""

import gzip
from collections import OrderedDict
from threading import Lock

from flask import request

# Keep the settings, locale and Ruffle runtime hot without retaining the asset tree.
MAX_BYTES = 16 * 1024 * 1024
COMPRESSIBLE = (".xml", ".json", ".html", ".js", ".css", ".svg", ".wasm", ".txt")


def conditional_file():
    # Compressed and identity bytes have distinct strong validators. Defer
    # conditional requests until we have selected the representation. Werkzeug
    # still serves byte ranges directly from the original file.
    return "Range" in request.headers or not request.path.lower().endswith(COMPRESSIBLE)


class AssetResponses:
    def __init__(self):
        self.lock = Lock()
        self.cache = OrderedDict()
        self.size = 0

    def compressed(self, key, response):
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return self.cache[key]

        # Do not hold the cache lock across file I/O or gzip.
        data = gzip.compress(response.get_data(), compresslevel=3, mtime=0)
        with self.lock:
            if key not in self.cache and len(data) <= MAX_BYTES:
                while self.size + len(data) > MAX_BYTES:
                    self.size -= len(self.cache.popitem(last=False)[1])
                self.cache[key] = data
                self.size += len(data)
        return data

    def __call__(self, response):
        if request.environ.get("fa.static") and response.status_code in (200, 206, 304):
            if request.path.lower().endswith(COMPRESSIBLE):
                response.vary.add("Accept-Encoding")
                if response.status_code == 200 and not conditional_file():
                    self.negotiate(response)
            if response.status_code in (200, 206, 304):
                response.headers["Cache-Control"] = "private, max-age=86400"
                return response
        response.headers["Cache-Control"] = "no-store"
        return response

    def negotiate(self, response):
        etag, _ = response.get_etag()
        use_gzip = (etag and request.accept_encodings["gzip"]
                    and 500 <= (response.content_length or 0) <= MAX_BYTES)
        if use_gzip:
            response.set_etag(etag + "-gzip3")
        response.make_conditional(request)
        if use_gzip and response.status_code == 200:
            response.direct_passthrough = False
            try:
                data = self.compressed((request.path, etag), response)
            finally:
                response.close()
            response.set_data(data)
            response.headers["Content-Encoding"] = "gzip"
