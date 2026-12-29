"""One atomic read/modify/write transaction per Playfish request."""

import os
import tempfile
from pathlib import Path
from threading import Lock, RLock
from typing import Callable
from uuid import UUID
from weakref import WeakValueDictionary


def validate_player(player_id: str) -> None:
    # Canonical UUIDs also rule out aliases on case-insensitive filesystems.
    if str(UUID(player_id)) != player_id:
        raise ValueError("Invalid Player ID")


class BinaryStore:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._guard = Lock()
        self._locks = WeakValueDictionary()

    def _lock(self, player_id: str):
        validate_player(player_id)
        with self._guard:
            return self._locks.setdefault(player_id, RLock())

    def transact(self, player_id: str, operation: Callable[[bytes | None], tuple[bytes, bytes]],
                 *, reset: bool = False) -> bytes:
        with self._lock(player_id):
            path = self.root / player_id / "profile.pet"
            if path.resolve() != path or path.is_symlink() or path.parent.is_symlink():
                raise ValueError("Invalid Game Save path")
            old = None if reset or not path.exists() else path.read_bytes()
            new, reply = operation(old)
            if new != old:
                path.parent.mkdir(parents=True, exist_ok=True)
                self._replace(path, new)
            return reply

    @staticmethod
    def _replace(path: Path, data: bytes) -> None:
        tmp = tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False)
        try:
            with tmp:
                tmp.write(data)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)

    def check_writable(self) -> bool:
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=self.root) as probe:
                self._replace(Path(probe) / "probe", b"ok")
            return True
        except OSError:
            return False
