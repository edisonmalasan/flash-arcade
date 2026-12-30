"""Launch the pinned adapter from a disposable checkout without Docker."""

import contextlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile

TITLE = Path(__file__).resolve().parent
COMMIT = "c3fceeb1f8e93734a293b9bc25ae6025656f6822"


def prepare(root):
    def git(*args):
        subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=root, check=True)

    git("init", "--quiet")
    git("remote", "add", "origin", "https://github.com/AcidCaos/socialwarriors.git")
    git("fetch", "--depth=1", "--filter=blob:none", "origin", COMMIT)
    git("sparse-checkout", "set", "--no-cone", "/LICENSE", "/bundle.py", "/command.py",
        "/constants.py", "/engine.py", "/version.py", "/get_game_config.py",
        "/config/main.json", "/config/patch/", "/mods/", "/villages/")
    git("checkout", "--detach", "FETCH_HEAD")
    git("apply", TITLE / "patches/command.patch")


def run():
    if not os.getenv("FA_GATEWAY_HMAC_SECRET"):
        sys.exit("Set FA_GATEWAY_HMAC_SECRET to the local Core API secret.")
    saves = Path(os.getenv("FA_DATA_DIR", TITLE / "saves")).resolve()
    os.environ["FA_DATA_DIR"] = str(saves)
    default_assets = Path.home() / ".flash-arcade" / "assets" / "social-wars"
    if not os.getenv("FA_SOCIAL_WARS_ASSETS") and default_assets.is_dir():
        os.environ["FA_SOCIAL_WARS_ASSETS"] = str(default_assets.resolve())
    if "FA_ASSET_MANIFEST" in os.environ:
        os.environ["FA_ASSET_MANIFEST"] = str(Path(os.environ["FA_ASSET_MANIFEST"]).resolve())
    with tempfile.TemporaryDirectory(prefix="fa-social-wars-") as temp:
        root = Path(temp)
        prepare(root)
        deps = root / "deps"
        subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                        "--target", deps, "jsonpatch==1.33", "waitress==3.0.2"], check=True)
        sys.path[:0] = [str(TITLE.parents[1] / "infra/python-adapter-kit"), str(root), str(deps)]
        # Upstream bundle.py resolves its configuration relative to the working directory.
        with contextlib.chdir(root):
            from adapter.__main__ import main
            main()


if __name__ == "__main__":
    run()
