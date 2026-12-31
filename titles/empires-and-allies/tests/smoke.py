"""Optional integration check in the built image with provisioned settings."""

import os
import sqlite3
from tempfile import TemporaryDirectory
from uuid import uuid4

import msgspec
from pyamf import AMF0, AMF3, ASObject, remoting

from adapter import AMF, FILES, SLUG
from adapter.grants import LEVEL_XP
from flash_arcade_adapter import sign_admin_grant_headers, sign_gateway_headers


def headers(player, friends=()):
    return sign_gateway_headers(player_id=player, player_name=player, player_role="Player",
                                title_slug=SLUG, session_id="session-" + player,
                                friend_ids=friends, secret=os.environ["FA_GATEWAY_HMAC_SECRET"])


def rpc(client, actor, method, params, version=AMF0):
    envelope = remoting.Envelope(version)
    command = ASObject(functionName=method, params=params, sequence=1, uid=999)
    envelope["/1"] = remoting.Request("BaseService.dispatchBatch", [{"uid": 999}, [command]])
    return client.post(FILES + AMF, headers=actor, content_type="application/x-amf",
                       data=remoting.encode(envelope).getvalue())


def check_grant(client):
    target, admin, grant_id = (str(uuid4()) for _ in range(3))
    actor = headers(target)
    assert client.get("/_fa/balances", headers=actor).status_code == 404
    assert rpc(client, actor, "UserService.initUser", []).status_code == 200
    signed = sign_admin_grant_headers(
        grant_id=grant_id, admin_player_id=admin, target_player_id=target, title_slug=SLUG,
        resource_key="coins", amount=45, secret=os.environ["FA_GATEWAY_HMAC_SECRET"])
    body = dict(grantId=grant_id, titleSlug=SLUG, adminPlayerId=admin, targetPlayerId=target,
                resourceKey="coins", amount=45, reason="Smoke test")

    def snapshot():
        db = sqlite3.connect(os.environ["FA_SAVE_DB"])
        try:
            data, = db.execute("SELECT data FROM saves WHERE player_id=?", (target,)).fetchone()
            return msgspec.msgpack.decode(data)
        finally:
            db.close()

    expected = snapshot()
    expected["user_object"]["userInfo"]["world"]["resources"]["coins"] += 45
    for replay in (False, True):
        result = client.post("/_fa/internal/admin-grant", headers=signed, json=body)
        assert result.status_code == 200, result.data
        assert result.json["idempotentReplay"] is replay
        assert snapshot() == expected
    assert client.get("/_fa/balances", headers=actor).json["balances"]["coins"] == 5045
    reload = rpc(client, actor, "UserService.initUser", [], AMF3)
    data = remoting.decode(reload.data)["/1"].body["data"][0]["data"]
    assert data["userInfo"]["world"]["resources"]["coins"] == 5045

    from game_settings import game_settings

    levels = game_settings["settings"]["levels"]["level"]
    assert [(int(row["-num"]), int(row["-requiredXP"])) for row in levels] == list(enumerate(LEVEL_XP, 1))
    body.update(grantId=str(uuid4()), resourceKey="level", amount=len(LEVEL_XP))
    signed = sign_admin_grant_headers(
        grant_id=body["grantId"], admin_player_id=admin, target_player_id=target, title_slug=SLUG,
        resource_key="level", amount=body["amount"], secret=os.environ["FA_GATEWAY_HMAC_SECRET"])
    expected = snapshot()
    expected["user_object"]["userInfo"]["player"].update(level=85, xp=234419)
    result = client.post("/_fa/internal/admin-grant", headers=signed, json=body)
    assert result.status_code == 200 and snapshot() == expected, result.data
    reload = rpc(client, actor, "UserService.initUser", [], AMF3)
    player = remoting.decode(reload.data)["/1"].body["data"][0]["data"]["userInfo"]["player"]
    assert (player["level"], player["xp"]) == (85, 234419)

    # A quest can advance a configured island beyond the last explicit energy cap.
    from flask import session
    from quest_engine import do_rewards

    with client.application.test_request_context():
        session.update(snapshot())
        player = session["user_object"]["userInfo"]["player"]
        player.update(level=66, xp=46222)
        do_rewards("Quest", {"_type": "xp", "_count": "1"}, {})
        assert (player["level"], player["xp"], player["energyMax"]) == (67, 46223, 46)


def run():
    from empires_server import app

    app.testing = True
    client = app.test_client()
    alice, bob = headers("Alice"), headers("Bob")
    assert client.get("/health").status_code == 200
    assert client.get("/ruffle.html").status_code == 401
    for path in ("/home.html", "/ruffle.html"):
        page = client.get(path, headers=alice)
        assert page.status_code == 200 and b"Alice" in page.data
        assert b"session.js" not in page.data and b"changeSession" not in page.data
        assert "Set-Cookie" not in page.headers
        if path == "/ruffle.html":
            assert b"rteFixAmf0" in page.data and b"window.location.origin" in page.data

    ids = []
    for actor, version in [(alice, AMF0), (bob, AMF3)]:
        result = rpc(client, actor, "UserService.initUser", [], version)
        assert result.status_code == 200
        response = remoting.decode(result.data)["/1"].body["data"][0]
        uid = response["data"]["userInfo"]["player"]["uid"]
        assert uid == response["userId"] and uid != 999
        ids.append(uid)
    assert ids[0] != ids[1]
    assert rpc(client, alice, "WorldService.loadWorld", [ids[1], None, False]).status_code == 403
    friends = headers("Alice", ["Bob"])
    assert rpc(client, friends, "WorldService.loadWorld", [ids[1], None, False]).status_code == 200
    name = "BobsIsland"
    assert rpc(client, bob, "UserService.setWorldName", [name]).status_code == 200
    assert name.encode() in client.get("/ruffle.html", headers=friends).data
    assert name.encode() not in client.get("/ruffle.html", headers=alice).data
    result = rpc(client, alice, "UserService.initUser", [])
    neighbors = remoting.decode(result.data)["/1"].body["data"][0]["data"]["neighbors"]
    assert ids[1] not in [n["uid"] for n in neighbors]
    assert -1 in [n["uid"] for n in neighbors]
    assert client.post("/_fa/reset", headers=bob | {"X-Confirm-Reset": SLUG}).status_code == 204
    assert name.encode() not in client.get("/ruffle.html", headers=friends).data
    fresh = rpc(client, bob, "UserService.initUser", [])
    assert remoting.decode(fresh.data)["/1"].body["data"][0]["userId"] == ids[1]
    check_grant(client)
    print("Pinned Flask, ExternalInterface, AMF0/3, Friend visit and MessagePack grant checks passed.")


if __name__ == "__main__":
    with TemporaryDirectory() as temp:
        os.environ["FA_SAVE_DB"] = os.path.join(temp, "save.db")
        os.environ["FA_GATEWAY_HMAC_SECRET"] = "smoke-only"
        run()
