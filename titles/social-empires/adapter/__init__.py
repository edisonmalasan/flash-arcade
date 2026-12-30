"""Single-process WSGI entry point for the pinned Social Empires Emulator."""

import os
from pathlib import Path

from .game import Villages
from .web import Application


def create_app():
    # Defer native imports so the contract suite needs only the standard library.
    from command import command
    from get_game_config import get_game_config
    from version import version_code

    return Application(
        Villages(Path("villages"), Path(os.environ.get("FA_DATA_DIR", "saves")), version_code),
        command, get_game_config(),
        secret=os.environ["FA_GATEWAY_HMAC_SECRET"],
        origin=os.environ["FA_TITLE_ORIGIN"],
        cdn=os.environ["FA_ASSET_CDN_BASE_URL"],
        local_asset_dir=os.environ.get("FA_SOCIAL_EMPIRES_ASSETS"),
    )
