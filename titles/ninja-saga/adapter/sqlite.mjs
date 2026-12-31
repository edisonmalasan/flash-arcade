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
    -- Standalone local.mjs only. Laravel seeds these thresholds via XPSeeder at ecf9012.
    CREATE TABLE IF NOT EXISTS x_p_s (level INTEGER PRIMARY KEY, character_xp INTEGER NOT NULL);
    INSERT OR IGNORE INTO x_p_s (level, character_xp) VALUES
      (1, 15), (2, 304), (3, 493), (4, 711), (5, 961), (6, 1247),
      (7, 1574), (8, 1945), (9, 2366), (10, 2843), (11, 3382), (12, 3989),
      (13, 4673), (14, 5542), (15, 6306), (16, 7273), (17, 8537), (18, 9569),
      (19, 10922), (20, 12433), (21, 14117), (22, 15992), (23, 18080), (24, 20401),
      (25, 22981), (26, 25845), (27, 29024), (28, 32548), (29, 36454), (30, 40780),
      (31, 45569), (32, 50867), (33, 56725), (34, 63201), (35, 70354), (36, 78254),
      (37, 86973), (38, 96593), (39, 107202), (40, 118899), (41, 131790), (42, 145991),
      (43, 161632), (44, 178850), (45, 197801), (46, 218652), (47, 241587), (48, 266806),
      (49, 294530), (50, 325000), (51, 358478), (52, 395253), (53, 435640), (54, 479982),
      (55, 528656), (56, 582073), (57, 640648), (58, 704980), (59, 775497), (60, 858822),
      (61, 973598), (62, 1030523), (63, 1132364), (64, 1243956), (65, 1366211), (66, 1500266),
      (67, 1646789), (68, 1807388), (69, 1983211), (70, 2175702), (71, 3857490), (72, 5539279),
      (73, 7221067), (74, 8902856), (75, 10584644), (76, 34958287), (77, 38667739), (78, 42377192),
      (79, 46086644), (80, 49796096), (81, 69149957), (82, 73172858), (83, 77195758), (84, 81218659),
      (85, 85241560);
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
