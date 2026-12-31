"""Start one Waitress process with a shared, thread-safe save store."""

import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.request import urlopen

from patches.frame_seeks import optimize_movie

from .game import Game
from .grants import TITLE
from .http import Application, BASE, LOADER, MAX_BODY


def load_movies(cdn, manifest, *, local_asset_dir=None):
    # Keep the two entry movies on the Title origin for Flash's same-origin rules.
    movies = {}
    local_root = Path(local_asset_dir).resolve() if local_asset_dir else None
    for item in manifest["assets"]:
        path = item["targetPath"]
        if path not in (LOADER, BASE):
            continue
        if local_root is not None:
            local_file = (local_root / path).resolve()
            if local_file.is_relative_to(local_root) and local_file.is_file():
                payload = local_file.read_bytes()
                if item["sha256"] != "PENDING_PROVISION" and hashlib.sha256(payload).hexdigest() != item["sha256"]:
                    raise ValueError(f"Asset checksum mismatch for {path}")
                movies[path] = payload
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
    # Verify the staged bytes before making the in-memory client optimization.
    if BASE in movies and os.getenv("FA_SOCIAL_WARS_FRAME_PATCH") != "0":
        movies[BASE] = optimize_movie(movies[BASE])
    return movies


def main():
    from waitress import serve
    from command import command
    from engine import reset_stuff
    from get_game_config import get_game_config
    from version import migrate_loaded_save

    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=os.getenv("PORT", "5052"), type=int)
    parser.add_argument("--public-url", default=os.getenv("PUBLIC_URL"))
    args = parser.parse_args()
    public_url = args.public_url or f"http://127.0.0.1:{args.port}"
    cdn = os.environ.get("FA_ASSET_CDN_BASE_URL", public_url)
    local_assets = os.environ.get("FA_SOCIAL_WARS_ASSETS")
    manifest = Path(os.getenv("FA_ASSET_MANIFEST", TITLE / "assets.manifest.json"))
    movies = load_movies(cdn, json.loads(manifest.read_bytes()), local_asset_dir=local_assets)
    game = Game(".", saves_dir=os.getenv("FA_DATA_DIR"), command=command, reset_stuff=reset_stuff,
                migrate=migrate_loaded_save, config=get_game_config)
    app = Application(game, os.environ["FA_GATEWAY_HMAC_SECRET"], public_url, cdn, movies,
                      local_asset_dir=local_assets)
    print(f"Starting Social Wars at {args.host}:{args.port}", flush=True)
    serve(app, host=args.host, port=args.port, threads=16, max_request_body_size=MAX_BODY)


if __name__ == "__main__":
    main()
