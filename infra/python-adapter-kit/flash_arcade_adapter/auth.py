"""Canonical Flash Arcade Edge Auth Gateway HMAC header verification (stdlib only)."""

from __future__ import annotations

import hashlib
import hmac
import time
from dataclasses import dataclass
from typing import Iterable, Mapping

ALLOWED_ROLES = frozenset({"Player", "Moderator", "Admin"})

UNTRUSTED_IDENTITY_KEYS = frozenset(
    {
        "userid",
        "user_id",
        "uid",
        "fb_sig_user",
        "user_key",
        "account",
        "session_key",
        "session_id",
        "dname",
        "snum",
    }
)


class GatewayAuthError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 401) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class GatewayIdentity:
    player_id: str
    player_name: str
    player_role: str
    title_slug: str
    session_id: str
    friend_ids: tuple[str, ...]
    timestamp: int


def normalize_friend_ids(friend_ids: Iterable[str]) -> list[str]:
    cleaned = {fid.strip() for fid in friend_ids if fid and fid.strip()}
    return sorted(cleaned)


def build_canonical_payload(
    *,
    timestamp: str,
    title_slug: str,
    player_id: str,
    session_id: str,
    player_role: str,
    friend_ids_csv: str,
) -> str:
    return ".".join(
        [timestamp, title_slug, player_id, session_id, player_role, friend_ids_csv]
    )


def compute_gateway_signature(secret: str, canonical_payload: str) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        canonical_payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def sign_gateway_headers(
    *,
    player_id: str,
    player_name: str,
    player_role: str,
    title_slug: str,
    session_id: str,
    friend_ids: Iterable[str],
    secret: str,
    timestamp: int | None = None,
) -> dict[str, str]:
    ts_str = str(int(time.time()) if timestamp is None else int(timestamp))
    friend_csv = ",".join(normalize_friend_ids(friend_ids))
    payload = build_canonical_payload(
        timestamp=ts_str,
        title_slug=title_slug,
        player_id=player_id,
        session_id=session_id,
        player_role=player_role,
        friend_ids_csv=friend_csv,
    )
    signature = compute_gateway_signature(secret, payload)
    return {
        "X-FA-Player-Id": player_id,
        "X-FA-Player-Name": player_name,
        "X-FA-Player-Role": player_role,
        "X-FA-Title-Slug": title_slug,
        "X-FA-Session-Id": session_id,
        "X-FA-Friend-Ids": friend_csv,
        "X-FA-Timestamp": ts_str,
        "X-FA-Signature": signature,
    }


def _read_header(headers: Mapping[str, str], lower_name: str) -> str | None:
    for key, val in headers.items():
        if key.lower() == lower_name:
            return val
    return None


def verify_gateway_headers(
    headers: Mapping[str, str],
    *,
    expected_title_slug: str,
    secret: str,
    now_seconds: int | None = None,
    max_skew_seconds: int = 300,
) -> GatewayIdentity:
    player_id = (_read_header(headers, "x-fa-player-id") or "").strip()
    player_name = (_read_header(headers, "x-fa-player-name") or "").strip()
    player_role = (_read_header(headers, "x-fa-player-role") or "").strip()
    title_slug = (_read_header(headers, "x-fa-title-slug") or "").strip()
    session_id = (_read_header(headers, "x-fa-session-id") or "").strip()
    friend_ids_csv = (_read_header(headers, "x-fa-friend-ids") or "").strip()
    timestamp_str = (_read_header(headers, "x-fa-timestamp") or "").strip()
    signature = (_read_header(headers, "x-fa-signature") or "").strip()

    if not all([player_id, player_name, player_role, title_slug, session_id, timestamp_str, signature]):
        raise GatewayAuthError("MISSING_HEADERS", "Missing required X-FA-* gateway headers.", 401)

    if player_role not in ALLOWED_ROLES:
        raise GatewayAuthError("INVALID_ROLE", "Invalid X-FA-Player-Role header.", 401)

    if title_slug != expected_title_slug:
        raise GatewayAuthError(
            "TITLE_SLUG_MISMATCH",
            f"Expected title slug '{expected_title_slug}', got '{title_slug}'.",
            403,
        )

    if not timestamp_str.isdigit():
        raise GatewayAuthError("INVALID_TIMESTAMP", "Malformed X-FA-Timestamp header.", 401)

    ts = int(timestamp_str)
    now = int(time.time()) if now_seconds is None else int(now_seconds)
    if abs(now - ts) > max_skew_seconds:
        raise GatewayAuthError("EXPIRED_TIMESTAMP", "Gateway signature timestamp outside skew window.", 401)

    payload = build_canonical_payload(
        timestamp=timestamp_str,
        title_slug=title_slug,
        player_id=player_id,
        session_id=session_id,
        player_role=player_role,
        friend_ids_csv=friend_ids_csv,
    )
    expected_sig = compute_gateway_signature(secret, payload)
    if not hmac.compare_digest(signature.lower(), expected_sig):
        raise GatewayAuthError("INVALID_SIGNATURE", "Gateway HMAC signature verification failed.", 401)

    friends = tuple(fid.strip() for fid in friend_ids_csv.split(",") if fid.strip())
    return GatewayIdentity(
        player_id=player_id,
        player_name=player_name,
        player_role=player_role,
        title_slug=title_slug,
        session_id=session_id,
        friend_ids=friends,
        timestamp=ts,
    )


