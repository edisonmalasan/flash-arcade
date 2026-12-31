"""Run the native Emulator on loopback, keeping the checkout outside the project."""

import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

TITLE = Path(__file__).resolve().parent
PIN = "f642e0bae5a341f48e73b58f2e6d33a8436992c1"
sys.path.insert(0, str(TITLE.parents[1] / "infra/python-adapter-kit"))

from adapter import create_app
from adapter.web import MANIFEST, MAX_BODY


def prepare(root):
    def git(*args):
        subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=root, check=True)

    upstream = MANIFEST["upstream"]
    if not PIN.startswith(upstream["pinnedCommit"]):
        raise ValueError("Local pin does not match the Title manifest")
    git("init", "-q")
    git("remote", "add", "origin", upstream["repo"] + ".git")
    git("fetch", "--depth=1", "--filter=blob:none", "origin", PIN)
    git("sparse-checkout", "set", "--no-cone", "/LICENSE", "/bundle.py", "/command.py",
        "/constants.py", "/engine.py", "/get_game_config.py", "/version.py",
        "/config/game_config_20120826.json", "/config/patch/", "/villages/")
    git("checkout", "--detach", PIN)
    for patch in sorted((TITLE / "patches").glob("*.patch")):
        git("apply", str(patch))


def local_settings(env):
    port = int(env.get("FA_PORT") or env.get("PORT") or MANIFEST["service"]["internalPort"])
    origin = env.get("FA_TITLE_ORIGIN")
    if not origin and env.get("FA_EDGE_PORT"):
        origin = f"http://social-empires.play.localhost:{int(env['FA_EDGE_PORT'])}"
    return port, origin or f"http://127.0.0.1:{port}"


def main():
    if not os.environ.get("FA_GATEWAY_HMAC_SECRET", "").strip():
        raise SystemExit("Set FA_GATEWAY_HMAC_SECRET to the local Core API secret.")
    port, origin = local_settings(os.environ)
    os.environ["FA_TITLE_ORIGIN"] = origin
    os.environ.setdefault("FA_ASSET_CDN_BASE_URL", "https://assets.flasharcade.local")
    default_assets = Path.home() / ".flash-arcade" / "assets" / "social-empires"
    if not os.environ.get("FA_SOCIAL_EMPIRES_ASSETS") and default_assets.is_dir():
        os.environ["FA_SOCIAL_EMPIRES_ASSETS"] = str(default_assets.resolve())
    default = Path.home() / ".flash-arcade" / "social-empires" / "saves"
    os.environ["FA_DATA_DIR"] = str(Path(os.environ.get("FA_DATA_DIR", default)).resolve())

    with TemporaryDirectory(prefix="fa-social-empires-") as root:
        prepare(root)
        deps = Path(root) / "deps"
        subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                        "--quiet", "--target", str(deps), "waitress==3.0.2", "jsonpatch==1.33"],
                       check=True)
        sys.path[:0] = [str(deps), root]
        from waitress import serve

        # Upstream bundle.py resolves configuration and villages from the working directory.
        previous = Path.cwd()
        try:
            os.chdir(root)
            app = create_app()
            print(f"Social Empires listening at http://127.0.0.1:{port} (origin {origin})", flush=True)
            serve(app, host="127.0.0.1", port=port, threads=16, max_request_body_size=MAX_BODY)
        finally:
            os.chdir(previous)


if __name__ == "__main__":
    main()
