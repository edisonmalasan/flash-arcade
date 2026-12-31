"""Single-process Waitress entry point for the patched 2dc25ca source tree."""

import json
import logging
import os
from pathlib import Path

from .amf import UnsupportedValue, encode_result
from .assets import Assets
from .farms import Farms, session
from .http import Application, MAX_BODY


class Runtime:
    def __init__(self, pack, public_url):
        import bundle
        bundle.XML_DIR = str(pack / "xml")
        import avatar
        import game_settings
        import items
        import quests
        import player
        import server
        import version
        from jinja2 import Environment, FileSystemLoader
        from pyamf import remoting

        game_settings.load_game_settings()
        items.load_items()
        quests.load_quests()
        avatar.load_avatar()
        self.remoting = remoting
        self.player = player
        self.server = server
        self.version = version.version_name
        self.public_url = public_url.rstrip("/")
        self.template = Environment(loader=FileSystemLoader("templates"), autoescape=True).get_template("play.html")

    def render(self, uid):
        import time
        info = session(uid)["userInfo"]
        user = {"uid": uid, "name": info["attr"]["name"], "profilePic": self.player.profile_pic(uid)}
        return self.template.render(
            user=user, friends=self.player.social_network_friends(uid),
            save_info={**user, "xp": info["player"]["xp"]},
            base_url=self.public_url, server_time=int(time.time()), version=self.version, debug="false",
        ).encode()

    def decode(self, raw):
        try:
            envelope = self.remoting.decode(raw)
            (key, request), = envelope.bodies
            return key, request.body
        except Exception as exc:
            raise ValueError("Malformed AMF request") from exc

    def dispatch(self, key, header, commands):
        import pyamf
        result = self.server.dispatch(header["uid"], commands)
        try:
            return encode_result(key, result)
        except UnsupportedValue:
            # AMF-specific types may be echoed by commands. Preserve Py3AMF's
            # aliases, reference handling and strict lengths for those batches.
            pass
        envelope = self.remoting.Envelope(pyamf.AMF0)
        envelope[key] = self.remoting.Response(result)
        return self.remoting.encode(envelope, strict=True).getvalue()


def main(host="0.0.0.0", port=5053):
    from waitress import serve

    pack_root = Path(os.getenv("FA_FARMVILLE_ASSETS", "pack"))
    cdx_dir = os.getenv("FA_FARMVILLE_CDX_DIR")
    if not cdx_dir and (host == "127.0.0.1" or os.getenv("FA_LOCAL_HTTP") == "true") and (pack_root / "cdx").is_dir():
        cdx_dir = str(pack_root / "cdx")
    warc_cache = Path(os.getenv("FA_DATA_DIR", "saves")) / "warc-cache" if cdx_dir else None
    assets = Assets(pack_root, os.getenv("FA_ASSET_CDN_BASE_URL", ""), local_warc_cdx=cdx_dir, warc_cache_dir=warc_cache)
    runtime = farms = None
    try:
        if assets.ready() or host == "127.0.0.1":
            runtime = Runtime(assets.root, os.getenv("PUBLIC_URL", f"http://{host}:{port}"))
    except Exception:
        logging.exception("Could not load FarmVille configuration")
    try:
        npc = json.loads(Path("villages/AcidCaos.json").read_bytes())
        farms = Farms(os.getenv("FA_DATA_DIR", "saves"), runtime.player.new_village if runtime else None, npc)
    except Exception:
        logging.exception("Could not initialize FarmVille storage")
    app = Application(os.environ["FA_GATEWAY_HMAC_SECRET"], farms, assets, runtime)
    if not assets.ready():
        logging.warning("Startup pack or CDN missing. Flash playback is unavailable and health is degraded.")
    print(f"Serving FarmVille on {host}:{port}", flush=True)
    serve(app, host=host, port=port, threads=16, max_request_body_size=MAX_BODY)


if __name__ == "__main__":
    main()
