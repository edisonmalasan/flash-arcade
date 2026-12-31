"""Single-process access to native, opaque MessagePack Game Saves."""

import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Lock, RLock
from weakref import WeakValueDictionary

from flash_arcade_adapter import enable_sqlite_wal, filter_neighbors_by_friends


class Saves:
    def __init__(self, path):
        self.path = Path(path)
        self._guard = Lock()
        self._locks = WeakValueDictionary()
        with self.connection() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS saves (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id TEXT UNIQUE NOT NULL,
                data BLOB
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS admin_grants (
                grant_id TEXT PRIMARY KEY NOT NULL,
                actor TEXT NOT NULL,
                receipt TEXT NOT NULL
            )""")

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            enable_sqlite_wal(db)
            yield db

    def player_lock(self, player_id):
        with self._guard:
            return self._locks.setdefault(player_id, RLock())

    def load(self, identity):
        # Keep protocol IDs above the pinned NPC range. A reset preserves the ID.
        with self.player_lock(identity.player_id), self.connection() as db:
            key = (identity.player_id,)
            row = db.execute("SELECT id + 10000, data FROM saves WHERE player_id=?", key).fetchone()
            if row is not None:
                return row
            cursor = db.execute("INSERT INTO saves(player_id) VALUES (?)", key)
            return cursor.lastrowid + 10000, None

    def write(self, identity, data):
        with self.player_lock(identity.player_id), self.connection() as db:
            db.execute("UPDATE saves SET data=? WHERE player_id=?", (data, identity.player_id))

    def reset(self, identity):
        self.write(identity, None)

    def friends(self, identity):
        # Only look up accepted IDs. No unfiltered query, even with zero Friends.
        friends = set(identity.friend_ids) - {identity.player_id}
        if not friends:
            return []
        rows = {}
        with self.connection() as db:
            for fid in friends:
                row = db.execute(
                    "SELECT id + 10000, data FROM saves WHERE player_id=? AND data IS NOT NULL",
                    (fid,),
                ).fetchone()
                if row:
                    rows[fid] = row
        return filter_neighbors_by_friends(rows, identity.player_id, identity.friend_ids)

    def writable(self):
        try:
            with self.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("INSERT INTO saves(player_id) VALUES ('')")
                db.rollback()
            return True
        except (OSError, sqlite3.Error):
            return False
