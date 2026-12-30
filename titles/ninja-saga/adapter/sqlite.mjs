import { DatabaseSync } from "node:sqlite";

// Local development and tests only. An optional migrated Laravel database
// uses this same connection adapter without the standalone bootstrap schema.
export function sqliteStore(path, bootstrap = true) {
  const sqlite = new DatabaseSync(path);
  sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL");
  if (bootstrap) sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE, name TEXT, email TEXT,
      password TEXT, account_type INTEGER, tokens INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT,
      fa_player TEXT UNIQUE, fa_session TEXT UNIQUE, session_key TEXT, fa_friends TEXT);
    CREATE TABLE IF NOT EXISTS characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, user_id INTEGER NOT NULL REFERENCES users(id),
      fa_slot INTEGER NOT NULL CHECK (fa_slot BETWEEN 1 AND 6),
      level INTEGER DEFAULT 1, xp INTEGER DEFAULT 0, rank INTEGER DEFAULT 1, gold INTEGER DEFAULT 1000,
      tp INTEGER DEFAULT 0, ss INTEGER DEFAULT 0, pvp_trophy INTEGER DEFAULT 0, talent_skills TEXT,
      chunin_exam_progress TEXT DEFAULT '1,0,0,0,0', UNIQUE (user_id, fa_slot)
    );
    CREATE TABLE IF NOT EXISTS character_items (id INTEGER PRIMARY KEY,
      character_id INTEGER REFERENCES characters(id) ON DELETE CASCADE, item_id TEXT, category TEXT,
      quantity INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS fa_launches (session_hash TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS fa_grant_receipts (grant_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
      before_balance INTEGER, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS clans (master_id INTEGER);
    CREATE TABLE IF NOT EXISTS crews (master_id INTEGER);
    CREATE TABLE IF NOT EXISTS clan_members (character_id INTEGER);
    CREATE TABLE IF NOT EXISTS clan_requests (character_id INTEGER);
    CREATE TABLE IF NOT EXISTS character_recruits (character_id INTEGER);
    CREATE TABLE IF NOT EXISTS giveaway_participants (character_id INTEGER);
    CREATE TABLE IF NOT EXISTS clan_auth_tokens (user_id INTEGER);
    CREATE TABLE IF NOT EXISTS crew_auth_tokens (user_id INTEGER);
  `);

  function execute(sql, params = []) {
    const statement = sql.replace(/ ON DUPLICATE KEY UPDATE (id|grant_id) = \1$/, " ON CONFLICT DO NOTHING")
      .replace(/ FOR UPDATE$/, "");
    return sqlite.prepare(statement).all(...params);
  }
  // One connection, one queue. Standalone reads must not see a transaction
  // that is still awaiting its realtime acknowledgements.
  let tail = Promise.resolve();
  function enqueue(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  return {
    engine: "sqlite",
    sqlite,
    query: (...args) => enqueue(() => execute(...args)),
    queryOne: (...args) => enqueue(() => execute(...args)[0]),
    transaction: fn => enqueue(async () => {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(execute);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }),
  };
}
