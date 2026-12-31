"""Run at image build time against the pinned, patched Emulator and Flask."""

import gzip
import zlib

import mascotsociety
import test_grants
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from flash_arcade_adapter import sign_gateway_headers
from mascotsociety import Profile, database_handler
from mascotsociety.handling.handler import handle_message
from mascotsociety.utils.datastream.input_data_stream import InputDataStream
from mascotsociety.utils.pets.rpc_response import RpcResponse
from mascotsociety.utils.share import NetworkUid

from adapter.game import Game, playfish_uid
from adapter.storage import BinaryStore
from adapter.web import Adapter, make_app

SEED = Path(mascotsociety.__file__).with_name("profile.pet").read_bytes()


class NativeGrants(test_grants.GrantTests):
    def make_game(self, store):
        return Game(store, SEED, Profile, NetworkUid, InputDataStream, handle_message)

    def test_level_only_replaces_native_points_varint_and_level_byte(self):
        before = self.path.read_bytes()
        user = self.game._decode(before).user
        self.assertEqual((user.petPoints, user.petLevel), (222, 3))
        seed_pair = b"\x81\x5e\x03"
        self.assertEqual(before.count(seed_pair), 1)
        reply, status = self.post(test_grants.request(resourceKey="level", amount=100))
        self.assertEqual(status, 200, reply)
        self.assertEqual((reply["beforeBalance"], reply["afterBalance"]), (4, 100))
        self.assertEqual(self.path.read_bytes(), before.replace(seed_pair, b"\xe0\xe6\x50\x63"))
        self.assertEqual(self.post(test_grants.request(resourceKey="level", amount=1))[1], 200)
        self.assertEqual(self.path.read_bytes(), before.replace(seed_pair, b"\x00\x00"))

    def test_varint_growth_preserves_every_other_byte(self):
        for key, field in test_grants.FIELDS.items():
            profile = self.game._decode(self.path.read_bytes())
            self.assertTrue(profile.user.ownedItems)
            self.assertTrue(profile.friends)
            setattr(profile if key == "cash" else profile.user, field, 127)
            before = profile.serialize()
            self.path.write_bytes(before)
            self.assertEqual(self.post(test_grants.request(resourceKey=key))[1], 200)
            after = self.path.read_bytes()
            pos = next(i for i, (a, b) in enumerate(zip(before, after)) if a != b)
            self.assertEqual(before[pos], 127)
            self.assertEqual(after, before[:pos] + b"\x81\x00" + before[pos+1:])


