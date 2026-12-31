import hashlib
import os
import struct
import sys
import tempfile
import zlib
from pathlib import Path
from unittest.mock import patch

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter.__main__ import load_movies
from adapter.http import Application, BASE, STATIC
from patches import frame_seeks as seeks
from test_adapter import AdapterFixture, CDN, PUBLIC, SECRET


def movie(body, compressed=True):
    data = zlib.compress(body, level=1) if compressed else body
    return (b"CWS" if compressed else b"FWS") + b"\x0a" + struct.pack("<I", len(body) + 8) + data


def unpack(data):
    return zlib.decompress(data[8:]) if data[:3] == b"CWS" else data[8:]


class FrameSeekTests(AdapterFixture):
    def test_unknown_and_malformed_input_is_untouched(self):
        for data in (b"", b"fixture", b"CWS", b"CWS\x0a1234bad", movie(b"unrelated"),
                     movie(seeks.TAG + bytes(seeks.ABC_SIZE))):
            self.assertIs(seeks.optimize_movie(data), data)

    def test_guard_preserves_changed_target_and_stops_current_frame(self):
        call = b"\x4f\x65\x01"
        code = seeks._guard(call, 3)
        # setlocal 3, dup, getproperty currentFrame, getlocal 3, ifstrictne
        self.assertEqual(code[:9], bytes.fromhex("63 03 2a 66 fb 01 62 03 1a"))
        seek = 12 + int.from_bytes(code[9:12], "little", signed=True)
        self.assertEqual(code[12:16], bytes.fromhex("4f 44 00 10"))  # stop(), jump
        end = 19 + int.from_bytes(code[16:19], "little", signed=True)
        self.assertEqual(code[seek:end], b"\x62\x03" + call)
        self.assertEqual(code[end:], b"\x08\x03")

    def test_relocation_and_http_for_both_swf_encodings(self):
        # A synthetic method with two seeks, a branch crossing both and a
        # code length that grows from a one-byte U30 to a two-byte U30.
        call = b"\xd1\x24\x01\x4f\x65\x01"
        code = b"\x27\x12\x0c\x00\x00" + call * 2 + b"\x02" * 90 + b"\x47"
        abc = bytes([1, 2, 2, 0, 1, len(code)]) + code + b"\x00\x00"
        tag = b"\xbf\x14" + struct.pack("<I", len(abc) + 5) + b"\x01\x00\x00\x00\x00"
        prefix, end = b"\x08\x00\x00\x1e\x01\x00", b"\x40\x00\x00\x00"
        with patch.multiple(seeks, TAG=tag, ABC_SIZE=len(abc), ABC_SHA256=hashlib.sha256(abc).hexdigest(),
                            METHODS=((0, (8, 14), (1,)),)), tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / BASE
            path.parent.mkdir()
            for compressed in (True, False):
                original = movie(prefix + tag + abc + end, compressed)
                path.write_bytes(original)
                asset = {"targetPath": BASE, "sha256": hashlib.sha256(original).hexdigest()}
                manifest = {"assets": [asset]}
                with patch.dict(os.environ, FA_SOCIAL_WARS_FRAME_PATCH="1"):
                    movies = load_movies(CDN, manifest, local_asset_dir=directory)
                patched = movies[BASE]
                self.assertEqual(path.read_bytes(), original)
                self.assertEqual(patched[:4], original[:4])
                self.assertEqual(seeks.optimize_movie(original), patched)
                self.assertEqual(seeks.optimize_movie(patched), patched)
                body = unpack(patched)
                self.assertEqual(struct.unpack_from("<I", patched, 4)[0], len(body) + 8)
                size = struct.unpack_from("<I", body, len(prefix) + 2)[0]
                self.assertEqual(body[len(prefix) + 6 + size:], end)
                new = body[len(prefix) + len(tag):-len(end)]
                self.assertEqual(new[:5], bytes([1, 3, 3, 0, 1]))
                length, offset = seeks._read(new, 5)
                self.assertGreater(length, 127)
                self.assertEqual(new[offset + length:], b"\x00\x00")
                instructions = new[offset:offset + length]
                target = 5 + int.from_bytes(instructions[2:5], "little", signed=True)
                self.assertEqual(instructions[target:], code[17:])
                self.assertEqual(instructions.count(seeks._guard(call[3:], 2)), 2)
                self.app = Application(self.game, SECRET, PUBLIC, CDN, movies)
                self.assertEqual(self.request(STATIC + BASE), (200, patched))
                self.assertIn(hashlib.sha256(patched).hexdigest()[:16].encode(), self.request("/play.html")[1])
                with patch.dict(os.environ, FA_SOCIAL_WARS_FRAME_PATCH="0"):
                    self.assertEqual(load_movies(CDN, manifest, local_asset_dir=directory)[BASE], original)

    def test_staged_movie_when_provisioned(self):
        root = Path(os.getenv("FA_SOCIAL_WARS_ASSETS", Path.home() / ".flash-arcade/assets/social-wars"))
        if not (root / BASE).is_file():
            self.skipTest("External Social Wars movie unavailable")
        original = (root / BASE).read_bytes()
        body = unpack(original)
        start = body.find(seeks.TAG)
        if start < 0:
            self.skipTest("Different Social Wars build")
        patched = seeks.optimize_movie(original)
        self.assertNotEqual(original, patched)
        self.assertEqual(seeks.optimize_movie(patched), patched)
        after = unpack(patched)
        self.assertEqual(after[:start + 2], body[:start + 2])
        size = struct.unpack_from("<I", after, start + 2)[0]
        self.assertEqual(after[start + 6 + size:], body[start + len(seeks.TAG) + seeks.ABC_SIZE:])
