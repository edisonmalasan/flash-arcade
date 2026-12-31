import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { freshClub, settle } from "./game.mjs";

// One synchronous connection in one process. No awaits between BEGIN and COMMIT,
// so gameplay writes, resets and Admin Grants serialize under the WAL writer lock.
export class Saves {
  #db;

  constructor(filename) {
    this.filename = filename;
  }

  open() {
    if (this.#db) return this.#db;
    mkdirSync(dirname(this.filename), { recursive: true });
    const db = new DatabaseSync(this.filename);
    try {
      db.exec("PRAGMA busy_timeout=5000");
      if (db.prepare("PRAGMA journal_mode=WAL").get().journal_mode !== "wal") {
        throw new Error("SQLite WAL required");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS saves (
          player_id TEXT PRIMARY KEY NOT NULL,
          player_name TEXT NOT NULL,
          state TEXT NOT NULL CHECK(json_valid(state))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS guest_sets (
          visitor_id TEXT NOT NULL,
          host_id TEXT NOT NULL,
          played_at INTEGER NOT NULL,
          PRIMARY KEY (visitor_id, host_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS grant_receipts (
          grant_id TEXT PRIMARY KEY NOT NULL,
          admin_id TEXT NOT NULL,
          result TEXT NOT NULL CHECK(json_valid(result))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, checked INTEGER NOT NULL) STRICT;
      `);
      this.#db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  healthy() {
    try {
      const db = this.open();
      const now = Date.now();
      db.prepare("INSERT OR REPLACE INTO probe VALUES (1, ?)").run(now);
      return db.prepare("SELECT checked FROM probe WHERE id = 1").get().checked === now;
    } catch {
      return false;
    }
  }

  transaction(action) {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  #findClub;

  read(playerId) {
    this.#findClub ??= this.open().prepare("SELECT player_name, state FROM saves WHERE player_id = ?");
    const row = this.#findClub.get(playerId);
    return row ? { name: row.player_name, club: JSON.parse(row.state) } : null;
  }

  write(playerId, name, club) {
    this.open().prepare(`INSERT INTO saves VALUES (?, ?, ?) ON CONFLICT(player_id)
      DO UPDATE SET player_name=excluded.player_name, state=excluded.state`)
      .run(playerId, name, JSON.stringify(club));
  }

  /** Load (or create) the Player's single club, settle it, run `action` and persist. */
  withClub({ playerId, playerName }, now, action) {
    return this.transaction((db) => {
      const club = this.read(playerId)?.club ?? freshClub(now);
      settle(club, now);
      const result = action(club, db);
      this.write(playerId, playerName, club);
      return result;
    });
  }

  reset(playerId) {
    this.open().prepare("DELETE FROM saves WHERE player_id = ?").run(playerId);
  }

  close() {
    this.#db?.close();
    this.#findClub = undefined;
    this.#db = undefined;
  }
}