class NativeSmoke(TestCase):
    def test_native_rpc(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        game = Game(BinaryStore(root), SEED, Profile, NetworkUid, InputDataStream, handle_message)
        app = make_app(Adapter(game, "secret", "https://title.example", "https://cdn.example", b"stub"))
        client = app.test_client()
        player = "01234567-0000-4000-8000-000000000000"
        headers = sign_gateway_headers(
            player_id=player, player_name="Test", player_role="Player", title_slug="pet-society",
            session_id="gateway", friend_ids=[], secret="secret",
        )
        self.assertEqual(client.post("/api").status_code, 401)
        self.assertEqual(client.get("/health").status_code, 200)

        def call(message, body=b"", status=200):
            response = client.post("/api?facebook_user_id=42", headers=headers,
                                   content_type="application/octet-stream",
                                   data=bytes([0, message]) + b"\x04fake" + body)
            self.assertEqual(response.status_code, status)
            if status == 200:
                self.assertEqual(response.data[:2], bytes([0, message]))
                return RpcResponse(InputDataStream(response.data[2:]))

        session = call(1, b"\x00\x02id").readString()
        self.assertIn("pf_session_id=" + session, client.get("/index.html", headers=headers).text)
        self.assertNotEqual(session, "fake")
        load = call(20, b"target")
        load.readUintvar31()
        self.assertEqual(load.readUserInfo().id.playfishUid, playfish_uid(player))
        cafe = call(19)
        self.assertEqual({npc.id for npc in cafe.readArray(cafe.readUserInfo)}, game.npc_ids)
        self.assertEqual(len(game.npc_ids), 2)

        # SAVE with empty stats, nullable properties, four flags, and one audit
        # reporting a visit to UID 42. The visit cannot redirect the write.
        audit = b"\x01\x01\x00\x01\x02\x0242\x2a"
        call(23, b"\x03Pip" + bytes(44) + b"\x01" + bytes(4) + audit)
        load = call(20)
        load.readUintvar31()
        pet = load.readUserInfo()
        self.assertEqual((pet.id.playfishUid, pet.petName), (playfish_uid(player), "Pip"))

        # A real currency mutation with a synthetic catalog entry needs no CDN.
        database_handler.items.append({"token": "test", "cost": "2", "sellValue": "3"})
        before = call(234).readUintvar32()
        call(32, b"\x04test")
        self.assertEqual(call(234).readUintvar32(), before - 2)
        path = root / player / "profile.pet"
        saved = path.read_bytes()
        # Valid exchange followed by a truncated SAVE must roll back the batch.
        call(255, b"\x00\x02\x20\x05\x04test\x17\x00", status=400)
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(client.post("/_fa/reset", headers={**headers, "X-Confirm-Reset": "pet-society"}).status_code, 200)
        self.assertEqual(call(234).readUintvar32(), before)


class AssetTests(TestCase):
    def setUp(self):
        from adapter.assets import local_files
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.origin = "http://127.0.0.1:5055"
        for folder in ("res", "assets"):
            (self.root / folder).mkdir()
        for name in ("sdUOjb0FwR", "iEZxrLoUmL"):
            (self.root / "res" / name).write_text(
                '<config><paths><path src="/assets/"/></paths>'
                '<resource src="sdUOjb0FwR" length="1"/></config>')
        (self.root / "assets/nioCoUxmRd").write_bytes(b"<items/>")
        for name in ("YMtWIOks1W", "A5Ktfpl8gu"):
            (self.root / "assets" / name).write_bytes(zlib.compress(b"<items/>"))
        files = local_files(self.root, self.origin)
        game = Game(BinaryStore(self.root / "saves"), SEED, Profile, NetworkUid, InputDataStream, handle_message)
        self.client = make_app(Adapter(game, "secret", self.origin, self.origin, b"stub",
                                       local_asset=files)).test_client()
        self.headers = sign_gateway_headers(
            player_id="01234567-0000-4000-8000-000000000000", player_name="Test",
            player_role="Player", title_slug="pet-society", session_id="gateway",
            friend_ids=[], secret="secret")

    def get(self, path, **extra):
        response = self.client.get(path, headers={**self.headers, **extra})
        self.addCleanup(response.close)
        return response

    def test_private_static_revalidation_after_authentication(self):
        for path in ("/loader.swf", "/pet-society/assets/YMtWIOks1W", "/pet-society/assets/A5Ktfpl8gu"):
            response = self.get(path, **{"Accept-Encoding": "gzip"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["Cache-Control"], "private, max-age=86400")
            self.assertNotIn("Content-Encoding", response.headers)
            if path != "/loader.swf":
                self.assertEqual(zlib.decompress(response.data), b"<items/>")
            check = {"If-None-Match": response.headers["ETag"]}
            cached = self.get(path, **check)
            self.assertEqual((cached.status_code, cached.data), (304, b""))
            self.assertEqual(cached.headers["Cache-Control"], "private, max-age=86400")
            denied = self.client.get(path, headers=check)
            self.assertEqual(denied.status_code, 401)
            self.assertEqual(denied.headers["Cache-Control"], "private, no-store")

    def test_xml_variants(self):
        for name in ("res/iEZxrLoUmL", "res/sdUOjb0FwR", "assets/nioCoUxmRd"):
            path = "/pet-society/" + name
            raw = self.get(path, **{"Accept-Encoding": "gzip;q=0"})
            self.assertEqual(raw.headers["Cache-Control"], "private, max-age=86400")
            self.assertNotIn("Content-Encoding", raw.headers)
            wildcard_excluded = self.get(path, **{"Accept-Encoding": "gzip;q=0, *;q=1"})
            self.assertNotIn("Content-Encoding", wildcard_excluded.headers)
            if name.startswith("res"):
                self.assertIn((self.origin + "/pet-society/assets/").encode(), raw.data)
            ranged = self.get(path, **{"Accept-Encoding": "gzip", "Range": "bytes=0-4"})
            self.assertEqual(ranged.status_code, 206)
            self.assertNotIn("Content-Encoding", ranged.headers)
            self.assertEqual(ranged.data, raw.data[:5])
            headers = {"Accept-Encoding": "br, GZip;q=0.5", "If-None-Match": raw.headers["ETag"]}
            compressed = self.get(path, **headers)
            self.assertEqual(compressed.status_code, 200)
            self.assertEqual(compressed.headers["Cache-Control"], "private, max-age=86400")
            self.assertEqual(compressed.headers["Content-Encoding"], "gzip")
            self.assertEqual(gzip.decompress(compressed.data), raw.data)
            self.assertNotEqual(raw.headers["ETag"], compressed.headers["ETag"])
            headers["If-None-Match"] = compressed.headers["ETag"]
            cached = self.get(path, **headers)
            self.assertEqual(cached.status_code, 304)
            self.assertEqual(cached.headers["Cache-Control"], "private, max-age=86400")
            for response in (raw, ranged, compressed, cached):
                self.assertIn("Accept-Encoding", response.vary)

    def test_dynamic_and_error_responses_are_never_stored(self):
        for path in ("/", "/index.html", "/play.html", "/health", "/_fa/reset",
                     "/pet-society/assets/missing", "/pet-society/res/../profile.pet"):
            response = self.get(path)
            self.assertEqual(response.headers["Cache-Control"], "private, no-store", path)
            self.assertNotIn("ETag", response.headers, path)
        for data in (b"\x00\xea\x00", b""):
            response = self.client.post("/api", data=data, headers=self.headers,
                                        content_type="application/octet-stream")
            self.assertEqual(response.headers["Cache-Control"], "private, no-store")
            self.assertNotIn("ETag", response.headers)


if __name__ == "__main__":
    main(verbosity=2)
