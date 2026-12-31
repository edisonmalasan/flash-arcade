"""Serve the authenticated local mirror of the Playfish CDN."""

import gzip
import hashlib
import re
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

from prepare_manifests import prepare


def local_files(static: Path, public: str):
    from flask import request, send_file

    static = static.resolve()
    # Only these three files are plain XML. YMtWIOks1W and A5Ktfpl8gu
    # already contain zlib streams which the client decodes itself.
    with TemporaryDirectory(prefix="fa-ps-res-") as temp:
        generated = Path(temp) / "res"
        prepare(static / "res", generated, public, local=True)
        xml = {"res/" + name: (generated / name).read_bytes()
               for name in ("iEZxrLoUmL", "sdUOjb0FwR")}
    rewards = static / "assets/nioCoUxmRd"
    if rewards.is_file() and rewards.resolve() == rewards:
        xml["assets/nioCoUxmRd"] = rewards.read_bytes()

    variants = {}
    for name, raw in xml.items():
        for encoded, data in ((False, raw), (True, gzip.compress(raw, compresslevel=5, mtime=0))):
            variants[name, encoded] = data, hashlib.sha256(data).hexdigest()

    def serve_asset(relative):
        if relative in xml:
            encoded = request.accept_encodings["gzip"] > 0 and "Range" not in request.headers
            data, tag = variants[relative, encoded]
            response = send_file(BytesIO(data), mimetype="application/octet-stream", etag=tag)
            response.vary.add("Accept-Encoding")
            if encoded:
                response.content_encoding = "gzip"
            return response

        if not re.fullmatch(r"(res|assets|new)/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?", relative):
            return {}, 404
        path = static / relative
        if not path.is_file() or path.resolve() != path:
            return {}, 404
        return send_file(path)

    return serve_asset
