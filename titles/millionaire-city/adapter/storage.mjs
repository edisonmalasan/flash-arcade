import { DatabaseSync } from "node:sqlite";

// One synchronous connection in one process. No awaits between BEGIN and COMMIT.
// This serializes a Player's entire batch (including reset) under the WAL writer lock.
export class Saves {
  #db;
  #readSync;
  #readSave;
  #writeSave;
  constructor(filename) {
    this.filename = filename;
  }

  open() {
    if (this.#db) return this.#db;
    const db = new DatabaseSync(this.filename);
    try {
      db.exec("PRAGMA busy_timeout=5000");
      if (db.prepare("PRAGMA journal_mode=WAL").get().journal_mode !== "wal") {
        throw new Error("SQLite WAL required");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS saves (
          player_id TEXT PRIMARY KEY NOT NULL,
          sync INTEGER NOT NULL,
          documents TEXT NOT NULL CHECK(json_valid(documents))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, checked INTEGER NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS grant_receipts (
          grant_id TEXT PRIMARY KEY NOT NULL,
          admin_id TEXT NOT NULL,
          result TEXT NOT NULL CHECK(json_valid(result))
        ) STRICT;
      `);
      this.#readSync = db.prepare("SELECT sync FROM saves WHERE player_id = ?");
      this.#readSave = db.prepare("SELECT sync, documents FROM saves WHERE player_id = ?");
      this.#writeSave = db.prepare(`INSERT INTO saves VALUES (?, ?, ?) ON CONFLICT(player_id)
        DO UPDATE SET sync=excluded.sync, documents=excluded.documents`);
      this.#db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  writable() {
    try {
      const db = this.open();
      db.prepare("INSERT OR REPLACE INTO probe VALUES (1, ?)").run(Date.now());
      return db.prepare("PRAGMA journal_mode").get().journal_mode === "wal";
    } catch {
      return false;
    }
  }

  reset(playerId) {
    this.open().prepare("DELETE FROM saves WHERE player_id = ?").run(playerId);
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

  withPlayer({ playerId, playerName }, game, action, { heartbeat = false } = {}) {
    // The pinned service only reads the sync counter for ping/empty batches.
    // Preserve normal seeding when a heartbeat is the first request.
    if (heartbeat) {
      this.open();
      const session = this.#readSync.get(playerId);
      if (session) return action({ getSession: () => session });
    }
    return this.transaction(() => {
      const row = this.#readSave.get(playerId);
      const documents = row ? JSON.parse(row.documents) : game.createFreshSaveBundle(playerId);
      const profile = game.getUniverseProfile(documents.universe);
      let dirty = !row || profile.extId !== playerId || profile.userName !== playerName;
      const initialMail = profile.checkmail;
      profile.extId = playerId;
      profile.userName = playerName;
      const initialExp = profile.exp;

      // Upstream sees only this bundle. Its numeric profile slot cannot select a SQL row.
      const session = { sync: row?.sync ?? game.DEFAULT_SYNC };
      const repo = {
        getSession: () => session,
        incrementSessionSync: () => ++session.sync,
        getDocument: (_slot, tag) => documents[tag],
        setDocument: (_slot, tag, doc) => {
          dirty = true;
          // Upstream writes XP only. Restore its XP-derived level on the first
          // gameplay XP change so an admin-set level cannot freeze progression.
          if (tag === game.SAVE_TAGS.universe && profile.exp !== initialExp) delete profile.level;
          documents[tag] = doc;
        },
      };
      const result = action(repo, profile);
      // Registration is the sole direct profile edit outside the command service.
      if (dirty || initialMail !== profile.checkmail || row.sync !== session.sync) {
        const json = JSON.stringify(documents);
        if (!row || row.documents !== json || row.sync !== session.sync) {
          this.#writeSave.run(playerId, session.sync, json);
        }
      }
      return result;
    });
  }

  close() {
    this.#db?.close();
  }
}
