"""Optional real-template and AMF smoke test. Run inside the patched source root."""

import json
import sys
import tempfile
from pathlib import Path

from support import ALICE, BOB, CAROL, SECRET, request, signed

sys.path.insert(0, str(Path.cwd()))
import pyamf
from pyamf import remoting

from adapter.__main__ import Runtime
from adapter.assets import Assets
from adapter.farms import Farms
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
    print("PASS: pinned template, AMF0/AMF3, owner writes and read-only Neighbor visits")


if __name__ == "__main__":
    main()
