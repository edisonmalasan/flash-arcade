import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from flash_arcade_adapter import (
    GatewayAuthError,
    LockedAtomicJsonSaveStore,
    build_health_payload,
    enable_sqlite_wal,
    filter_neighbors_by_friends,
    sign_admin_grant_headers,
    sign_gateway_headers,
    strip_untrusted_identity_fields,
    verify_admin_grant_headers,
    verify_gateway_headers,
)


class PythonAdapterKitTests(unittest.TestCase):
    SECRET = "super-secret-gateway-hmac-key-32bytes"

    def test_hmac_sign_and_verify_roundtrip_and_rejections(self) -> None:
        headers = sign_gateway_headers(
            player_id="11111111-1111-4111-8111-111111111111",
            player_name="ace",
            player_role="Player",
            title_slug="social-empires",
            session_id="sess-1",
            friend_ids=["friend-b", "friend-a"],
            secret=self.SECRET,
            timestamp=1700000000,
        )
        identity = verify_gateway_headers(
            headers,
            expected_title_slug="social-empires",
            secret=self.SECRET,
            now_seconds=1700000020,
        )
        self.assertEqual(identity.player_id, "11111111-1111-4111-8111-111111111111")
        self.assertEqual(identity.friend_ids, ("friend-a", "friend-b"))

        # Tampered friend list fails
        tampered = dict(headers)
        tampered["X-FA-Friend-Ids"] = "friend-a,stranger"
        with self.assertRaises(GatewayAuthError) as ctx:
            verify_gateway_headers(
                tampered,
                expected_title_slug="social-empires",
                secret=self.SECRET,
                now_seconds=1700000020,
            )
        self.assertEqual(ctx.exception.code, "INVALID_SIGNATURE")

        # Wrong slug fails
        with self.assertRaises(GatewayAuthError) as ctx_slug:
            verify_gateway_headers(
                headers,
                expected_title_slug="empires-and-allies",
                secret=self.SECRET,
                now_seconds=1700000020,
            )
        self.assertEqual(ctx_slug.exception.code, "TITLE_SLUG_MISMATCH")

        # Expired timestamp fails
        with self.assertRaises(GatewayAuthError) as ctx_exp:
            verify_gateway_headers(
                headers,
                expected_title_slug="social-empires",
                secret=self.SECRET,
                now_seconds=1700001000,
            )
        self.assertEqual(ctx_exp.exception.code, "EXPIRED_TIMESTAMP")

    def test_strips_untrusted_client_identity_fields(self) -> None:
        cleaned = strip_untrusted_identity_fields(
            {
                "USERID": "victim-id",
                "user_key": "123456789",
                "fb_sig_user": "victim-id",
                "action": "collect_gold",
            },
            verified_player_id="verified-alice",
        )
        self.assertEqual(cleaned, {"action": "collect_gold", "USERID": "verified-alice"})

    def test_locked_atomic_json_store_concurrency_and_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = LockedAtomicJsonSaveStore(tmp, lambda pid: {"uid": pid, "gold": 0})
            errors: list[Exception] = []

            def worker() -> None:
                try:
                    for _ in range(25):
                        store.mutate("player-alice", lambda d: d.__setitem__("gold", d["gold"] + 1))
                except Exception as exc:  # pragma: no cover
                    errors.append(exc)

            threads = [threading.Thread(target=worker) for _ in range(4)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()

            self.assertEqual(errors, [])
            alice_save = store.load_or_create("player-alice")
            self.assertEqual(alice_save["gold"], 100)

            with self.assertRaises(ValueError):
                store.load_or_create("../escape")

            reset = store.reset_save("player-alice")
            self.assertEqual(reset["gold"], 0)
            self.assertTrue(store.check_writable())

    def test_sqlite_wal_and_neighbor_filtering_and_health(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = sqlite3.connect(Path(tmp) / "test.db")
            enable_sqlite_wal(conn)
            mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
            self.assertEqual(mode.lower(), "wal")
            conn.close()

        neighbors = filter_neighbors_by_friends(
            {"alice": {"id": "alice"}, "bob": {"id": "bob"}, "stranger": {"id": "stranger"}},
            verified_player_id="alice",
            accepted_friend_ids=["bob", "alice"],
            static_npcs=[{"id": "npc-arthur"}],
        )
        self.assertEqual(neighbors, [{"id": "npc-arthur"}, {"id": "bob"}])

        code_ok, ok_body = build_health_payload(
            title_slug="social-empires",
            repo="https://github.com/AcidCaos/socialemperors",
            pinned_commit="f642e0b",
            checks={"storage": "ok"},
        )
        self.assertEqual(code_ok, 200)
        self.assertEqual(ok_body["status"], "ok")

        code_bad, bad_body = build_health_payload(
            title_slug="social-empires",
            repo="https://github.com/AcidCaos/socialemperors",
            pinned_commit="f642e0b",
            checks={"storage": "error"},
        )
        self.assertEqual(code_bad, 503)
        self.assertEqual(bad_body["status"], "degraded")

    def test_admin_grant_hmac_sign_and_verify_roundtrip_and_rejections(self) -> None:
        body = {
            "grantId": "33333333-3333-4333-8333-333333333333",
            "titleSlug": "empires-and-allies",
            "targetPlayerId": "11111111-1111-4111-8111-111111111111",
            "adminPlayerId": "22222222-2222-4222-8222-222222222222",
            "resourceKey": "coins",
            "amount": 5000,
            "itemId": None,
            "characterId": None,
        }
        headers = sign_admin_grant_headers(
            grant_id=body["grantId"],
            admin_player_id=body["adminPlayerId"],
            target_player_id=body["targetPlayerId"],
            title_slug=body["titleSlug"],
            resource_key=body["resourceKey"],
            amount=body["amount"],
            secret=self.SECRET,
            timestamp=1700000000,
        )
        ctx = verify_admin_grant_headers(
            headers,
            body,
            expected_title_slug="empires-and-allies",
            secret=self.SECRET,
            now_seconds=1700000020,
        )
        self.assertEqual(ctx.grant_id, body["grantId"])
        self.assertEqual(ctx.admin_player_id, body["adminPlayerId"])

        # Tampered amount fails
        with self.assertRaises(GatewayAuthError) as ctx_amt:
            verify_admin_grant_headers(
                headers,
                {**body, "amount": 999999},
                expected_title_slug="empires-and-allies",
                secret=self.SECRET,
                now_seconds=1700000020,
            )
        self.assertEqual(ctx_amt.exception.code, "INVALID_SIGNATURE")

        # Wrong slug fails
        with self.assertRaises(GatewayAuthError) as ctx_slug:
            verify_admin_grant_headers(
                headers,
                body,
                expected_title_slug="social-empires",
                secret=self.SECRET,
                now_seconds=1700000020,
            )
        self.assertEqual(ctx_slug.exception.code, "TITLE_SLUG_MISMATCH")

        # Expired timestamp fails
        with self.assertRaises(GatewayAuthError) as ctx_exp:
            verify_admin_grant_headers(
                headers,
                body,
                expected_title_slug="empires-and-allies",
                secret=self.SECRET,
                now_seconds=1700001000,
            )
        self.assertEqual(ctx_exp.exception.code, "EXPIRED_TIMESTAMP")


if __name__ == "__main__":
    unittest.main()
