import hashlib
import json
import os
import re
import tempfile
from pathlib import Path

from waitress import serve

import mascotsociety
from mascotsociety import Profile, database_handler
from mascotsociety.handling.handler import handle_message
from mascotsociety.utils.datastream.input_data_stream import InputDataStream
from mascotsociety.utils.share import NetworkUid

from .game import Game
from .grants import TITLE
from .storage import BinaryStore
from .web import Adapter, MAX_BODY, make_app


def _make_local_asset_handler(static_dir: Path, public_url: str):
    from flask import send_file
    from prepare_manifests import prepare as rewrite

    generated_root = Path(tempfile.mkdtemp(prefix="fa-ps-res-"))
    rewrite(static_dir / "res", generated_root / "res", public_url, local=True)

    def serve_asset(relative):
        if not re.fullmatch(r"(res|assets|new)/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?", relative):
            return {}, 404
        base = generated_root if relative in ("res/iEZxrLoUmL", "res/sdUOjb0FwR") else static_dir
        path = (base / relative).resolve()
        if not path.is_relative_to(base.resolve()) or not path.is_file():
            return {}, 404
        return send_file(path)

    return serve_asset


def create_app(*, local=False, local_asset=None):
    upstream = Path(mascotsociety.__file__).parent
    assets = json.loads((TITLE / "assets.manifest.json").read_bytes())
    static_dir = Path(os.getenv("FA_PET_SOCIETY_STATIC_DIR", upstream / "static")).resolve()
    loader_path = static_dir / "loader.swf"
    loader = loader_path.read_bytes() if not local or loader_path.is_file() else None
    for item in assets["assets"]:
        if item["sha256"] != "PENDING_PROVISION" and item["id"] in (
            "loader", "items", "collaborative", "completion-rewards"
        ):
            data = loader if item["id"] == "loader" else (upstream / item["targetPath"]).read_bytes()
            if data is None:
                continue
            if hashlib.sha256(data).hexdigest() != item["sha256"]:
                raise ValueError(f"Unexpected asset digest for {item['id']}")
    database_handler.load()
    game = Game(BinaryStore(Path(os.getenv("FA_DATA_DIR", "saves"))), (upstream / "profile.pet").read_bytes(),
                Profile, NetworkUid, InputDataStream, handle_message)
    if local_asset is None and os.getenv("FA_LOCAL_HTTP") == "true" and (static_dir / "res" / "iEZxrLoUmL").is_file():
        local_asset = _make_local_asset_handler(static_dir, os.environ["PUBLIC_URL"])
    return make_app(Adapter(
        game, os.environ["FA_GATEWAY_HMAC_SECRET"], os.environ["PUBLIC_URL"],
        os.environ["FA_ASSET_CDN_BASE_URL"], loader, local_asset=local_asset,
    ))


if __name__ == "__main__":
    serve(create_app(), host="0.0.0.0", port=5055, threads=4, max_request_body_size=MAX_BODY)
