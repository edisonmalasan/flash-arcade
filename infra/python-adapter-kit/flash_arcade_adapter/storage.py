"""Hardened persistence helpers for Python Emulators (ADR 0010 & ADR 0013)."""

from __future__ import annotations

import copy
import json
import os
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any, Callable

SAFE_PLAYER_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{3,64}$")


class LockedAtomicJsonSaveStore:
    """Thread-safe, per-Player atomic JSON save store with strict cross-Player isolation."""

    def __init__(self, saves_dir: str | Path, default_factory: Callable[[str], dict[str, Any]]) -> None:
        self.saves_dir = Path(saves_dir)
        self.saves_dir.mkdir(parents=True, exist_ok=True)
        self._default_factory = default_factory
        self._locks_guard = threading.Lock()
        self._player_locks: dict[str, threading.RLock] = {}

    def _validate_player_id(self, player_id: str) -> str:
        if not SAFE_PLAYER_ID_RE.match(player_id):
            raise ValueError(f"Unsafe player_id '{player_id}'")
        return player_id

    def _lock_for(self, player_id: str) -> threading.RLock:
        with self._locks_guard:
            lock = self._player_locks.get(player_id)
            if lock is None:
                lock = threading.RLock()
                self._player_locks[player_id] = lock
            return lock

    def _save_path(self, player_id: str) -> Path:
        safe_id = self._validate_player_id(player_id)
        candidate = (self.saves_dir / f"{safe_id}.save.json").resolve()
        root = self.saves_dir.resolve()
        if candidate.parent != root:
            raise ValueError("Path traversal detected for Game Save.")
        return candidate

    def load_or_create(self, player_id: str) -> dict[str, Any]:
        safe_id = self._validate_player_id(player_id)
        with self._lock_for(safe_id):
            path = self._save_path(safe_id)
            if not path.exists():
                initial = self._default_factory(safe_id)
                self._atomic_write(path, initial)
                return copy.deepcopy(initial)
            with path.open("r", encoding="utf-8") as fh:
                return json.load(fh)

    def load_readonly(self, player_id: str) -> dict[str, Any] | None:
        safe_id = self._validate_player_id(player_id)
        with self._lock_for(safe_id):
            path = self._save_path(safe_id)
            if not path.exists():
                return None
            with path.open("r", encoding="utf-8") as fh:
                return json.load(fh)

    def mutate(
        self,
        player_id: str,
        mutator: Callable[[dict[str, Any]], Any],
    ) -> tuple[dict[str, Any], Any]:
        safe_id = self._validate_player_id(player_id)
        with self._lock_for(safe_id):
            data = self.load_or_create(safe_id)
            result = mutator(data)
            self._atomic_write(self._save_path(safe_id), data)
            return copy.deepcopy(data), result

    def reset_save(self, player_id: str) -> dict[str, Any]:
        safe_id = self._validate_player_id(player_id)
        with self._lock_for(safe_id):
            fresh = self._default_factory(safe_id)
            self._atomic_write(self._save_path(safe_id), fresh)
            return copy.deepcopy(fresh)

    def list_existing_player_ids(self) -> list[str]:
        ids: list[str] = []
        for entry in self.saves_dir.glob("*.save.json"):
            stem = entry.name[:-len(".save.json")]
            if SAFE_PLAYER_ID_RE.match(stem):
                ids.append(stem)
        return sorted(ids)

    def check_writable(self) -> bool:
        probe = self.saves_dir / ".healthcheck.tmp"
        try:
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return True
        except OSError:
            return False

    @staticmethod
    def _atomic_write(target: Path, payload: dict[str, Any]) -> None:
        tmp_path = target.with_suffix(".json.tmp")
        serialized = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        with tmp_path.open("w", encoding="utf-8") as fh:
            fh.write(serialized)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)


def enable_sqlite_wal(conn: sqlite3.Connection) -> None:
    """Enables WAL mode + busy timeout for single-writer SQLite Emulators."""
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA foreign_keys=ON;")
