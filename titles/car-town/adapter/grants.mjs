import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };
import { GameError, rules } from "./game.mjs";

const schema = InternalAdminGrantRequestSchema.strict();
const reject = (status, code, message) => {
  throw new GameError(status, code, message);
};

export function applyGrant(store, headers, body, secret) {
  const auth = verifyAdminGrantHeaders(headers, body, { secret, expectedTitleSlug: manifest.slug });
  if (!auth.ok) reject(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === "amount")) {
      reject(400, "AMOUNT_OUT_OF_BOUNDS", "Use a positive whole amount.");
    }
    reject(400, "INVALID_REQUEST", "Invalid Admin Grant request.");
  }
  const request = parsed.data;
  if (request.itemId != null) reject(400, "INVALID_ITEM_ID", "Items are unsupported.");
  if (request.characterId != null) reject(400, "CHARACTER_NOT_FOUND", "Characters are unsupported.");
  const resource = manifest.adminGrants.resources.find((entry) => entry.key === request.resourceKey);
  if (!resource) reject(400, "UNKNOWN_RESOURCE", "Unsupported garage resource.");
  if (request.amount < resource.minAmount || request.amount > resource.maxAmount) {
    reject(400, "AMOUNT_OUT_OF_BOUNDS", "Amount exceeds the permitted range.");
  }

  const { grantId, targetPlayerId, adminPlayerId, resourceKey, amount, titleSlug } = request;
  const identity = JSON.stringify([targetPlayerId, adminPlayerId, resourceKey, amount]);
  return store.transaction(() => {
    const receipt = store.db.prepare("SELECT request, result FROM grant_receipts WHERE grant_id = ?").get(grantId);
    if (receipt) {
      if (receipt.request !== identity) reject(409, "GRANT_ID_CONFLICT", "This grant ID already identifies a different grant.");
      return { ...JSON.parse(receipt.result), idempotentReplay: true };
    }
    const save = store.load(targetPlayerId) ?? reject(404, "GAME_SAVE_NOT_FOUND", "The Player has no garage yet.");
    const isLevel = resourceKey === "level";
    const beforeBalance = save[resourceKey];
    const afterBalance = isLevel ? amount : beforeBalance + amount;
    if (afterBalance > resource.maxTotalBalance) reject(409, "BALANCE_CAP_EXCEEDED", "The balance would exceed its cap.");
    save[resourceKey] = afterBalance;
    if (isLevel) save.xp = rules.levelFloor(afterBalance);
    store.save(targetPlayerId, save);
    const result = {
      ok: true, grantId, idempotentReplay: false, titleSlug, targetPlayerId, resourceKey,
      amountApplied: amount, itemId: null, characterId: null, beforeBalance, afterBalance,
      message: isLevel ? `Garage level set to ${afterBalance}.` : "Grant applied.",
    };
    store.db.prepare("INSERT INTO grant_receipts (grant_id, request, result, created_at) VALUES (?, ?, ?, ?)")
      .run(grantId, identity, JSON.stringify(result), Date.now());
    return result;
  });
}
