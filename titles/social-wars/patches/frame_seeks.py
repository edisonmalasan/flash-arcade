"""Optimize repeated integer MovieClip seeks in the pinned Social Wars client."""

import hashlib
import struct
import zlib


# Offsets below are relative to the ABC in the long-form DoABC tag "frame1".
# Only apply this map to that exact ABC, regardless of SWF compression level.
ABC_SHA256 = "fbeac6c82ccb4316d7ec2a62b270dbca6ff76913363ebd274a09488d8ad43c8c"
TAG = b"\xbf\x14" + struct.pack("<I", 2048858) + b"\x01\x00\x00\x00frame1\x00"
ABC_SIZE = 2048847

# method_body_info offset, callpropvoid offsets and branches crossing those
# calls (relative to the first opcode). All exception ranges precede the edits.
METHODS = (
    (876378, (168, 258), (226,)),             # IsoElement.setGraphic
    (956530, (160, 277), (61, 139)),          # IsoBuilding.setGraphic
    (1660974, (73, 254), (42, 63, 77)),       # TowerDelegate.onControlAnimation
    (1662837, (89,), (71,)),                  # BunkerDelegate
    (1728043, (95,), (71,)),                  # FarmDelegate
    (1792081, (143, 197, 265, 319), (90, 157, 211, 279)),  # SiloDelegate
    (1891490, (177,), (91,)),                 # FactoryDelegate
)


def _u30(value):
    if value < 128:
        return bytes([value])
    return bytes([128 | (value & 127)]) + _u30(value >> 7)


def _read(data, pos):
    value = 0
    for shift in range(0, 30, 7):
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError("Invalid ABC integer")


def _guard(call, local):
    # Stack on entry: receiver, destination. Evaluate both only once. Keep
    # stop() even on a match: a newly constructed clip can still be playing.
    load = b"\x62" + _u30(local)
    return (
        b"\x63" + _u30(local)                  # setlocal destination
        + b"\x2a\x66\xfb\x01"                  # dup; getproperty currentFrame
        + load + b"\x1a\x07\x00\x00"          # ifstrictne seek
        + b"\x4f\x44\x00"                      # callpropvoid stop, 0
        + b"\x10" + len(load + call).to_bytes(3, "little")
        + load + call                         # original gotoAndStop, 1
        + b"\x08" + _u30(local)                 # kill destination
    )


def _rewrite(abc, start, calls, branches):
    method, pos = _read(abc, start)
    stack, pos = _read(abc, pos)
    local, pos = _read(abc, pos)
    scope, pos = _read(abc, pos)
    max_scope, pos = _read(abc, pos)
    length, pos = _read(abc, pos)
    code = bytearray(abc[pos:pos + length])
    growth = len(_guard(b"", local))
    for branch in branches:
        end = branch + 4
        delta = int.from_bytes(code[branch + 1:end], "little", signed=True)
        crossed = sum(end <= call < end + delta for call in calls)
        if not crossed or not 0x0c <= code[branch] <= 0x1a:
            raise ValueError("Expected a forward branch across the seek")
        code[branch + 1:end] = (delta + growth * crossed).to_bytes(3, "little", signed=True)
    for call in reversed(calls):
        _, argc = _read(code, call + 1)
        if code[call] != 0x4f or code[argc] != 1:
            raise ValueError("Expected callpropvoid with one argument")
        code[call:argc + 1] = _guard(code[call:argc + 1], local)
    header = (method, stack + 1, local + 1, scope, max_scope, len(code))
    abc[start:pos + length] = b"".join(map(_u30, header)) + code


def optimize_movie(movie):
    """Return the original bytes for fixtures, other versions and patched movies."""
    if movie[:3] not in (b"CWS", b"FWS") or len(movie) < 8:
        return movie
    compressed = movie[:3] == b"CWS"
    try:
        body = zlib.decompress(movie[8:]) if compressed else movie[8:]
    except zlib.error:
        return movie
    tag = body.find(TAG)
    if tag < 0 or int.from_bytes(movie[4:8], "little") != len(body) + 8:
        return movie
    start = tag + len(TAG)
    abc = bytearray(body[start:start + ABC_SIZE])
    if hashlib.sha256(abc).hexdigest() != ABC_SHA256:
        return movie
    for method in reversed(METHODS):
        _rewrite(abc, *method)
    size = struct.pack("<I", len(TAG) - 6 + len(abc))
    body = body[:tag + 2] + size + TAG[6:] + abc + body[start + ABC_SIZE:]
    return movie[:4] + struct.pack("<I", len(body) + 8) + (zlib.compress(body) if compressed else body)
