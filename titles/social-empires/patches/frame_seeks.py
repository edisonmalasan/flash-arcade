"""Optimize repeated integer MovieClip seeks in the pinned Social Empires client."""

import hashlib
import os
import struct
import zlib


# Offsets below are relative to the ABC in the long-form DoABC tag "frame1".
# Only apply this map to that exact ABC, regardless of SWF compression level.
ABC_SHA256 = "33200dc98911057fa76e2efc5b669ddcaacb9aff0b3385276f61698cac250d16"
TAG = b"\xbf\x14" + struct.pack("<I", 2254453) + b"\x01\x00\x00\x00frame1\x00"
ABC_SIZE = 2254442

# Public QName multiname indices in the pinned ABC.
CURRENT_FRAME = 145
STOP = 60

# (method_body_info offset, callpropvoid offsets, forward branches crossing
# those calls relative to the first opcode). IsoElement.controlAnimation has
# no exception ranges, no lookupswitch, no backward branches crossing a call,
# and no branch targets landing on any guarded call.
METHODS = (
    (
        888409,  # IsoElement.controlAnimation
        (
            240, 273, 306, 339, 372, 394, 523, 542, 633, 652, 736, 834,
            979, 998, 1306, 1325, 1380, 1482, 1572, 1630, 1664, 1698, 1732, 1832,
        ),
        (
            143, 186, 225, 258, 291, 324, 357, 379, 452, 495, 508, 527, 562,
            605, 618, 637, 661, 678, 721, 745, 761, 817, 838, 868, 902, 964,
            983, 1007, 1015, 1035, 1052, 1095, 1111, 1229, 1291, 1310, 1329,
            1345, 1424, 1467, 1518, 1551, 1600, 1615, 1634, 1649, 1668, 1683,
            1702, 1717, 1736, 1785, 1801,
        ),
    ),
)


def enabled():
    return os.environ.get("FA_SOCIAL_EMPIRES_FRAME_PATCH", "1") != "0"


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
    seek = load + call
    return (
        b"\x63" + _u30(local)                       # setlocal destination
        + b"\x2a\x66" + _u30(CURRENT_FRAME)         # dup; getproperty currentFrame
        + load + b"\x1a\x07\x00\x00"                # ifstrictne seek
        + b"\x4f" + _u30(STOP) + b"\x00"            # callpropvoid stop, 0
        + b"\x10" + len(seek).to_bytes(3, "little") # jump end
        + seek                                      # original gotoAndStop, 1
        + b"\x08" + _u30(local)                     # kill destination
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
