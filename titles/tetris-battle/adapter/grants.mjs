import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { GameError } from "./storage.mjs";

const schema = InternalAdminGrantRequestSchema.strict();

export function grant(headers, body, secret, store) {
  const auth = verifyAdminGrantHeaders(headers, body, { secret, expectedTitleSlug: manifest.slug });
  if (!auth.ok) throw new GameError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new GameError(400, "INVALID_REQUEST", "Invalid Admin Grant request.");
  const request = parsed.data;
  if (request.itemId != null) throw new GameError(400, "INVALID_ITEM_ID", "Items are unsupported.");
  if (request.characterId != null) throw new GameError(400, "CHARACTER_NOT_FOUND", "Characters are unsupported.");
  const resource = manifest.adminGrants.resources.find(entry => entry.key === request.resourceKey);
  if (!resource) throw new GameError(400, "UNKNOWN_RESOURCE", "Only coins, energy and tickets can be granted.");
  const { grantId, adminPlayerId, targetPlayerId, resourceKey, amount, titleSlug } = request;
  if (amount < resource.minAmount || amount > resource.maxAmount) {
    throw new GameError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount exceeds the permitted range.");
  }
  const fingerprint = JSON.stringify([adminPlayerId, targetPlayerId, resourceKey, amount]);

  return store.transaction(db => {
    const receipt = db.prepare("SELECT request, result FROM grant_receipts WHERE grant_id = ?").get(grantId);
    if (receipt) {
      if (receipt.request !== fingerprint) {
        throw new GameError(409, "GRANT_ID_CONFLICT", "This grant ID already identifies a different grant.");
      }
      return { ...JSON.parse(receipt.result), idempotentReplay: true };
    }
    // resource.key is one of the three manifest column names, never client text.
    const row = db.prepare(`SELECT ${resource.key} AS balance FROM players WHERE player_id = ?`).get(targetPlayerId);
    if (!row) throw new GameError(404, "GAME_SAVE_NOT_FOUND", "The Player has no save in this Title yet.");
    const afterBalance = row.balance + amount;
    if (afterBalance > resource.maxTotalBalance) {
      throw new GameError(400, "BALANCE_CAP_EXCEEDED", "The balance would exceed its cap.");
    }
    db.prepare(`UPDATE players SET ${resource.key} = ? WHERE player_id = ?`).run(afterBalance, targetPlayerId);
    const result = {
      ok: true, grantId, idempotentReplay: false, titleSlug, targetPlayerId, resourceKey,
      amountApplied: amount, itemId: null, characterId: null, beforeBalance: row.balance, afterBalance,
      message: "Grant applied.",
    };
    db.prepare("INSERT INTO grant_receipts VALUES (?, ?, ?)").run(grantId, fingerprint, JSON.stringify(result));
    return result;
  });
}
