"""Standard Game Adapter /health response builder."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Mapping


def build_health_payload(
    *,
    title_slug: str,
    repo: str,
    pinned_commit: str,
    checks: Mapping[str, str],
) -> tuple[int, dict[str, object]]:
    healthy = all(state == "ok" for state in checks.values())
    status_code = 200 if healthy else 503
    payload: dict[str, object] = {
        "status": "ok" if healthy else "degraded",
        "titleSlug": title_slug,
        "emulator": {
            "repo": repo,
            "pinnedCommit": pinned_commit,
        },
        "checks": dict(checks),
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    return status_code, payload
