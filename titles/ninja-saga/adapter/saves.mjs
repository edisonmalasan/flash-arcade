import { randomBytes } from "node:crypto";
import { requireAccess } from "./identity.mjs";

const freshKey = () => randomBytes(16).toString("hex");

// Both Laravel's request transaction and this launch transaction lock the
// same users row. Repeating /launch for the current ticket is idempotent.
export async function launch(db, identity, urls) {
  const { player, session, friends } = identity;
  return db.transaction(async query => {
    const username = "fa_" + player;
    await query(
      "INSERT INTO users (fa_player, username, name, email, password, account_type, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE id = id",
      [player, username, username, username + "@invalid.example", "!" + freshKey()]);
    const [user] = await query("SELECT id, tokens, fa_session, session_key FROM users WHERE fa_player = ? FOR UPDATE", [player]);
    requireAccess(user, 503);
    let key = user.session_key;
    if (user.fa_session !== session) {
      // Reject a delayed signed launch for an already superseded session.
      const seen = await query("SELECT session_hash FROM fa_launches WHERE session_hash = ?", [session]);
      requireAccess(!seen.length);
      await query("INSERT INTO fa_launches (session_hash) VALUES (?)", [session]);
      key = freshKey();
      await revokeTokens(query, user.id);
    }
    await query("UPDATE users SET fa_session = ?, session_key = ?, fa_friends = ? WHERE id = ?",
      [session, key, JSON.stringify(friends), user.id]);
    const characters = await query("SELECT id, name, fa_slot, gold, tp, ss FROM characters WHERE user_id = ? ORDER BY fa_slot", [user.id]);
    return { account_id: user.id, session_key: key, tokens: user.tokens, characters, ...urls };
  });
}

async function revokeTokens(query, uid) {
  for (const table of ["clan_auth_tokens", "crew_auth_tokens"]) {
    await query("DELETE FROM " + table + " WHERE user_id = ?", [uid]);
  }
}

export async function invalidate(query, uid) {
  await revokeTokens(query, uid);
  await query("UPDATE users SET session_key = ?, fa_session = NULL WHERE id = ?", [freshKey(), uid]);
}

export async function active(db, { player, session, friends }) {
  const [user] = await db.query("SELECT id, fa_friends FROM users WHERE fa_player = ? AND fa_session = ?", [player, session]);
  requireAccess(user);
  const csv = JSON.stringify(friends);
  if (user.fa_friends !== csv) {
    await db.query("UPDATE users SET fa_friends = ? WHERE id = ? AND fa_session = ?", [csv, user.id, session]);
  }
  return user.id;
}

export async function reset(db, { player, session }, body) {
  requireAccess(body?.confirmed === true, 400);
  return db.transaction(async query => {
    const [user] = await query("SELECT id FROM users WHERE fa_player = ? AND fa_session = ? FOR UPDATE", [player, session]);
    requireAccess(user);
    // A master must first transfer leadership so a reset can't orphan a guild.
    for (const table of ["clans", "crews"]) {
      const leaders = await query("SELECT master_id FROM " + table +
        " WHERE master_id IN (SELECT id FROM characters WHERE user_id = ?)", [user.id]);
      requireAccess(!leaders.length, 409);
    }
    await invalidate(query, user.id);
    for (const table of ["clan_members", "clan_requests", "character_recruits", "giveaway_participants"]) {
      await query("DELETE FROM " + table + " WHERE character_id IN (SELECT id FROM characters WHERE user_id = ?)", [user.id]);
    }
    await query("DELETE FROM characters WHERE user_id = ?", [user.id]);
    await query("UPDATE users SET tokens = 0, account_type = 1 WHERE id = ?", [user.id]);
    return { reset: true };
  });
}

export function mysqlStore(pool) {
  return {
    query: async (sql, params) => (await pool.execute(sql, params))[0],
    async transaction(fn) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await fn(async (sql, params) => (await connection.execute(sql, params))[0]);
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
