import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";

export const env = {
  FA_DOMAIN: "example.test",
  FA_ASSET_CDN_BASE_URL: "https://cdn.example.test/release/",
  FA_GATEWAY_HMAC_SECRET: "test-secret",
};

export function signed(player = "alice", session = "one", friends = [], overrides = {}) {
  return signGatewayHeaders({
    titleSlug: "ninja-saga", playerId: player, playerName: player, playerRole: "Player",
    sessionId: session, friendIds: friends, ...overrides,
  }, env.FA_GATEWAY_HMAC_SECRET);
}

export async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return "http://127.0.0.1:" + server.address().port;
}

export function database(t, path = ":memory:") {
  const sqlite = new DatabaseSync(path);
  t.after(() => sqlite.close());
  if (path === ":memory:") {
    sqlite.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE, name TEXT, email TEXT, password TEXT,
        account_type INTEGER, tokens INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, fa_player TEXT UNIQUE,
        fa_session TEXT UNIQUE, session_key TEXT, fa_friends TEXT);
      CREATE TABLE characters (id INTEGER PRIMARY KEY, name TEXT, user_id INTEGER REFERENCES users(id));
      CREATE TABLE clans (master_id INTEGER);
      CREATE TABLE crews (master_id INTEGER);
      CREATE TABLE character_recruits (character_id INTEGER);
      CREATE TABLE giveaway_participants (character_id INTEGER);
    `);
    for (const prefix of ["clan", "crew"]) {
      sqlite.exec("CREATE TABLE " + prefix + "_auth_tokens (user_id INTEGER)");
      for (const table of ["members", "requests"]) sqlite.exec("CREATE TABLE " + prefix + "_" + table + " (character_id INTEGER)");
    }
    // Run the actual migration's CHECK and UNIQUE constraints.
    const migration = readFileSync(new URL("../patches/2026_12_30_000001_flash_arcade.php", import.meta.url), "utf8");
    for (const [, sql] of migration.matchAll(/DB::statement\("([^"]+)"\)/g)) sqlite.exec(sql);
  }

  async function query(sql, params = []) {
    const stmt = sqlite.prepare(sql.replace(" ON DUPLICATE KEY UPDATE id = id", " ON CONFLICT DO NOTHING").replace(" FOR UPDATE", ""));
    return stmt.all(...params);
  }
  return {
    sqlite, query, queryOne: async (...args) => (await query(...args))[0],
    async transaction(fn) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(query);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
