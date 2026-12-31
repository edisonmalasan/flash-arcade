import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openStore(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 4000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS saves (player_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tips (sender TEXT NOT NULL, recipient TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (sender, recipient, day));
    CREATE TABLE IF NOT EXISTS grant_receipts (grant_id TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS health (id INTEGER PRIMARY KEY, checked_at INTEGER NOT NULL);
  `);

  const findSave = db.prepare("SELECT data FROM saves WHERE player_id = ?");
  return {
    db,
    /** Run fn in a write transaction; any throw rolls back. */
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    load(playerId) {
      const row = findSave.get(playerId);
      return row ? JSON.parse(row.data) : null;
    },
    save(playerId, data) {
      db.prepare(`INSERT INTO saves (player_id, data, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(player_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
        .run(playerId, JSON.stringify(data), Date.now());
    },
    writable() {
      try {
        const at = Date.now();
        db.prepare("INSERT INTO health (id, checked_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at").run(at);
        return db.prepare("SELECT checked_at FROM health WHERE id = 1").get().checked_at === at;
      } catch {
        return false;
      }
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}
