"""Start one Waitress process with a shared, thread-safe save store."""

import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.request import urlopen

from .game import Game
from .http import Application, BASE, LOADER, MAX_BODY


def load_movies(cdn, manifest):
    # Keep the two entry movies on the Title origin for Flash's same-origin rules.
    movies = {}
    for item in manifest["assets"]:
        path = item["targetPath"]
        if path not in (LOADER, BASE):
            continue
        if item["sha256"] == "PENDING_PROVISION":
            print(f"Missing SHA-256 for {path}. Provision assets before launch.")
            continue
        url = item["sourceUrl"].replace("${FA_ASSET_CDN_BASE_URL}", cdn.rstrip("/"))
        with urlopen(url, timeout=30) as response:
            payload = response.read()
        if hashlib.sha256(payload).hexdigest() != item["sha256"]:
            raise ValueError(f"Asset checksum mismatch for {path}")
        movies[path] = payload
    return movies


def main():
    from waitress import serve
    from command import command
    from engine import reset_stuff
    from get_game_config import get_game_config
    from version import migrate_loaded_save

    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--public-url", required=True)
    args = parser.parse_args()
    cdn = os.environ["FA_ASSET_CDN_BASE_URL"]
    movies = load_movies(cdn, json.loads(Path("assets.manifest.json").read_bytes()))
    game = Game(".", command=command, reset_stuff=reset_stuff,
                migrate=migrate_loaded_save, config=get_game_config)
    app = Application(game, os.environ["FA_GATEWAY_HMAC_SECRET"], args.public_url, cdn, movies)
    serve(app, host=args.host, port=args.port, max_request_body_size=MAX_BODY)


if __name__ == "__main__":
    main()
