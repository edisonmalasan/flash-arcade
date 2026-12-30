"""Prepare a sparse, disposable upstream tree and serve the adapter on loopback."""

from contextlib import chdir
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

TITLE = Path(__file__).resolve().parent
PIN = "2dc25ca24032041a8b68d299b861eb2d4d449653"
SOURCE = [
    "/LICENSE", "/avatar.py", "/bundle.py", "/commands.py", "/constants.py", "/engine.py",
    "/game_settings.py", "/items.py", "/player.py", "/quests.py", "/server.py", "/storage.py",
    "/version.py", "/templates/play.html", "/villages/initial.json", "/villages/AcidCaos.json",
]
SERVER_CONFIG = [
    "/xml/gz/v855038/items_opt.amf", "/xml/gz/v855098/gameSettings.xml.gz",
    "/xml/gz/v855098/gameSettingsCMS.xml.gz", "/xml/gz/v855098/questSettings_0.xml.gz",
    "/xml/gz/v855098/avatar.xml.gz",
]


def prepare(root, include_config):
    def git(*args):
        subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=root, check=True)

    git("init", "-q")
    git("remote", "add", "origin", "https://github.com/AcidCaos/farmvillage.git")
    git("fetch", "--depth=1", "--filter=blob:none", "origin", PIN)
    git("sparse-checkout", "set", "--no-cone", *SOURCE, *(SERVER_CONFIG if include_config else []))
    git("checkout", "--detach", PIN)
    subprocess.run([sys.executable, TITLE / "patches/apply.py"], cwd=root, check=True)
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                    "--target", root / "deps", "-r", TITLE / "requirements.txt"], check=True)


def run():
    if not os.getenv("FA_GATEWAY_HMAC_SECRET", "").strip():
        sys.exit("Set FA_GATEWAY_HMAC_SECRET to the local Core API secret.")
    port = int(os.getenv("FA_PORT", os.getenv("PORT", "5053")))
    default = Path.home() / ".flash-arcade" / "farmville" / "saves"
    os.environ["FA_DATA_DIR"] = str(Path(os.getenv("FA_DATA_DIR", default)).resolve())
    default_assets = Path.home() / ".flash-arcade" / "assets" / "farmville"
    pack = os.getenv("FA_FARMVILLE_ASSETS") or (str(default_assets) if default_assets.is_dir() else None)
    cache_dir = (Path.home() / ".flash-arcade" / "farmville" / "cache").resolve()
    cache_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="fa-farmville-") as temp:
        root = Path(temp)
        prepare(root, include_config=not pack)
        os.environ["FA_FARMVILLE_ASSETS"] = str(Path(pack).resolve() if pack else root)
        cache_link = root / "cache"
        if not cache_link.exists():
            try:
                if os.name == "nt":
                    subprocess.run(
                        ["cmd", "/c", "mklink", "/J", str(cache_link), str(cache_dir)],
                        check=True,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                else:
                    cache_link.symlink_to(cache_dir, target_is_directory=True)
            except Exception:
                pass
        sys.path[:0] = [str(TITLE.parents[1] / "infra/python-adapter-kit"), str(root), str(root / "deps")]
        with chdir(root):
            from adapter.__main__ import main
            main(host="127.0.0.1", port=port)


if __name__ == "__main__":
    run()
