import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { GameError, levelFloor, levelFor } from "./game.mjs";

const schema = InternalAdminGrantRequestSchema.strict();

export function grant(headers, body, secret, saves) {
  const auth = verifyAdminGrantHeaders(headers, body ?? {}, { secret, expectedTitleSlug: manifest.slug });
  if (!auth.ok) throw new GameError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const amount = parsed.error.issues.some((issue) => issue.path[0] === "amount");
    throw new GameError(400, amount ? "AMOUNT_OUT_OF_BOUNDS" : "INVALID_REQUEST", "Invalid Admin Grant request.");
  }
  const { grantId, adminPlayerId, targetPlayerId, resourceKey, amount, titleSlug, itemId, characterId } = parsed.data;
  if (itemId != null) throw new GameError(400, "INVALID_ITEM_ID", "Items cannot be granted.");
  if (characterId != null) throw new GameError(400, "CHARACTER_NOT_FOUND", "Clubs have no characters.");
  const resource = manifest.adminGrants.resources.find((entry) => entry.key === resourceKey);
  if (!resource) throw new GameError(400, "UNKNOWN_RESOURCE", "Unsupported club resource.");
  if (amount < resource.minAmount || amount > resource.maxAmount) {
    throw new GameError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount exceeds the permitted range.");
  }

  return saves.transaction((db) => {
    const receipt = db.prepare("SELECT admin_id, result FROM grant_receipts WHERE grant_id = ?").get(grantId);
    if (receipt) {
      const prior = JSON.parse(receipt.result);
      if (receipt.admin_id !== adminPlayerId || prior.targetPlayerId !== targetPlayerId ||
          prior.resourceKey !== resourceKey || prior.amountApplied !== amount) {
        throw new GameError(409, "GRANT_ID_CONFLICT", "This grant ID already identifies a different grant.");
      }
      return { ...prior, idempotentReplay: true };
    }
    const save = saves.read(targetPlayerId);
    if (!save) throw new GameError(404, "GAME_SAVE_NOT_FOUND", "That Player has not opened a club yet.");
    const isLevel = resourceKey === "level";
    const beforeBalance = isLevel ? levelFor(save.club.xp) : save.club[resourceKey];
    const afterBalance = isLevel ? amount : beforeBalance + amount;
    if (afterBalance > resource.maxTotalBalance) {
      throw new GameError(400, "BALANCE_CAP_EXCEEDED", "The balance would exceed its safe limit.");
    }
    if (isLevel) save.club.xp = levelFloor(afterBalance);
    else save.club[resourceKey] = afterBalance;
    saves.write(targetPlayerId, save.name, save.club);
    const result = {
      ok: true, grantId, idempotentReplay: false, titleSlug, targetPlayerId, resourceKey,
      amountApplied: amount, itemId: null, characterId: null, beforeBalance, afterBalance,
      message: isLevel ? `Club level set to ${afterBalance}.` : "Grant applied. Relaunch Neon Nights Club to see the new balance.",
    };
    db.prepare("INSERT INTO grant_receipts VALUES (?, ?, ?)").run(grantId, adminPlayerId, JSON.stringify(result));
    return result;
  });
}
