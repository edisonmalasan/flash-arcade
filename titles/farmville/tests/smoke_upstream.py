"""Optional real-template and AMF smoke test. Run inside the patched source root."""

import json
import sys
import tempfile
from pathlib import Path

from support import ALICE, BOB, CAROL, SECRET, grant, grant_body, request, signed

sys.path.insert(0, str(Path.cwd()))
import pyamf
from pyamf import remoting

from adapter.__main__ import Runtime
from adapter.amf import encode_result
from adapter.assets import Assets
from adapter.farms import Farms
from adapter.grants import LEVEL_XP, LIMITS
from adapter.http import Application, GATEWAY


def rpc(app, headers, name, params, encoding=pyamf.AMF3, expected=200):
    envelope = remoting.Envelope(encoding)
    commands = [{"functionName": name, "params": params, "sequence": 1}]
    envelope["/1"] = remoting.Request("BaseService.dispatchBatch", [{"uid": BOB}, commands])
    body = remoting.encode(envelope).getvalue()
    status, reply = request(app, GATEWAY, headers, "POST", body)
    assert status == expected, (name, status)
    if status == 200:
        return remoting.decode(reply).bodies[0][1].body["data"][0]["data"]


def main():
    pack = Path(sys.argv[1]).resolve()
    runtime = Runtime(pack, "https://farmville.play.example.org")
    shared = {"name": "Farmer 🌱", "n": 0.125, "empty": {}}
    for result in ({"values": [shared, shared, True, False, None, "x" * 65536]},
                   json.loads(Path("villages/AcidCaos.json").read_bytes())):
        reference = remoting.Envelope(pyamf.AMF0)
        reference["/1"] = remoting.Response(result)
        assert encode_result("/1", result) == remoting.encode(reference, strict=True).getvalue()
    from game_settings import level_to_xp, xp_to_level

    maximum = LIMITS["level"]["maxAmount"]
    assert LEVEL_XP == tuple(level_to_xp(level) for level in range(1, maximum + 1))
    assert level_to_xp(maximum + 1) is None
    assets = Assets(pack, "https://cdn.example.org")
    npc = json.loads(Path("villages/AcidCaos.json").read_bytes())
    with tempfile.TemporaryDirectory() as directory:
        farms = Farms(directory, runtime.player.new_village, npc)
        app = Application(SECRET, farms, assets, runtime)
        for uid in (BOB, CAROL):
            assert request(app, "/play.html", signed(uid))[0] == 200
        headers = signed(friends=[BOB])
        status, html = request(app, "/play.html", headers, query="uid=" + CAROL)
        assert status == 200
        page = html.decode()
        for key in ("uid", "user_key", "fb_sig_user"):
            assert f"&{key}={ALICE}&" in page
        assert f'uid: "{ALICE}"' in page and CAROL not in page
        assert f'var appFriendIds = ["AcidCaos", "{BOB}"]' in page
        assert f'"uid": "{BOB}"' in page
        before = farms.store.load_readonly(BOB)
        data = rpc(app, headers, "UserService.initUser", ["spoof", 0, True, {}])
        assert data["userInfo"]["player"]["userId"] == ALICE
        assert data["userInfo"]["player"]["neighbors"] == ["AcidCaos", BOB]
        initial = farms.store.load_readonly(ALICE)
        for key in ("gold", "cash", "fuel", "turbo_chargers"):
            body = grant_body(key)
            assert grant(app, body)[0] == 200
            assert grant(app, body)[1]["idempotentReplay"]
        status, result = grant(app, grant_body("level", maximum))
        assert status == 200 and (result["beforeBalance"], result["afterBalance"]) == (1, maximum)
        credited = farms.store.load_readonly(ALICE)
        for field in ("questState", "world", "craftingState"):
            assert initial[field] == credited[field]
        data = rpc(app, headers, "UserService.initUser", ["spoof", 0, True, {}])
        player = data["userInfo"]["player"]
        assert "_fa_grants" not in data
        assert (player["gold"], player["cash"], player["energy"], data["energy"]) == (201, 6, 46, 46)
        assert player["energyManager"]["turboChargers"] == 1
        assert player["xp"] == level_to_xp(maximum) and xp_to_level(player["xp"]) == maximum
        assert len(farms.store.load_readonly(ALICE)["_fa_grants"]) == 5
        rpc(app, headers, "UserService.incrementActionCount", ["probe"], pyamf.AMF0)
        assert farms.store.load_readonly(ALICE)["userInfo"]["player"]["actionCounts"]["probe"] == 1
        for uid in ("AcidCaos", BOB):
            visit = rpc(app, headers, "WorldService.loadNeighborWorld", [uid])
            assert "world" in visit and "player" not in visit["user"]
        rpc(app, headers, "WorldService.loadNeighborWorld", [CAROL], expected=403)
        rpc(app, signed(), "WorldService.loadNeighborWorld", [BOB], expected=403)
        rpc(app, headers, "WorldService.performAction",
            ["neighborAct", {"id": 1, "className": "Plot"}, [{"hostId": BOB, "actionType": "plow"}]])
        assert farms.store.load_readonly(BOB) == before
    print("PASS: pinned template, AMF0/AMF3, private grant receipts, balances and read-only visits")


if __name__ == "__main__":
    main()
