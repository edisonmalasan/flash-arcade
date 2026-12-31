import hashlib
import io
import os
import struct
import sys
import zlib
from email.message import Message
from pathlib import Path
from unittest.mock import patch

TITLE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(TITLE), str(TITLE.parents[1] / "infra/python-adapter-kit")]

from adapter.host import CLIENT, STATIC, _PATCH_CACHE
from patches import frame_seeks as seeks
from test_adapter import AdapterCase, signed


def movie(body, compressed=True):
    data = zlib.compress(body, level=1) if compressed else body
    return (b"CWS" if compressed else b"FWS") + b"\x0a" + struct.pack("<I", len(body) + 8) + data


def unpack(data):
    return zlib.decompress(data[8:]) if data[:3] == b"CWS" else data[8:]


class FrameSeekTests(AdapterCase):
    def tearDown(self):
        _PATCH_CACHE.clear()

    def test_unknown_and_malformed_input_is_untouched(self):
        for data in (b"", b"fixture", b"CWS", b"CWS\x0a1234bad", movie(b"unrelated"),
                     movie(seeks.TAG + bytes(seeks.ABC_SIZE))):
            self.assertIs(seeks.optimize_movie(data), data)

    def test_guard_preserves_changed_target_and_stops_current_frame(self):
        call = b"\x4f\xa2\x05\x01"
        code = seeks._guard(call, 5)
        # setlocal 5, dup, getproperty currentFrame (145), getlocal 5, ifstrictne
        self.assertEqual(code[:9], bytes.fromhex("63 05 2a 66 91 01 62 05 1a"))
        seek = 12 + int.from_bytes(code[9:12], "little", signed=True)
        self.assertEqual(code[12:16], bytes.fromhex("4f 3c 00 10"))  # stop() (60), jump
        end = 19 + int.from_bytes(code[16:19], "little", signed=True)
        self.assertEqual(code[seek:end], b"\x62\x05" + call)
        self.assertEqual(code[end:], b"\x08\x05")

    def test_relocation_and_http_toggle_for_both_swf_encodings(self):
        # Synthetic method with two seeks, a branch crossing both, and a code
        # length that grows from a one-byte U30 to a two-byte U30.
        call = b"\xd1\x24\x01\x4f\xa2\x05\x01"
        code = b"\x27\x12\x0e\x00\x00" + call * 2 + b"\x02" * 90 + b"\x47"
        abc = bytes([1, 2, 2, 0, 1, len(code)]) + code + b"\x00\x00"
        tag = b"\xbf\x14" + struct.pack("<I", len(abc) + 5) + b"\x01\x00\x00\x00\x00"
        prefix, end = b"\x08\x00\x00\x1e\x01\x00", b"\x40\x00\x00\x00"
        root = self.store.saves_dir.parent
        target = root / "assets" / CLIENT
        target.parent.mkdir(parents=True, exist_ok=True)
        self.app.local_asset_dir = root.resolve()
        path = STATIC + CLIENT
        with patch.multiple(seeks, TAG=tag, ABC_SIZE=len(abc), ABC_SHA256=hashlib.sha256(abc).hexdigest(),
                            METHODS=((0, (8, 15), (1,)),)):
            for compressed in (True, False):
                _PATCH_CACHE.clear()
                original = movie(prefix + tag + abc + end, compressed)
                target.write_bytes(original)
                with patch.dict(os.environ, FA_SOCIAL_EMPIRES_FRAME_PATCH="1"):
                    patched = self.request(path)
                    etag = self.response["ETag"]
                    self.assertEqual(etag, f'"{hashlib.sha256(patched).hexdigest()}"')
                    self.assertEqual(self.response["Cache-Control"], "private, max-age=86400")
                    self.assertEqual(self.request(path, {**signed(), "If-None-Match": etag}, status=304), b"")
                    self.request(path, {"If-None-Match": etag}, status=401)
                self.assertEqual(target.read_bytes(), original)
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
                branch_target = 5 + int.from_bytes(instructions[2:5], "little", signed=True)
                self.assertEqual(instructions[branch_target:], code[19:])
                self.assertEqual(instructions.count(seeks._guard(call[3:], 2)), 2)
                with patch.dict(os.environ, FA_SOCIAL_EMPIRES_FRAME_PATCH="0"):
                    self.assertEqual(self.request(path), original)

    def test_cdn_client_patch_caches_and_closes_stream(self):
        call = b"\xd1\x24\x01\x4f\xa2\x05\x01"
        code = b"\x27\x12\x0e\x00\x00" + call * 2 + b"\x02" * 90 + b"\x47"
        abc = bytes([1, 2, 2, 0, 1, len(code)]) + code + b"\x00\x00"
        tag = b"\xbf\x14" + struct.pack("<I", len(abc) + 5) + b"\x01\x00\x00\x00\x00"
        original = movie(b"\x08\x00\x00\x1e\x01\x00" + tag + abc + b"\x40\x00\x00\x00", True)
        path = STATIC + CLIENT

        def make_stream():
            stream = io.BytesIO(original)
            stream.headers = Message()
            stream.headers["ETag"] = '"src-v1"'
            return stream

        with patch.multiple(seeks, TAG=tag, ABC_SIZE=len(abc), ABC_SHA256=hashlib.sha256(abc).hexdigest(),
                            METHODS=((0, (8, 15), (1,)),)), \
                patch.dict(os.environ, FA_SOCIAL_EMPIRES_FRAME_PATCH="1"), \
                patch("adapter.host.build_opener") as opener:
            s1 = make_stream()
            opener.return_value.open.return_value = s1
            patched = self.request(path)
            self.assertTrue(s1.closed)
            self.assertNotEqual(patched, original)
            etag = self.response["ETag"]
            self.assertNotEqual(etag, '"src-v1"')
            s2 = make_stream()
            opener.return_value.open.return_value = s2
            with patch.object(s2, "read", side_effect=AssertionError("read on cache hit")):
                self.assertEqual(self.request(path, {**signed(), "If-None-Match": etag}, status=304), b"")
            self.assertTrue(s2.closed)
            self.request(path, {"If-None-Match": etag}, status=401)

    def test_staged_movie_when_provisioned(self):
        root = Path(os.getenv("FA_SOCIAL_EMPIRES_ASSETS", Path.home() / ".flash-arcade/assets/social-empires"))
        target = root / "assets" / CLIENT
        if not target.is_file():
            self.skipTest("External Social Empires movie unavailable")
        original = target.read_bytes()
        body = unpack(original)
        start = body.find(seeks.TAG)
        if start < 0:
            self.skipTest("Different Social Empires build")
        patched = seeks.optimize_movie(original)
        self.assertNotEqual(original, patched)
        self.assertEqual(seeks.optimize_movie(patched), patched)
        after = unpack(patched)
        self.assertEqual(after[:start + 2], body[:start + 2])
        size = struct.unpack_from("<I", after, start + 2)[0]
        self.assertEqual(after[start + 6 + size:], body[start + len(seeks.TAG) + seeks.ABC_SIZE:])
