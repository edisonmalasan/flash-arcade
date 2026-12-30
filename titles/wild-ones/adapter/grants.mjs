import { ADMIN_GRANT_HEADERS, verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };

const schema = InternalAdminGrantRequestSchema.strict();
const fail = (status, code, message) => [status, { ok: false, code, message }];

export async function adminGrant(headers, input, secret, launches) {
  if (Object.values(ADMIN_GRANT_HEADERS).some(key => !headers[key])) {
    return fail(401, "MISSING_HEADERS", "Admin Grant authentication required.");
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail(400, "INVALID_REQUEST", "Invalid Admin Grant request.");
  const grant = parsed.data;
  const auth = verifyAdminGrantHeaders(headers, grant, { expectedTitleSlug: manifest.slug, secret });
  if (!auth.ok) return fail(401, auth.code, auth.reason);
  const resource = manifest.adminGrants.resources.find(r => r.key === grant.resourceKey);
  if (!resource) return fail(400, "UNKNOWN_RESOURCE", "Only gold and treats are supported.");
  if (grant.itemId != null) return fail(400, "INVALID_ITEM_ID", "Currency grants cannot target items.");
  if (grant.characterId != null) return fail(400, "INVALID_CHARACTER_ID", "Currency grants apply to the Player.");
  if (grant.amount < resource.minAmount || grant.amount > resource.maxAmount) {
    return fail(400, "AMOUNT_OUT_OF_BOUNDS", "Amount outside the declared grant range.");
  }
  return launches.exclusive(grant.targetPlayerId, live =>
    launches.store.credit(grant, resource, Boolean(live?.sockets.size)));
}

function success(grant, receipt, idempotentReplay) {
  const { grantId, titleSlug, targetPlayerId, resourceKey, amount } = grant;
  return [200, { ok: true, grantId, titleSlug, targetPlayerId, resourceKey, idempotentReplay,
    amountApplied: amount, itemId: null, characterId: null, beforeBalance: receipt.before,
    afterBalance: receipt.before + amount, message: idempotentReplay ? "Already applied." : "Balance credited." }];
}

// A single document is the transaction boundary, including on standalone MongoDB.
// A unique multikey index covers reuse across Players. The filter covers reuse
// inside one document, which MongoDB's unique index alone does not prevent.
export async function credit(users, grant, resource, connected) {
  const { targetPlayerId: playerId, adminPlayerId, amount } = grant;
  const grantId = grant.grantId.toLowerCase();
  const { key, maxTotalBalance } = resource;
  async function replay() {
    const owner = await users.findOne({ "faGrants.grantId": grantId },
      { projection: { playerId: 1, faGrants: { $elemMatch: { grantId } } } });
    if (!owner) return;
    const receipt = owner.faGrants[0];
    if (owner.playerId !== playerId || receipt.adminPlayerId !== adminPlayerId ||
        receipt.key !== key || receipt.amount !== amount) {
      return fail(409, "GRANT_ID_CONFLICT", "Grant ID belongs to a different operation.");
    }
    return success(grant, receipt, true);
  }
  const previous = await replay();
  if (previous) return previous;
  if (connected) return fail(409, "ACTIVE_SESSION_CONFLICT", "Disconnect from Wild Ones before granting.");
  const save = await users.findOne({ playerId }, { projection: { id: 1, [key]: 1 } });
  if (!save) return fail(404, "GAME_SAVE_NOT_FOUND", "Launch Wild Ones to create a Game Save.");
  const before = save[key];
  if (!Number.isSafeInteger(save.id) || !Number.isSafeInteger(before) || before < 0) {
    return fail(409, "INVALID_GAME_SAVE", "Missing or invalid native balance or Player ID.");
  }
  if (before > maxTotalBalance - amount) {
    return fail(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the balance cap.");
  }
  const receipt = { grantId, adminPlayerId, key, amount, before };
  try {
    const result = await users.updateOne(
      { playerId, id: save.id, [key]: before, "faGrants.grantId": { $ne: grantId } },
      { $inc: { [key]: amount }, $push: { faGrants: receipt }, $set: { faLastGrant: grantId } },
      { writeConcern: { w: "majority", j: true } }
    );
    if (result.modifiedCount === 1) return success(grant, receipt, false);
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  return await replay() ?? fail(409, "SAVE_CONFLICT", "Game Save changed. Retry the grant.");
}
