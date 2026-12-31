import { createHash } from "node:crypto";
import { ADMIN_GRANT_HEADERS, verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { invalidate } from "./saves.mjs";

const schema = InternalAdminGrantRequestSchema.strict();
class GrantError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validate(headers, body, secret) {
  if (!secret || Object.values(ADMIN_GRANT_HEADERS).some(name => !headers[name])) {
    throw new GrantError(401, "MISSING_HEADERS", "Signed Admin Grant headers required.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new GrantError(400, "INVALID_REQUEST", "Invalid Admin Grant body.");
  const grant = parsed.data;
  const auth = verifyAdminGrantHeaders(headers, grant, { expectedTitleSlug: manifest.slug, secret });
  if (!auth.ok) throw new GrantError(403, auth.code, auth.reason);
  const resource = manifest.adminGrants.resources.find(r => r.key === grant.resourceKey);
  if (!resource) throw new GrantError(400, "UNKNOWN_RESOURCE", "Resource is not grantable.");
  if (grant.amount < resource.minAmount || grant.amount > resource.maxAmount) {
    throw new GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount outside the declared grant range.");
  }
  if (resource.requiresItemId ? !resource.allowedItemIds.includes(grant.itemId) : grant.itemId != null) {
    throw new GrantError(400, "INVALID_ITEM_ID", "Invalid item for this resource.");
  }
  if (resource.requiresCharacterId
    ? !/^[1-9]\d*$/.test(grant.characterId ?? "") || !Number.isSafeInteger(Number(grant.characterId))
    : grant.characterId != null) {
    throw new GrantError(400, "INVALID_CHARACTER_ID", "Use a native character ID only for character resources.");
  }
  return { grant, resource };
}

// Character::getMaxLevel() at ecf9012 defaults to 85 for all other ranks.
// Sannin (8) is the first named rank beyond Special Jounin (7).
const rankCaps = new Map([[1, 20], [3, 40], [5, 60], [7, 80], [8, 85]]);

async function setLevel(query, character, userId, level) {
  let { rank } = character;
  if (!Number.isInteger(character.level) || character.level < 1 ||
      !Number.isInteger(rank) || rank < 1 || rank > 10) {
    throw new GrantError(409, "INVALID_GAME_SAVE", "Invalid character level or rank.");
  }
  if (level > (rankCaps.get(rank) ?? 85)) {
    for (const [candidate, cap] of rankCaps) {
      if (level <= cap) {
        rank = candidate;
        break;
      }
    }
  }

  // Character::addXp() compares cumulative XP to the current level's row
  // to advance. The previous row is the floor, including at a rank cap.
  const rows = await query(
    "SELECT level, character_xp FROM x_p_s WHERE level IN (?, ?) FOR UPDATE", [level - 1, level]);
  const threshold = n => rows.find(row => row.level === n)?.character_xp;
  const xp = level === 1 ? 0 : threshold(level - 1);
  const next = threshold(level);
  if (!Number.isSafeInteger(xp) || (level > 1 && xp <= 0) || !Number.isSafeInteger(next) || next <= xp) {
    throw new GrantError(409, "INVALID_GAME_SAVE", "Missing or invalid character XP thresholds.");
  }
  await query("UPDATE characters SET level = ?, xp = ?, `rank` = ? WHERE id = ? AND user_id = ?",
    [level, xp, rank, character.id, userId]);
  return character.level;
}

async function changeBalance(query, user, grant, resource) {
  const { characterId, itemId, amount } = grant;
  let before = user.tokens;
  let stack;
  if (resource.requiresCharacterId) {
    const [character] = await query(
      "SELECT id, gold, tp, ss, level, `rank` FROM characters WHERE id = ? AND user_id = ? FOR UPDATE", [characterId, user.id]);
    if (!character) throw new GrantError(404, "CHARACTER_NOT_FOUND", "Character not found in this Game Save.");
    if (resource.key === "level") return setLevel(query, character, user.id, amount);
    before = character[resource.key];
    if (resource.requiresItemId) {
      // The native schema has no unique (character_id, item_id) constraint.
      // Never merge ambiguous stacks or recategorize an existing item.
      const rows = await query(
        "SELECT id, item_id, category, quantity FROM character_items WHERE character_id = ? AND item_id = ? FOR UPDATE",
        [characterId, itemId]);
      stack = rows[0];
      if (rows.length > 1 || (stack && (stack.category !== "item" || stack.item_id !== itemId))) {
        throw new GrantError(409, "INVALID_GAME_SAVE", "Ambiguous battle item stack.");
      }
      before = stack ? stack.quantity : 0;
    }
  }
  if (!Number.isSafeInteger(before) || before < 0) {
    throw new GrantError(409, "INVALID_GAME_SAVE", "Invalid existing balance.");
  }
  if (before > resource.maxTotalBalance - amount) {
    throw new GrantError(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the balance cap.");
  }
  if (resource.key === "tokens") {
    await query("UPDATE users SET tokens = tokens + ? WHERE id = ?", [amount, user.id]);
  } else if (resource.requiresItemId) {
    if (stack) {
      await query("UPDATE character_items SET quantity = quantity + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [amount, stack.id]);
    } else {
      await query("INSERT INTO character_items (character_id, item_id, quantity, category, created_at, updated_at) " +
        "VALUES (?, ?, ?, 'item', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", [characterId, itemId, amount]);
    }
  } else {
    const column = { gold: "gold", tp: "tp", ss: "ss" }[resource.key];
    await query("UPDATE characters SET " + column + " = " + column + " + ? WHERE id = ? AND user_id = ?",
      [amount, characterId, user.id]);
  }
  return before;
}

async function apply(query, grant, resource, evict) {
  const { grantId, titleSlug, adminPlayerId, targetPlayerId, resourceKey, amount, reason } = grant;
  const itemId = grant.itemId ?? null;
  const characterId = grant.characterId ?? null;
  const id = grantId.toLowerCase();
  const fingerprint = createHash("sha256").update(JSON.stringify(
    [adminPlayerId, targetPlayerId, resourceKey, amount, itemId, characterId, reason])).digest("hex");
  // Serialize even concurrent retries targeting different Players. The
  // placeholder and balance change are committed or rolled back together.
  await query("INSERT INTO fa_grant_receipts (grant_id, fingerprint) VALUES (?, ?) " +
    "ON DUPLICATE KEY UPDATE grant_id = grant_id", [id, fingerprint]);
  const [receipt] = await query("SELECT fingerprint, before_balance FROM fa_grant_receipts WHERE grant_id = ? FOR UPDATE", [id]);
  if (receipt.fingerprint !== fingerprint) {
    throw new GrantError(409, "GRANT_ID_CONFLICT", "Grant ID was used for another operation.");
  }
  let beforeBalance = receipt.before_balance;
  const idempotentReplay = beforeBalance !== null;
  if (!idempotentReplay) {
    const [user] = await query("SELECT id, tokens, fa_session FROM users WHERE fa_player = ? FOR UPDATE", [targetPlayerId]);
    if (!user) throw new GrantError(404, "GAME_SAVE_NOT_FOUND", "Launch Ninja Saga before requesting a grant.");
    beforeBalance = await changeBalance(query, user, grant, resource);
    await query("UPDATE fa_grant_receipts SET before_balance = ? WHERE grant_id = ?", [beforeBalance, id]);
    await invalidate(query, user.id);
    if (user.fa_session) await evict(targetPlayerId, user.fa_session);
  }
  return {
    ok: true, grantId, idempotentReplay, titleSlug, targetPlayerId, resourceKey, amountApplied: amount,
    itemId, characterId, beforeBalance, afterBalance: resource.mode === "set" ? amount : beforeBalance + amount,
    message: idempotentReplay ? "Already applied." : "Grant applied. Relaunch Ninja Saga.",
  };
}

export async function adminGrant(db, req, secret, evict) {
  try {
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
      throw new GrantError(415, "INVALID_REQUEST", "Expected application/json.");
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 8192) throw new GrantError(413, "INVALID_REQUEST", "Request too large.");
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { throw new GrantError(400, "INVALID_REQUEST", "Malformed JSON."); }
    const { grant, resource } = validate(req.headers, body, secret);
    return [200, await db.transaction(query => apply(query, grant, resource, evict))];
  } catch (error) {
    if (error instanceof GrantError) return [error.status, { ok: false, code: error.code, message: error.message }];
    return [503, { ok: false, code: "GRANT_UNAVAILABLE", message: "Grant not confirmed. Retry with the same grant ID." }];
  }
}
