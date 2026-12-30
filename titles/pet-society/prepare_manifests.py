"""Prepare only the two XML files for an external CDN staging directory."""

import argparse
import hashlib
import os
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET


def prepare(source: Path, output: Path, cdn: str, *, local=False):
    base = urlsplit(cdn)
    loopback = local and base.scheme == "http" and base.hostname in (
        "127.0.0.1", "localhost", "pet-society.play.localhost", "::1")
    if (base.scheme != "https" and not loopback) or not base.hostname or base.query or base.fragment or base.username:
        raise ValueError("Expected an HTTPS CDN base URL")
    if source.resolve() == output.resolve():
        raise ValueError("Use a separate output directory")
    root = cdn.rstrip("/") + "/pet-society/"
    output.mkdir(parents=True, exist_ok=True)
    for name in ("sdUOjb0FwR", "iEZxrLoUmL"):
        xml = ET.parse(source / name)
        for path in xml.findall("./paths/path"):
            folder = urlsplit(path.attrib["src"]).path.strip("/")
            if folder not in {"assets", "res", "new"}:
                raise ValueError(f"Unexpected resource folder {folder}")
            path.set("src", root + folder + "/")
        if name == "iEZxrLoUmL":
            config = xml.find(".//resource[@src='sdUOjb0FwR']")
            if config is None:
                raise ValueError("Missing resource configuration reference")
            config.set("length", str((output / "sdUOjb0FwR").stat().st_size))
        data = ET.tostring(xml.getroot(), encoding="utf-8", xml_declaration=True)
        (output / name).write_bytes(data)
        print(hashlib.sha256(data).hexdigest(), name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_res", type=Path)
    parser.add_argument("output_res", type=Path)
    args = parser.parse_args()
    prepare(args.source_res, args.output_res, os.environ["FA_ASSET_CDN_BASE_URL"])
