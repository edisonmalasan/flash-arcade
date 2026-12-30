"""Runtime-only integration. Host contract tests need no Flask or Py3AMF."""

import os

import msgspec
from flask import abort, current_app, g, request
from flask.sessions import SecureCookieSession, SessionInterface

from . import Gateway
from .protocol import bind_amf, external_interface
from .storage import Saves


class NativeCodec:
    encode = staticmethod(msgspec.msgpack.encode)

    @staticmethod
    def decode(data):
        try:
            return msgspec.msgpack.decode(data)
        except msgspec.DecodeError as exc:
            raise ValueError("Invalid MessagePack save") from exc


class GameSessions(SessionInterface):
    def __init__(self, saves, encode_hook, decode_objects):
        self.saves = saves
        self.encoder = msgspec.msgpack.Encoder(enc_hook=encode_hook)
        self.decode_objects = decode_objects

    def decode(self, zid, data):
        save = self.decode_objects(msgspec.msgpack.decode(data)) if data else {}
        if "user_object" in save:
            save["user_object"]["userInfo"]["player"]["uid"] = zid
        return save

    def open_session(self, app, request):
        env = request.environ
        if "fa.zid" not in env:
            return SecureCookieSession()
        return SecureCookieSession(self.decode(env["fa.zid"], env["fa.data"]))

    def save_session(self, app, session, response):
        if "fa.zid" in request.environ:
            response.cache_control.no_store = True
            if request.method == "POST" and response.status_code == 200 and "user_object" in session:
                session["user_object"]["userInfo"]["player"]["uid"] = zid()
                self.saves.write(identity(), self.encoder.encode(dict(session)))


def identity():
    return request.environ["fa.identity"]


def zid():
    return request.environ["fa.zid"]


def get_saves():
    if "friends" not in g:
        sessions = current_app.session_interface
        g.friends = [sessions.decode(uid, data) for uid, data in sessions.saves.friends(identity())]
    return g.friends


def store_session(save):
    # Legacy tending and invasion handlers try to persist a Neighbor's snapshot.
    # These snapshots are disposable. Only GameSessions can write the actor's row.
    return None


def bind_request(envelope, allies):
    def allowed_worlds():
        return {int(key) for key in allies} | {
            save["user_object"]["userInfo"]["player"]["uid"] for save in get_saves()
        }

    try:
        bind_amf(envelope, zid(), allowed_worlds)
    except PermissionError:
        abort(403)
    except (ValueError, IndexError, TypeError, KeyError, OverflowError):
        abort(400)


def page_data(picture, friends, app_ids):
    return external_interface(identity(), zid(), picture, friends, app_ids)


def install(app, socketio, encode_hook, decode_objects):
    saves = Saves(os.environ.get("FA_SAVE_DB", "/data/save.db"))
    app.config.update(SESSION_COOKIE_HTTPONLY=True, MAX_CONTENT_LENGTH=8 * 1024 * 1024)
    app.session_interface = GameSessions(saves, encode_hook, decode_objects)
    socketio.init_app(app, async_mode="threading")
    app.wsgi_app = Gateway(app.wsgi_app, saves, os.environ["FA_GATEWAY_HMAC_SECRET"],
                           codec=NativeCodec)
