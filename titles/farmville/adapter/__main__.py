"""Single-process Waitress entry point for the patched 2dc25ca source tree."""

import json
import logging
import os
from pathlib import Path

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
        envelope = self.remoting.Envelope(pyamf.AMF0)
        envelope[key] = self.remoting.Response(result)
        return self.remoting.encode(envelope, strict=True).getvalue()


def main():
    from waitress import serve

    assets = Assets("pack", os.getenv("FA_ASSET_CDN_BASE_URL", ""))
    runtime = farms = None
    try:
        if assets.ready():
            runtime = Runtime(assets.root, os.environ["PUBLIC_URL"])
        npc = json.loads(Path("villages/AcidCaos.json").read_bytes())
        farms = Farms("saves", runtime.player.new_village if runtime else None, npc)
    except Exception:
        # Keep the internal probe reachable on a damaged pack or volume.
        logging.exception("Could not initialize FarmVille")
    app = Application(os.environ["FA_GATEWAY_HMAC_SECRET"], farms, assets, runtime)
    serve(app, host="0.0.0.0", port=5053, threads=6, max_request_body_size=MAX_BODY)


if __name__ == "__main__":
    main()
