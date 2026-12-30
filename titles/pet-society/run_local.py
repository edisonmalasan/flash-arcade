"""Prepare a disposable pinned Emulator and serve only on loopback."""

import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

TITLE = Path(__file__).resolve().parent
COMMIT = "1c6de796c53d36a701b2783eb84e47e7e23b4bdb"


def prepare(root):
    source = root / "mascotsociety"
    source.mkdir()

    def git(*args):
        subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=source, check=True)

    git("init", "--quiet")
    git("remote", "add", "origin", "https://github.com/DexterX12/mascotsociety.git")
    git("fetch", "--depth=1", "--filter=blob:none", "origin", COMMIT)
    git("sparse-checkout", "set", "--no-cone", "/LICENSE", "/profile.pet", "/__init__.py",
        "/database.py", "/profile.py", "/utils/", "/handling/", "/constants/",
        "/static/assets/YMtWIOks1W", "/static/assets/A5Ktfpl8gu", "/static/assets/nioCoUxmRd")
    git("checkout", "--detach", "FETCH_HEAD")
    git("apply", TITLE / "patches/cloud-save.patch")
    shutil.copyfile(TITLE / "patches/call_type_init.py", source / "handling/call_types/call_type_init.py")
    deps = root / "deps"
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                    "--quiet", "--target", deps, "Flask==3.1.3", "waitress==3.0.2"], check=True)


def local_files(root, static, public):
    from flask import send_file
    from prepare_manifests import prepare as rewrite

    generated = root / "res"
    rewrite(static / "res", generated, public, local=True)

    def serve_asset(relative):
        if not re.fullmatch(r"(res|assets|new)/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?", relative):
            return {}, 404
        path = (root if relative in ("res/iEZxrLoUmL", "res/sdUOjb0FwR") else static) / relative
        if not path.is_file() or path.resolve() != path:
            return {}, 404
        return send_file(path)

    return serve_asset


def serve_local(root):
    from adapter.__main__ import create_app, MAX_BODY
    from waitress import serve

    port = int(os.getenv("PORT", "5055"))
    public = os.environ.setdefault("PUBLIC_URL", f"http://127.0.0.1:{port}")
    os.environ.setdefault("FA_DATA_DIR", str(TITLE / "saves"))
    files = None
    static = Path(os.getenv("FA_PET_SOCIETY_STATIC_DIR", root / "mascotsociety/static")).resolve()
    if not (static / "loader.swf").is_file():
        print("External loader missing. RPCs enabled, health degraded.", flush=True)
    elif not os.getenv("FA_ASSET_CDN_BASE_URL"):
        files = local_files(root, static, public)
    os.environ.setdefault("FA_ASSET_CDN_BASE_URL", public)
    app = create_app(local=True, local_asset=files)
    print(f"Pet Society listening on http://127.0.0.1:{port}", flush=True)
    serve(app, host="127.0.0.1", port=port, threads=4, max_request_body_size=MAX_BODY)


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--smoke", action="store_true", help="Run native tests and exit.")
    parser.add_argument("--prepared", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not args.smoke and not os.getenv("FA_GATEWAY_HMAC_SECRET", "").strip():
        sys.exit("Set FA_GATEWAY_HMAC_SECRET to the local Core API secret.")
    if args.prepared:
        sys.path[:0] = [str(TITLE.parents[1] / "infra/python-adapter-kit"),
                        str(args.prepared), str(args.prepared / "deps")]
        return serve_local(args.prepared)
    # Windows keeps loaded native extensions locked until this child exits.
    with tempfile.TemporaryDirectory(prefix="fa-pet-society-") as temp:
        root = Path(temp)
        prepare(root)
        cmd = [sys.executable, "-B"]
        env = os.environ.copy()
        if args.smoke:
            env["PYTHONPATH"] = os.pathsep.join(map(str, [
                TITLE, TITLE.parents[1] / "infra/python-adapter-kit", root, root / "deps"]))
            cmd.append(str(TITLE / "tests/native_smoke.py"))
        else:
            cmd.extend([__file__, "--prepared", temp])
        sys.exit(subprocess.call(cmd, env=env))


if __name__ == "__main__":
    try:
        run()
    except KeyboardInterrupt:
        pass
