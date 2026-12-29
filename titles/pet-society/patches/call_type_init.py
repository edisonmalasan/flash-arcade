"""Ignore both client-supplied strings, including FlashVars, even in batches."""

from ...utils.datastream.output_data_stream import OutputDataStream


def handle_init(stream, context):
    stream.readString()
    stream.readString()
    response = OutputDataStream()
    response.writeString(context["session_id"])
    return response.getvalue()
