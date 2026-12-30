"""Run the pinned, patched Emulator on loopback without modifying its checkout."""

import logging
import os
import runpy
import shutil
import subprocess
import sys
from contextlib import chdir, ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory, gettempdir

from patches.apply import apply

TITLE = Path(__file__).resolve().parent
PIN = "2065a43feaac21febbd4b376f783905ba012213b"
DEFAULT = Path(gettempdir()) / "fa-ea-2065a43"


def link_asset(src, dst):
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)


def stage(game):
    source = Path(os.environ.get("FA_EA_SOURCE", DEFAULT / "src")).resolve()
    assets = Path(os.environ.get("FA_EA_ASSET_DIR", source)).resolve()
    if not (source / ".git").exists():
        raise SystemExit(f"Set FA_EA_SOURCE to a clean checkout of {PIN}. See README.md.")
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip()
    if head != PIN or subprocess.call(["git", "diff", "--quiet", "HEAD"], cwd=source):
        raise SystemExit(f"Expected a clean checkout of {PIN}")
    for name in ("assets/29oct2012/en_US.xml", "assets/29oct2012/gameSettings_with_fixes.xml",
                 "assets/29oct2012/questSettings_with_fixes.xml", "assets/ZGame.109338_ruffle.swf",
                 "templates/js/ruffle/ruffle.js", "templates/js/ruffle/ruffle_web_bg.H3YMITGH.wasm"):
        if not (assets / name).is_file():
            raise SystemExit(f"Missing {name} under FA_EA_ASSET_DIR ({assets})")

    files = subprocess.check_output(["git", "ls-files", "--", ":(top,glob)*.py"], cwd=source, text=True)
    for name in files.splitlines() + ["RaiseTheEmpires.ini", "gamesettings-converted.json",
                                     "questsettings-converted.json", "templates/home.html",
                                     "templates/ruffle.html", "templates/js/empires.js"]:
        (game / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, game / name)
    for name in ("allies", "templates/css", "templates/img"):
        shutil.copytree(source / name, game / name, copy_function=link_asset)
    for name in ("assets", "templates/js/ruffle"):
        shutil.copytree(assets / name, game / name, copy_function=link_asset)
    apply(game)


def main():
    sys.path.insert(0, str(TITLE.parents[1] / "infra/python-adapter-kit"))
    smoke = sys.argv[1:] == ["--smoke"]
    if not smoke:
        if not os.environ.get("FA_GATEWAY_HMAC_SECRET"):
            raise SystemExit("FA_GATEWAY_HMAC_SECRET must match the API")
        data = Path(os.environ.get("FA_DATA_DIR", DEFAULT / "data"))
        db = Path(os.environ.get("FA_SAVE_DB", data / "save.db")).resolve()
        db.parent.mkdir(parents=True, exist_ok=True)
        os.environ["FA_SAVE_DB"] = str(db)

    with TemporaryDirectory(prefix="ea-game-") as tmp:
        stage(Path(tmp))
        sys.path.insert(0, tmp)
        with chdir(tmp), ExitStack() as cleanup:
            # Upstream holds log.txt open until shutdown, preventing cleanup on Windows.
            cleanup.callback(logging.shutdown)
            if smoke:
                runpy.run_path(str(TITLE / "tests/smoke.py"), run_name="__main__")
                return
            from empires_server import app

            app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5050")),
                    threaded=True, debug=False, use_reloader=False)


if __name__ == "__main__":
    main()
