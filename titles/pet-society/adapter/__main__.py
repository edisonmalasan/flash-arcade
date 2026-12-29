import hashlib
import json
import os
from pathlib import Path

from waitress import serve

from mascotsociety import Profile, database_handler
from mascotsociety.handling.handler import handle_message
from mascotsociety.utils.datastream.input_data_stream import InputDataStream
from mascotsociety.utils.share import NetworkUid

from .game import Game
from .storage import BinaryStore
from .web import Adapter, MAX_BODY, make_app


def create_app():
    upstream = Path("mascotsociety")
    assets = json.loads(Path("assets.manifest.json").read_text(encoding="utf-8"))
    for item in assets["assets"]:
        if item["sha256"] != "PENDING_PROVISION" and item["id"] in (
            "loader", "items", "collaborative", "completion-rewards"
        ):
            data = (upstream / item["targetPath"]).read_bytes()
            if hashlib.sha256(data).hexdigest() != item["sha256"]:
                raise ValueError(f"Unexpected asset digest for {item['id']}")
    database_handler.load()
    game = Game(BinaryStore(Path("saves")), (upstream / "profile.pet").read_bytes(),
                Profile, NetworkUid, InputDataStream, handle_message)
    return make_app(Adapter(
        game, os.environ["FA_GATEWAY_HMAC_SECRET"], os.environ["PUBLIC_URL"],
        os.environ["FA_ASSET_CDN_BASE_URL"], (upstream / "static/loader.swf").read_bytes(),
    ))


if __name__ == "__main__":
    serve(create_app(), host="0.0.0.0", port=5055, threads=4, max_request_body_size=MAX_BODY)
