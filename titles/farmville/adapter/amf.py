"""Fast AMF0 for JSON-compatible world data. Py3AMF handles other values."""

from struct import pack


class UnsupportedValue(Exception):
    pass


def encode_result(key, result):
    # One AMF0 response with no headers and an exact (strict) body length.
    target = (str(key) + "/onResult").encode()
    buf = bytearray(b"\x00\x00\x00\x00\x00\x01")
    buf.extend(pack(">H", len(target)) + target + b"\x00\x04null")
    size_pos = len(buf)
    buf.extend(b"\0" * 4)
    references = {}
    keys = {}

    def write(value):
        kind = type(value)
        if value is None:
            buf.append(5)
        elif kind is bool:
            buf.extend(b"\x01\x01" if value else b"\x01\x00")
        elif kind is float or kind is int:
            buf.extend(pack(">Bd", 0, float(value)))
        elif kind is str:
            raw = value.encode()
            buf.extend(pack(">BH", 2, len(raw)) if len(raw) <= 65535 else pack(">BI", 12, len(raw)))
            buf.extend(raw)
        elif kind is dict or kind is list:
            ref = id(value)
            if ref in references:
                buf.extend(pack(">BH", 7, references[ref]))
                return
            if len(references) > 65535:
                raise UnsupportedValue
            references[ref] = len(references)
            if kind is list:
                buf.extend(pack(">BI", 10, len(value)))
                for element in value:
                    write(element)
            else:
                buf.append(3)
                for name, element in value.items():
                    if type(name) is not str:
                        raise UnsupportedValue
                    encoded = keys.get(name)
                    if encoded is None:
                        raw = name.encode()
                        if len(raw) > 65535:
                            raise UnsupportedValue
                        keys[name] = encoded = pack(">H", len(raw)) + raw
                    buf.extend(encoded)
                    write(element)
                buf.extend(b"\x00\x00\x09")
        else:
            raise UnsupportedValue

    try:
        write(result)
    finally:
        # Break the recursive closure so large buffers are released immediately.
        del write
    buf[size_pos:size_pos + 4] = pack(">I", len(buf) - size_pos - 4)
    return bytes(buf)