def strip_untrusted_identity_fields(
    params: Mapping[str, object],
    verified_player_id: str,
    canonical_key: str = "USERID",
) -> dict[str, object]:
    """Removes untrusted client identity fields and forces canonical verified player_id."""
    sanitized = {
        k: v for k, v in params.items() if k.lower() not in UNTRUSTED_IDENTITY_KEYS
    }
    sanitized[canonical_key] = verified_player_id
    return sanitized


@dataclass(frozen=True)
class AdminGrantAuthContext:
    grant_id: str
    admin_player_id: str
    title_slug: str
    timestamp: int


def build_canonical_admin_grant_payload(
    *,
    timestamp: str,
    title_slug: str,
    grant_id: str,
    admin_player_id: str,
    target_player_id: str,
    resource_key: str,
    amount: int | str,
    item_id: str | None = None,
    character_id: str | None = None,
) -> str:
    return ".".join(
        [
            "admin-grant",
            str(timestamp),
            title_slug,
            grant_id,
            admin_player_id,
            target_player_id,
            resource_key,
            str(amount),
            item_id or "",
            character_id or "",
        ]
    )


def sign_admin_grant_headers(
    *,
    grant_id: str,
    admin_player_id: str,
    target_player_id: str,
    title_slug: str,
    resource_key: str,
    amount: int,
    secret: str,
    item_id: str | None = None,
    character_id: str | None = None,
    timestamp: int | None = None,
) -> dict[str, str]:
    ts_str = str(int(time.time()) if timestamp is None else int(timestamp))
    payload = build_canonical_admin_grant_payload(
        timestamp=ts_str,
        title_slug=title_slug,
        grant_id=grant_id,
        admin_player_id=admin_player_id,
        target_player_id=target_player_id,
        resource_key=resource_key,
        amount=amount,
        item_id=item_id,
        character_id=character_id,
    )
    signature = compute_gateway_signature(secret, payload)
    return {
        "X-FA-Admin-Grant-Id": grant_id,
        "X-FA-Admin-Actor-Id": admin_player_id,
        "X-FA-Title-Slug": title_slug,
        "X-FA-Timestamp": ts_str,
        "X-FA-Signature": signature,
    }


def verify_admin_grant_headers(
    headers: Mapping[str, str],
    body: Mapping[str, object],
    *,
    expected_title_slug: str,
    secret: str,
    now_seconds: int | None = None,
    max_skew_seconds: int = 300,
) -> AdminGrantAuthContext:
    grant_id = (_read_header(headers, "x-fa-admin-grant-id") or "").strip()
    admin_actor_id = (_read_header(headers, "x-fa-admin-actor-id") or "").strip()
    title_slug = (_read_header(headers, "x-fa-title-slug") or "").strip()
    timestamp_str = (_read_header(headers, "x-fa-timestamp") or "").strip()
    signature = (_read_header(headers, "x-fa-signature") or "").strip()

    if not all([grant_id, admin_actor_id, title_slug, timestamp_str, signature]):
        raise GatewayAuthError(
            "MISSING_HEADERS",
            "Missing required X-FA-Admin-* internal grant headers.",
            401,
        )

    body_title_slug = str(body.get("titleSlug") or "")
    if title_slug != expected_title_slug or body_title_slug != expected_title_slug:
        raise GatewayAuthError(
            "TITLE_SLUG_MISMATCH",
            f"Expected title slug '{expected_title_slug}', got '{title_slug}'.",
            403,
        )

    if grant_id != str(body.get("grantId") or "") or admin_actor_id != str(
        body.get("adminPlayerId") or ""
    ):
        raise GatewayAuthError(
            "HEADER_BODY_MISMATCH",
            "Admin grant headers do not match request body identifiers.",
            401,
        )

    if not timestamp_str.isdigit():
        raise GatewayAuthError(
            "INVALID_TIMESTAMP", "Malformed X-FA-Timestamp header.", 401
        )

    ts = int(timestamp_str)
    now = int(time.time()) if now_seconds is None else int(now_seconds)
    if abs(now - ts) > max_skew_seconds:
        raise GatewayAuthError(
            "EXPIRED_TIMESTAMP",
            "Admin grant signature timestamp outside skew window.",
            401,
        )

    raw_item = body.get("itemId")
    raw_char = body.get("characterId")
    payload = build_canonical_admin_grant_payload(
        timestamp=timestamp_str,
        title_slug=title_slug,
        grant_id=grant_id,
        admin_player_id=admin_actor_id,
        target_player_id=str(body.get("targetPlayerId") or ""),
        resource_key=str(body.get("resourceKey") or ""),
        amount=str(body.get("amount") if body.get("amount") is not None else ""),
        item_id=str(raw_item) if raw_item is not None else None,
        character_id=str(raw_char) if raw_char is not None else None,
    )
    expected_sig = compute_gateway_signature(secret, payload)
    if not hmac.compare_digest(signature.lower(), expected_sig):
        raise GatewayAuthError(
            "INVALID_SIGNATURE",
            "Admin grant HMAC signature verification failed.",
            401,
        )

    return AdminGrantAuthContext(
        grant_id=grant_id,
        admin_player_id=admin_actor_id,
        title_slug=title_slug,
        timestamp=ts,
    )
