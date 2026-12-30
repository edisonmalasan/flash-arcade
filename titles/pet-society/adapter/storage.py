"""One atomic read/modify/write transaction per Playfish request."""

import hashlib
import json
import os
import tempfile
from pathlib import Path
from threading import Lock, RLock
from typing import Callable
from uuid import UUID
from weakref import WeakValueDictionary


def validate_player(player_id: str) -> None:
    # Canonical UUIDs also rule out aliases on case-insensitive filesystems.
    if not isinstance(player_id, str) or str(UUID(player_id)) != player_id:
        raise ValueError("Invalid Player ID")


def sync_dir(directory: Path):
    # Flush directory entries on Linux after publishing a new filename.
    if os.name == "posix":
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


class BinaryStore:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._guard = Lock()
        self._locks = WeakValueDictionary()
        self._grant_lock = Lock()
        self._receipts = self.root / ".grants"
        if self._receipts.resolve() != self._receipts or self._receipts.is_symlink():
            raise ValueError("Invalid grant directory")
        self._pending = self._receipts / "pending.json"
        self._blocked = None
        self._recover()

    def _path(self, player_id: str):
        validate_player(player_id)
        path = self.root / player_id / "profile.pet"
        if path.resolve() != path or path.is_symlink() or path.parent.is_symlink():
            raise ValueError("Invalid Game Save path")
        return path

    def _lock(self, player_id: str):
        validate_player(player_id)
        with self._guard:
            return self._locks.setdefault(player_id, RLock())

    def transact(self, player_id: str, operation: Callable[[bytes | None], tuple[bytes, bytes]],
                 *, reset: bool = False) -> bytes:
        with self._lock(player_id):
            if self._blocked == player_id:
                raise OSError("Unresolved Admin Grant")
            path = self._path(player_id)
            old = None if reset or not path.exists() else path.read_bytes()
            new, reply = operation(old)
            if new != old:
                path.parent.mkdir(parents=True, exist_ok=True)
                self._replace(path, new)
            return reply

    def _recover(self):
        # One outstanding grant per Title. Recover before allowing any new
        # writes, including a reset that would erase the evidence of a commit.
        if not self._pending.exists():
            return
        record = json.loads(self._pending.read_bytes())
        validate_player(record["grantId"])
        path = self._path(record["targetPlayerId"])
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest == record["newHash"]:
            os.replace(self._pending, self._receipts / (record["grantId"] + ".json"))
        elif digest == record["oldHash"]:
            self._pending.unlink()
        else:
            raise OSError("Cannot resolve interrupted Admin Grant")
        sync_dir(self._receipts)

    def grant(self, request: dict, update: Callable[[bytes], tuple[bytes, int]]):
        player = request["targetPlayerId"]
        grant_id = request["grantId"]
        validate_player(grant_id)
        # Grant IDs are unique across Players. Gameplay takes only its Player lock.
        with self._grant_lock, self._lock(player):
            if self._blocked is not None:
                raise OSError("Unresolved Admin Grant")
            receipt = self._receipts / (grant_id + ".json")
            if receipt.exists():
                return json.loads(receipt.read_bytes()), True
            path = self._path(player)
            if not path.is_file():
                return None, False
            old = path.read_bytes()
            new, before = update(old)
            record = {
                **request, "before": before,
                "oldHash": hashlib.sha256(old).hexdigest(),
                "newHash": hashlib.sha256(new).hexdigest(),
            }
            self._receipts.mkdir(exist_ok=True)
            sync_dir(self.root)
            self._replace(self._pending, json.dumps(record).encode())
            try:
                sync_dir(self._receipts)
                self._replace(path, new)
                sync_dir(path.parent)
                os.replace(self._pending, receipt)
            except OSError:
                try:
                    if path.read_bytes() != old:
                        self._replace(path, old)
                        sync_dir(path.parent)
                    self._pending.unlink()
                except OSError:
                    # Preserve the journal for startup if even rollback failed.
                    self._blocked = player
                    raise
                raise
            sync_dir(self._receipts)
            return record, False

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
        if self._blocked is not None:
            return False
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=self.root) as probe:
                self._replace(Path(probe) / "probe", b"ok")
            return True
        except OSError:
            return False
